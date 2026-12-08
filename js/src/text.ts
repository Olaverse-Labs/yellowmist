// Text helpers shared by the tasks. Everything works on Unicode code points (Array.from), not UTF-16 units, so
// lengths and positions match the Python package and the models' training exactly.

export const P_ALL: Record<string, number> = {
  ".": 1, "।": 1, "॥": 1, "።": 1, "۔": 1, "։": 1, "။": 1, "។": 1, "៕": 1, "།": 1,
  ",": 2, "،": 2, "፣": 2, "၊": 2, "؛": 2, ";": 2, ":": 2, "፤": 2, "፥": 2,
  "?": 3, "؟": 3, "፧": 3, "!": 4,
};
export const P_DEFAULT: Record<number, string> = { 1: ".", 2: ",", 3: "?", 4: "!" };
export const DROP = new Set(["¿", "¡"]);

export const cps = (s: string): string[] => Array.from(s);
export const nfc = (s: string): string => s.normalize("NFC");

export function punctMap(lang: string): Record<string, number> {
  return lang.endsWith("_Grek") ? { ...P_ALL, ";": 3 } : P_ALL;
}

/** Python's " ".join(s.split()): collapse every run of whitespace to one space and trim. */
export const squash = (s: string): string => s.split(/\s+/u).filter(Boolean).join(" ");

/** Cut text into pieces of at most `limit` code points, at spaces where possible (same as the Python package). */
export function piecesAtSpaces(text: string, limit: number): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  for (const word of text.split(" ")) {
    let w = cps(word);
    while (w.length > limit) {
      if (cur.length) { out.push(cur.join("")); cur = []; }
      out.push(w.slice(0, limit).join(""));
      w = w.slice(limit);
    }
    if (cur.length && cur.length + 1 + w.length > limit) { out.push(cur.join("")); cur = w; }
    else cur = cur.length ? [...cur, " ", ...w] : w;
  }
  if (cur.length) out.push(cur.join(""));
  return out;
}

/** Exactly piecesAtSpaces(tokens.join(" "), limit), each piece with the index of each token it holds (-1 for a piece
 * of a token longer than `limit`, which is never changed). */
export function piecesWithTokens(tokens: string[], limit: number): [string, number[]][] {
  const out: [string, number[]][] = [];
  let cur: string[] = [], idx: number[] = [];
  tokens.forEach((word, i) => {
    let w = cps(word);
    const whole = w.length <= limit;
    while (w.length > limit) {
      if (cur.length) { out.push([cur.join(""), idx]); cur = []; idx = []; }
      out.push([w.slice(0, limit).join(""), [-1]]);
      w = w.slice(limit);
    }
    const t = whole ? i : -1;
    if (cur.length && cur.length + 1 + w.length > limit) { out.push([cur.join(""), idx]); cur = w; idx = [t]; }
    else if (cur.length) { cur = [...cur, " ", ...w]; idx = [...idx, t]; }
    else { cur = w; idx = [t]; }
  });
  if (cur.length) out.push([cur.join(""), idx]);
  return out;
}

/** Group whole words so each group joined by spaces fits in `limit` code points (a longer word is cut). */
export function wordGroups(words: string[], limit: number): string[][] {
  const groups: string[][] = [];
  let cur: string[] = [];
  let n = 0;
  for (let w of words) {
    const c = cps(w);
    if (c.length > limit) w = c.slice(0, limit).join("");
    const len = Math.min(c.length, limit);
    if (cur.length && n + 1 + len > limit) { groups.push(cur); cur = []; n = 0; }
    n += len + (cur.length ? 1 : 0);
    cur.push(w);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

const SCRIPTS: [string, RegExp][] = [
  ["LATIN", /\p{Script=Latin}/u], ["ARABIC", /\p{Script=Arabic}/u], ["DEVANAGARI", /\p{Script=Devanagari}/u],
  ["BENGALI", /\p{Script=Bengali}/u], ["GUJARATI", /\p{Script=Gujarati}/u], ["GURMUKHI", /\p{Script=Gurmukhi}/u],
  ["ORIYA", /\p{Script=Oriya}/u], ["TAMIL", /\p{Script=Tamil}/u], ["TELUGU", /\p{Script=Telugu}/u],
  ["KANNADA", /\p{Script=Kannada}/u], ["MALAYALAM", /\p{Script=Malayalam}/u], ["SINHALA", /\p{Script=Sinhala}/u],
  ["CYRILLIC", /\p{Script=Cyrillic}/u], ["ETHIOPIC", /\p{Script=Ethiopic}/u], ["GREEK", /\p{Script=Greek}/u],
  ["HEBREW", /\p{Script=Hebrew}/u], ["GEORGIAN", /\p{Script=Georgian}/u], ["ARMENIAN", /\p{Script=Armenian}/u],
  ["THAANA", /\p{Script=Thaana}/u], ["SYRIAC", /\p{Script=Syriac}/u], ["TIFINAGH", /\p{Script=Tifinagh}/u],
  ["NKO", /\p{Script=Nko}/u], ["THAI", /\p{Script=Thai}/u], ["LAO", /\p{Script=Lao}/u], ["KHMER", /\p{Script=Khmer}/u],
  ["MYANMAR", /\p{Script=Myanmar}/u], ["TIBETAN", /\p{Script=Tibetan}/u],
];

export const SCRIPT_REGION: Record<string, string> = {
  ARABIC: "AR", DEVANAGARI: "INN", BENGALI: "INN", GUJARATI: "INN", GURMUKHI: "INN", ORIYA: "INN",
  TAMIL: "INS", TELUGU: "INS", KANNADA: "INS", MALAYALAM: "INS", SINHALA: "INS",
  CYRILLIC: "CY", ETHIOPIC: "ET", GREEK: "OA", HEBREW: "OA", GEORGIAN: "OA", ARMENIAN: "OA", THAANA: "OA",
  SYRIAC: "OA", TIFINAGH: "OA", NKO: "OA", THAI: "SEA", LAO: "SEA", KHMER: "SEA", MYANMAR: "SEA", TIBETAN: "SEA",
};

const LETTER = /\p{L}/u;

/** The most common script among the letters of `text` (e.g. "LATIN", "ARABIC"), or null. */
export function mainScript(text: string): string | null {
  const counts = new Map<string, number>();
  for (const c of cps(text)) {
    if (!LETTER.test(c)) continue;
    for (const [name, re] of SCRIPTS) if (re.test(c)) { counts.set(name, (counts.get(name) ?? 0) + 1); break; }
  }
  let best: string | null = null;
  let n = 0;
  for (const [k, v] of counts) if (v > n) { best = k; n = v; }
  return best;
}
