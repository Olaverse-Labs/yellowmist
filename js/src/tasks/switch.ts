import { customRef, forLanguages, forText, ref as regionRef, YellowMistError } from "../manifest.js";
import { withModel, type Precision } from "../runtime.js";
import { nfc, wordGroups } from "../text.js";

const EOT = 3;

/**
 * One word of the text and its language, from {@link switchLangs}.
 *
 * @category Result types
 */
export interface Word {
  /** the word as it appears in the text (NFC-normalised), split at whitespace; punctuation stays attached */
  text: string;
  /** FLORES-style label, e.g. `"hin_Latn"`, or `"other"` for numbers, punctuation and symbols */
  lang: string;
  /** the model's probability for that label, 0-1 (`sensitivity` does not change it) */
  score: number;
}

/**
 * Options for {@link switchLangs}. The model is chosen from `model`, else `langs`, else `region`, else the script
 * of the text.
 *
 * @category Option types
 */
export interface SwitchOptions {
  /**
   * The languages this user writes, e.g. `["hin_Latn", "eng_Latn"]`. Much more accurate: each word gets one of
   * these (or `"other"`). Needed for Latin-script text unless `region` is given. All of them must be served by one
   * regional model.
   *
   * @defaultValue `undefined`: each word may get any language of the chosen model
   */
  langs?: string[];
  /**
   * The region whose model to use when `langs` is not known: `"WA"`, `"ESA"`, `"AMR"`, `"AP"`, `"EU"`, `"AR"`,
   * `"INN"`, `"INS"`, `"CY"`, `"ET"`, `"OA"` or `"SEA"`.
   *
   * @defaultValue picked from the script of the `text` (every script except Latin)
   */
  region?: string;
  /**
   * `"auto"`, `"int8"` or `"fp32"`.
   *
   * @defaultValue `"auto"`
   */
  precision?: Precision;
  /**
   * Your own model for this call: a Hub repo id or a base URL (e.g. one made with yellowmist.train).
   *
   * @defaultValue the built-in model for `langs` or `region`
   */
  model?: string;
  /**
   * Hub revision (branch, tag or commit) of `model`.
   *
   * @defaultValue `"main"`
   */
  revision?: string;
  /**
   * How readily a word is marked as switching away from the text's main language, 0-1: 0.5 = the model as is,
   * 1 = other languages' odds x4 (more switches caught, more false alarms), 0 = odds /4. `score` stays the model's
   * own probability for the chosen label.
   *
   * @defaultValue `0.5`
   */
  sensitivity?: number;
}

/**
 * The language of every whitespace-separated word, for text that mixes languages (code-switching).
 *
 * Exported as both `switch` and `switchLangs`; `switch` is a reserved word, so use `switchLangs` with named
 * imports.
 *
 * @param text - the text
 * @param opts - {@link SwitchOptions}; naming the user's languages with `langs` is strongly advised
 * @returns one {@link Word} per whitespace-separated word, in order; `[]` for empty text
 *
 * @throws
 * - {@link YellowMistError} when `sensitivity` is outside 0-1; when a label in `langs` is not supported, or
 *   no single model covers all of `langs`; when `region` is unknown; or, with neither `langs` nor `region`, when the
 *   text is in Latin script (or a script no model is picked by), since the model cannot be chosen from it.
 * - `Error` when a model file cannot be downloaded.
 *
 * @example
 * ```js
 * await ym.switchLangs("Yaar aaj office mein meetings thi", { langs: ["hin_Latn", "eng_Latn"] });
 * // [{ text: "Yaar", lang: "hin_Latn", score: ... }, ..., { text: "office", lang: "eng_Latn", ... }, ...]
 * ```
 *
 * @category Language of every word
 */
export async function switchLangs(text: string, opts: SwitchOptions = {}): Promise<Word[]> {
  const sens = opts.sensitivity;
  if (sens !== undefined && sens !== null && !(sens >= 0 && sens <= 1)) throw new YellowMistError("sensitivity must be between 0 and 1");
  const words = nfc(text).split(/\s+/u).filter(Boolean);
  if (!words.length) return [];
  const r = opts.model ? customRef("switch", opts.model, opts.revision) : opts.langs?.length ? forLanguages("switch", opts.langs) : opts.region ? regionRef("switch", opts.region)
    : forText("switch", text);
  return withModel("switch", r, opts.precision ?? "auto", async (m) => {
    // output classes: the head has one more output than the language list, "other" (numbers, symbols)
    const labels = m.labels.includes("other") ? m.labels : [...m.labels, "other"];
    let allow: Float32Array | undefined;
    if (opts.langs?.length) {
      allow = new Float32Array(labels.length).fill(-Infinity);
      labels.forEach((l, i) => { if (opts.langs!.includes(l) || l === "other") allow![i] = 0; });
    }
    const groups = wordGroups(words, m.length - 1);
    const spans: number[][] = [];
    const seqs = groups.map(g => {
      const ids = [EOT];
      const idx = [-1];
      g.forEach((w, k) => {
        if (k) { ids.push(m.ids.get(" ") ?? 1); idx.push(-1); }
        const c = m.chars(w);
        ids.push(...c);
        idx.push(...c.map(() => k));
      });
      spans.push(idx);
      return ids;
    });
    const outs = await m.run(seqs);
    const scored: [string, Float64Array][] = [];
    groups.forEach((g, gi) => {
      const [lg] = outs[gi];
      const idx = spans[gi];
      g.forEach((w, k) => {
        const score = new Float64Array(lg.k);
        let cnt = 0;
        idx.forEach((v, t) => {
          if (v !== k || t >= lg.n) return;
          for (let c = 0; c < lg.k; c++) score[c] += lg.data[t * lg.k + c];
          cnt++;
        });
        for (let c = 0; c < lg.k; c++) score[c] = score[c] / Math.max(cnt, 1) + (allow ? allow[c] : 0);
        scored.push([w, score]);
      });
    });
    const argmax = (s: ArrayLike<number>) => { let b = 0; for (let c = 1; c < s.length; c++) if (s[c] > s[b]) b = c; return b; };
    const other = labels.indexOf("other");
    let bias: Float64Array | null = null;
    if (sens !== undefined && sens !== null && sens !== 0.5) {
      const counts = new Array(labels.length).fill(0);
      for (const [, s] of scored) { const j = argmax(s); if (j !== other) counts[j]++; }
      if (counts.some((c) => c > 0)) {
        const main = argmax(counts);                   // the text's main language: the most common first pick
        bias = new Float64Array(labels.length).fill((2 * sens - 1) * Math.log(4));
        bias[main] = 0; if (other >= 0) bias[other] = 0;
      }
    }
    return scored.map(([w, score]) => {
      const best = argmax(score);
      let z = 0;
      for (let c = 0; c < score.length; c++) z += Math.exp(score[c] - score[best]);
      const j = bias ? argmax(Array.from(score, (v, c) => v + bias![c])) : best;
      return { text: w, lang: labels[j], score: Math.exp(score[j] - score[best]) / z };
    });
  });
}

