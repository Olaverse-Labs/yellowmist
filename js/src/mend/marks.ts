// Optional marks for every script at once: a port of ymkit.marks (graphemes, fold, apply, pairs). Code points, not
// UTF-16 units; the combining test uses Python's canonical combining classes (ccc.ts) so graphemes match exactly.
import { combining } from "./ccc.js";

export const NONE = "|";

export const SUBSTITUTE: Record<string, string> = {
  "ɓ": "b", "Ɓ": "B", "ɗ": "d", "Ɗ": "D", "ƙ": "k", "Ƙ": "K", "ƴ": "y", "Ƴ": "Y",
  "ɛ": "e", "Ɛ": "E", "ɔ": "o", "Ɔ": "O", "ŋ": "n", "Ŋ": "N", "ɖ": "d", "Ɖ": "D",
  "ƒ": "f", "Ƒ": "F", "ɣ": "g", "Ɣ": "G", "ʋ": "v", "Ʋ": "V", "ɲ": "n", "Ɲ": "N",
  "ł": "l", "Ł": "L", "ı": "i", "ø": "o", "Ø": "O", "đ": "d", "Đ": "D", "ŧ": "t", "ŀ": "l",
};
const SPELLING_MARKS: Record<string, Set<string>> = {
  Cyrl: new Set(["̆"]),
  Arab: new Set(["ٔ", "ٕ", "ٓ"]),
};
export const SEPARATE_MARK_SCRIPTS = new Set(["Arab", "Hebr", "Syrc", "Thaa"]);
export const RESTORE_SCRIPTS = new Set(["Latn", "Cyrl", "Grek", ...SEPARATE_MARK_SCRIPTS]);

const isComb = (ch: string) => combining(ch.codePointAt(0)!);

export function graphemes(text: string, script: string): string[] {
  const t = SEPARATE_MARK_SCRIPTS.has(script) ? text.normalize("NFC") : text.normalize("NFD");
  const out: string[] = [];
  for (const ch of t) {
    const last = out.length ? out[out.length - 1] : "";
    if (out.length && isComb(ch) && last && !isComb(Array.from(last)[0])) out[out.length - 1] = last + ch;
    else out.push(ch);
  }
  return out;
}

export function split(g: string, script: string): [string, string, string] {
  const cp = Array.from(g);
  let base = cp[0];
  const marks = cp.slice(1);
  const keep = SPELLING_MARKS[script] ?? new Set<string>();
  const spelling = marks.filter(m => keep.has(m)).join("");
  const optional = marks.filter(m => !keep.has(m)).join("");
  let sub = "";
  if (base in SUBSTITUTE) { sub = base; base = SUBSTITUTE[base]; }
  return [(base + spelling).normalize("NFC"), sub, optional];
}

export const fold = (g: string, script: string) => split(g, script)[0];

export function apply(folded: string, lab: string): string {
  if (lab === NONE) return folded;
  const i = lab.indexOf("|");
  const sub = lab.slice(0, i), marks = lab.slice(i + 1);
  if (sub) folded = sub + Array.from(folded.normalize("NFD")).slice(1).join("");
  return (folded.normalize("NFD") + marks).normalize("NFC");
}

export function foldText(text: string, script: string): string {
  if (!RESTORE_SCRIPTS.has(script)) return text.normalize("NFC");
  return graphemes(text, script).map(g => fold(g, script)).join("");
}

/** -> [folded graphemes, labels], aligned 1:1. */
export function pairs(text: string, script: string): [string[], string[]] {
  if (!RESTORE_SCRIPTS.has(script)) {
    const gs = Array.from(text.normalize("NFC"));
    return [gs, gs.map(() => NONE)];
  }
  const f: string[] = [], l: string[] = [];
  for (const g of graphemes(text, script)) {
    const [a, sub, opt] = split(g, script);
    f.push(a); l.push(`${sub}|${opt}`);
  }
  return [f, l];
}
