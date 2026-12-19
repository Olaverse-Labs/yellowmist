import { pick } from "../manifest.js";
import type { ModelOptions } from "../options.js";
import { argmaxRow, withModel } from "../runtime.js";
import { cps, nfc, piecesAtSpaces } from "../text.js";

/** Split text into words. lang: "tha_Thai", "lao_Laoo", "khm_Khmr" or "mya_Mymr". Thai keeps its spaces as word
 * breaks; for the other scripts spaces are removed first, as in training. */
export async function segment(text: string, lang: string, opts: ModelOptions = {}): Promise<string[]> {
  return withModel("segment", pick("segment", lang, opts.model, opts.revision, opts.region), opts.precision ?? "auto", async (m) => {
    let t = nfc(text);
    if (lang !== "tha_Thai") t = t.replace(/ /g, "");
    if (!t.trim()) return [];
    const tag = m.token(`<|lang:${lang}|>`);
    const pieces = piecesAtSpaces(t, m.length - 1);
    const outs = await m.run(pieces.map(p => [tag, ...m.chars(p)]));
    const words: string[] = [];
    pieces.forEach((p, i) => {
      const [lg] = outs[i];
      let cur = "";
      cps(p).forEach((c, k) => {
        if (c === " ") { if (cur) words.push(cur); cur = ""; return; }
        if (cur && argmaxRow(lg.data, k + 1, lg.k) === 1) { words.push(cur); cur = ""; }
        cur += c;
      });
      if (cur) words.push(cur);
    });
    return words;
  });
}
