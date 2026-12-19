import { pick } from "../manifest.js";
import type { ModelOptions } from "../options.js";
import { fetchJson } from "../hub.js";
import { argmaxRow, withModel, type Precision } from "../runtime.js";
import { DROP, P_DEFAULT, cps, nfc, piecesAtSpaces, punctMap, squash } from "../text.js";

const CLASSES = ["none", "period", "comma", "question", "exclaim"];

/** Each word comes out lowercase, Capitalised or ALL CAPS, never "HELLo" (per-character predictions can disagree
 * inside a word). ALL CAPS needs every letter predicted upper; otherwise the first letter decides. */
export function wordCase(p: string[], up: boolean[]): boolean[] {
  const out = [...up], n = p.length, sep = (c: string) => c === " " || c === "-";
  let i = 0;
  while (i < n) {
    if (sep(p[i])) { i++; continue; }
    let j = i;
    while (j < n && !sep(p[j])) j++;
    const letters: number[] = [];
    for (let k = i; k < j; k++) if (/\p{L}/u.test(p[k])) letters.push(k);
    if (letters.length) {
      const allUp = letters.length > 1 && letters.every((k) => up[k]);
      for (const k of letters) out[k] = allUp || (k === letters[0] && up[k]);
    }
    i = j;
  }
  return out;
}

/**
 * Put back punctuation and capitals, in the language's own marks (। for Hindi, ። for Amharic, ، and ؟ for Arabic
 * script). Sentence-end, comma, question and exclamation marks are restored.
 *
 * The text is NFC-normalised, its existing punctuation is removed and it is lowercased first, so the output is the
 * model's own. Runs of whitespace become one space. Languages written without capitals get punctuation only.
 *
 * @param text - the text, with or without punctuation
 * @param lang - its language, a FLORES-style label such as `"yor_Latn"` or `"hin_Deva"` (see `languages("punct")`)
 * @param opts - {@link ModelOptions}: `precision`, `model`, `revision`, `region`
 * @returns the text with punctuation and capitals; `""` when the text has no words
 *
 * @throws
 * - {@link YellowMistError} when no built-in model supports `lang` (the message suggests close labels), or
 *   when the `region` model does not cover it or does not exist.
 * - `Error` when a model file cannot be downloaded, or when your own `model` has no tag for `lang`.
 *
 * @example
 * ```js
 * await ym.punct("e kaaro bawo ni", "yor_Latn");
 * ```
 *
 * @category Punctuation
 */
export async function punct(text: string, lang: string, opts: ModelOptions = {}): Promise<string> {
  return withModel("punct", pick("punct", lang, opts.model, opts.revision, opts.region), opts.precision ?? "auto", async (m) => {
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
      const chars = cps(p);
      const up = cased ? wordCase(chars, chars.map((_, k) => argmaxRow(pc.data, k + 1, pc.k) === 1)) : chars.map(() => false);
      let buf = "";
      chars.forEach((ch, k) => {
        buf += up[k] ? ch.toUpperCase() : ch;
        const cls = argmaxRow(pp.data, k + 1, pp.k);
        if (cls) buf += glyph[cls];
      });
      return buf;
    }).join(" ");
  });
}
