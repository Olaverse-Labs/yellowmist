import { pick } from "../manifest.js";
import type { ModelOptions } from "../options.js";
import { fetchJson } from "../hub.js";
import { argmaxRow, load, type Precision } from "../runtime.js";
import { DROP, P_DEFAULT, cps, nfc, piecesAtSpaces, punctMap, squash } from "../text.js";

const CLASSES = ["none", "period", "comma", "question", "exclaim"];

/** Put back punctuation and capitals, in the language's own marks. `lang` is a FLORES-style label such as
 * "yor_Latn" or "hin_Deva". Existing punctuation is removed first, so the output is the model's own. */
export async function punct(text: string, lang: string, opts: ModelOptions = {}): Promise<string> {
  const m = await load(pick("punct", lang, opts.model, opts.revision), opts.precision ?? "auto");
  if (!m.extra.punct) m.extra.punct = await fetchJson(m.ref, "punct.json");
  const meta = m.extra.punct;
  const pm = punctMap(lang);
  const s = squash(cps(nfc(text)).filter(c => !(c in pm) && !DROP.has(c)).join("").toLowerCase());
  if (!s) return "";
  const glyph: Record<number, string> = { ...P_DEFAULT };
  for (const [k, v] of Object.entries(meta.glyphs?.[lang] ?? {})) {
    glyph[/^\d+$/.test(k) ? Number(k) : CLASSES.indexOf(k)] = v as string;
  }
  const cased = (meta.cased ?? []).includes(lang);
  const pieces = piecesAtSpaces(s, m.length - 1);
  const tag = m.token(`<|lang:${lang}|>`);
  const outs = await m.run(pieces.map(p => [tag, ...m.chars(p)]));
  return pieces.map((p, i) => {
    const [pp, pc] = outs[i];
    let buf = "";
    cps(p).forEach((ch, k) => {
      buf += cased && argmaxRow(pc.data, k + 1, pc.k) === 1 ? ch.toUpperCase() : ch;
      const cls = argmaxRow(pp.data, k + 1, pp.k);
      if (cls) buf += glyph[cls];
    });
    return buf;
  }).join(" ");
}
