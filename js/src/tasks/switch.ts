import { customRef, forLanguages, forText, ref as regionRef, YellowMistError } from "../manifest.js";
import { withModel, type Precision } from "../runtime.js";
import { nfc, wordGroups } from "../text.js";

const EOT = 3;

export interface Word {
  text: string;
  /** FLORES-style label, or "other" for numbers, punctuation and symbols */
  lang: string;
  /** the model's probability for that label */
  score: number;
}

export interface SwitchOptions {
  /** the languages this user writes, e.g. ["hin_Latn", "eng_Latn"]: much more accurate, and needed for Latin
   * script unless `region` is given */
  langs?: string[];
  /** WA, ESA, AMR, AP, EU, AR, INN, INS, CY, ET, OA or SEA, when langs is not known */
  region?: string;
  precision?: Precision;
  /** your own model for this call: a Hub repo id or a base URL (e.g. one made with yellowmist.train) */
  model?: string;
  revision?: string;
  /** how readily a word is marked as switching away from the text's main language, 0-1: 0.5 = the model as is,
   * 1 = other languages' odds x4 (more switches caught, more false alarms), 0 = /4. `score` stays the model's own
   * probability for the chosen label. */
  sensitivity?: number;
}

/** The language of every whitespace-separated word. */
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

