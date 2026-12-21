import { pick } from "../manifest.js";
import type { ModelOptions } from "../options.js";
import { argmaxRow, withModel } from "../runtime.js";
import { cps, nfc, piecesAtSpaces } from "../text.js";

// The segmented script's code points; the model only decides breaks between them (and next to punctuation).
const SCRIPT: Record<string, [number, number][]> = {
  tha_Thai: [[0x0e00, 0x0e7f]],
  lao_Laoo: [[0x0e80, 0x0eff]],
  khm_Khmr: [[0x1780, 0x17ff], [0x19e0, 0x19ff]],
  mya_Mymr: [[0x1000, 0x109f], [0xa9e0, 0xa9ff], [0xaa60, 0xaa7f]],
};
// Thai sentence-final particles split off the word before them; longest first. Forms that do not end ordinary words.
const PARTICLES: Record<string, string[]> = { tha_Thai: ["นะครับ", "นะคะ", "หน่อย", "ครับ", "ค่ะ"] };

/** "s" the segmented script, "m" a combining mark, "w" another letter or digit, "p" anything else. */
function kind(c: string, lang: string): string {
  const o = c.codePointAt(0)!;
  if ((SCRIPT[lang] ?? []).some(([a, b]) => a <= o && o <= b)) return "s";
  if (/\p{M}/u.test(c)) return "m";
  return /[\p{L}\p{N}]/u.test(c) ? "w" : "p";
}

/** The model's break, overruled where the scripts decide (as the Python and Rust libraries do). */
function brk(prev: string, c: string, modelSays: boolean, lang: string): boolean {
  const a = kind(prev, lang), b = kind(c, lang);
  if (b === "m" || (a === "w" && b === "w")) return false;
  if ((a === "s" && b === "w") || (a === "w" && b === "s")) return true;
  return modelSays;
}

/** Lao, Khmer, Burmese: drop the spaces between two letters of the script, as in training; others stay breaks. */
function dropSpaces(text: string, lang: string): string {
  const c = cps(text);
  return c.filter((ch, k) => !(ch === " " && k > 0 && k < c.length - 1
    && kind(c[k - 1], lang) === "s" && kind(c[k + 1], lang) === "s")).join("");
}

function splitParticles(words: string[], lang: string): string[] {
  const parts = PARTICLES[lang];
  if (!parts) return words;
  const out: string[] = [];
  for (const w of words) {
    const pt = parts.find(p => w.endsWith(p) && cps(w).length - cps(p).length >= 2);
    if (pt) out.push(w.slice(0, w.length - pt.length), pt);
    else out.push(w);
  }
  return out;
}

/**
 * Split text written without spaces between words into words.
 *
 * Thai keeps its spaces as word breaks; for Lao, Khmer and Burmese, the spaces between two letters of the script are
 * removed first, as in training. The text is NFC-normalised. A run of letters or digits in another script (`Ürümqi`,
 * `1800`) stays one word, and Thai sentence-final particles (`หน่อย`, `ครับ`, `ค่ะ`, `นะคะ`, `นะครับ`) are split off
 * the word before them.
 *
 * @param text - the text
 * @param lang - `"tha_Thai"`, `"lao_Laoo"`, `"khm_Khmr"` or `"mya_Mymr"` (see `languages("segment")`)
 * @param opts - {@link ModelOptions}: `precision`, `model`, `revision`, `region`
 * @returns the words in order; `[]` when the text is empty or only spaces
 *
 * @throws
 * - {@link YellowMistError} when `lang` is not supported, or when the `region` model does not cover it or
 *   does not exist.
 * - `Error` when a model file cannot be downloaded, or when your own `model` has no tag for `lang`.
 *
 * @example
 * ```js
 * await ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai");
 * // ["ภาษาไทย", "ไม่", "มี", "ช่องว่าง", "ระหว่าง", "คำ"]
 * ```
 *
 * @category Word boundaries
 */
export async function segment(text: string, lang: string, opts: ModelOptions = {}): Promise<string[]> {
  return withModel("segment", pick("segment", lang, opts.model, opts.revision, opts.region), opts.precision ?? "auto", async (m) => {
    let t = nfc(text);
    if (lang !== "tha_Thai") t = dropSpaces(t, lang);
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
        if (cur && brk(cps(cur).at(-1)!, c, argmaxRow(lg.data, k + 1, lg.k) === 1, lang)) { words.push(cur); cur = ""; }
        cur += c;
      });
      if (cur) words.push(cur);
    });
    return splitParticles(words, lang);
  });
}
