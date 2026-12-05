import { customRef, forLanguages, forText, ref as regionRef } from "../manifest.js";
import { load, type Precision } from "../runtime.js";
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
}

/** The language of every whitespace-separated word. */
export async function switchLangs(text: string, opts: SwitchOptions = {}): Promise<Word[]> {
  const words = nfc(text).split(/\s+/u).filter(Boolean);
  if (!words.length) return [];
  const r = opts.model ? customRef("switch", opts.model, opts.revision) : opts.langs?.length ? forLanguages("switch", opts.langs) : opts.region ? regionRef("switch", opts.region)
    : forText("switch", text);
  const m = await load(r, opts.precision ?? "auto");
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
  const result: Word[] = [];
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
      let best = 0;
      for (let c = 1; c < lg.k; c++) if (score[c] > score[best]) best = c;
      let z = 0;
      for (let c = 0; c < lg.k; c++) z += Math.exp(score[c] - score[best]);
      result.push({ text: w, lang: labels[best], score: 1 / z });
    });
  });
  return result;
}

