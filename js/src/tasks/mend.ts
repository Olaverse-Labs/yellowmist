// Autocorrect and tone-mark / accent restoration (YellowMIST Mend), one model for all its languages.
import { pick, type ModelRef } from "../manifest.js";
import type { ModelOptions } from "../options.js";
import { KINDS, MendModel, splitCore, type Kind, type MendResult } from "../mend/system.js";
import type { Precision } from "../runtime.js";
import { nfc, piecesAtSpaces, piecesWithTokens } from "../text.js";
import { use } from "../pool.js";

let ortImpl: any = null;
export function setMendOrt(o: any) { ortImpl = o; }

// --- words never changed -----------------------------------------------------------------------------------------
const IGNORE = new Map<string, Set<string>>();     // lang ("" = every language) -> lowercased NFC words
const key = (w: string) => w.trim().toLowerCase().normalize("NFC");

/** Never change these words (names, slang, brand names...): no correction, no tone marks or accents added.
 * `lang`: only for this language; default every language. Case does not matter. */
export function ignore(words: string | string[], lang?: string): void {
  const s = IGNORE.get(lang ?? "") ?? new Set<string>();
  for (const w of Array.isArray(words) ? words : [words]) if (w.trim()) s.add(key(w));
  IGNORE.set(lang ?? "", s);
}

/** Undo ignore() for these words (in `lang`, or the every-language list). */
export function unignore(words: string | string[], lang?: string): void {
  const s = IGNORE.get(lang ?? "");
  if (s) for (const w of Array.isArray(words) ? words : [words]) s.delete(key(w));
}

/** The words ignore() keeps unchanged: for `lang` (its own plus the every-language list), or every-language only. */
export function ignored(lang?: string): string[] {
  return [...new Set([...(IGNORE.get("") ?? []), ...(lang ? IGNORE.get(lang) ?? [] : [])])].sort();
}

const ignoredSet = (lang: string) => new Set([...(IGNORE.get("") ?? []), ...(IGNORE.get(lang) ?? [])]);

function kindsOf(k?: Kind | Kind[]): readonly Kind[] {
  if (k === undefined) return KINDS;
  const ks = Array.isArray(k) ? k : [k];
  const bad = ks.filter(x => !KINDS.includes(x));
  if (bad.length) throw new Error(`kinds must be among ${KINDS.join(", ")}; got ${bad.join(", ")}`);
  return ks;
}

/** One fix from check(): replace text.slice(start, end) (= `before`) with `after`. */
export interface Fix {
  /** a JS string index into the text you passed */
  start: number;
  end: number;
  before: string;
  after: string;
  /** "spelling" (not a word), "context" (a real word used wrongly) or "accents" (tone marks or accents put back) */
  kind: Kind;
}

/** @internal load the model ahead of time (preload) */
export function preloadMend(r: ModelRef, precision: Precision): Promise<void> {
  return use("mend", r, precision, async () => MendModel.load(r, precision, ortImpl ?? (await import("onnxruntime-web"))), () => undefined);
}

function withMend<R>(lang: string, precision: Precision, opts: ModelOptions, fn: (m: MendModel) => R | Promise<R>): Promise<R> {
  const r = pick("mend", lang, opts.model, opts.revision, opts.region);
  return use("mend", r, precision, async () => MendModel.load(r, precision, ortImpl ?? (await import("onnxruntime-web"))), fn);
}
/** Fix typos and real-word errors, and put back missing tone marks and accents. `suggestion` is the corrected
 * text; `text` is what to show (the correction when the language's mode is "auto", else the input). */
export interface MendOptions extends ModelOptions {
  /** false skips the tone-mark and accent pass */
  restore?: boolean;
  /** "auto", "suggest" or "off" (what `text` shows); default: the language's calibrated mode */
  mode?: "auto" | "suggest" | "off";
  /** how sure the model must be that a word is wrong before trying to fix it, 0-1; default calibrated */
  threshold?: number;
  /** how much better a fix must score than the typed word (higher: fewer, safer changes); default calibrated */
  margin?: number;
  /** how sure the model must be before adding a tone mark or accent, 0-1; default calibrated */
  restoreConfidence?: number;
  /** one knob, 0-1: 0.5 = calibrated, higher = more corrections and tone marks, lower = fewer (the settings above still win) */
  eagerness?: number;
  /** which fixes to make: "spelling", "context", "accents" (default all) */
  kinds?: Kind | Kind[];
}

export interface CheckOptions extends Omit<MendOptions, "restore" | "mode"> {
  /** [start, end]: only words overlapping it are fixed; the rest of the text is still read as context */
  range?: [number, number];
}

/** Fix typos and put back tone marks and accents. Every calibrated setting can be overridden in `opts`. */
export async function mend(text: string, lang: string, opts: MendOptions = {}): Promise<MendResult> {
  return withMend(lang, opts.precision ?? "auto", opts, async (m) => {
    const over = { mode: opts.mode, tau: opts.threshold, margin: opts.margin, minConf: opts.restoreConfidence, eagerness: opts.eagerness };
    const mode = m.settings(lang, over).mode;
    const ks = kindsOf(opts.kinds), ign = ignoredSet(lang);
    const pieces = piecesAtSpaces(nfc(text), m.L - 6);
    const parts: string[] = [];
    for (const p of pieces) parts.push((await m.fixDetail(p, lang, opts.restore ?? true, over, ks, ign))[0].join(" "));
    const suggestion = pieces.length ? parts.join(" ") : text;
    return { text: mode === "auto" ? suggestion : text, suggestion, mode };
  });
}

/** The fixes Mend would make, as edits, in order and never overlapping. Show them (e.g. underline), then make the
 * ones the person accepts with apply(text, fixes). Words given to ignore() are never changed. */
export async function check(text: string, lang: string, opts: CheckOptions = {}): Promise<Fix[]> {
  return withMend(lang, opts.precision ?? "auto", opts, async (m) => {
    const over = { tau: opts.threshold, margin: opts.margin, minConf: opts.restoreConfidence, eagerness: opts.eagerness };
    const ks = kindsOf(opts.kinds), ign = ignoredSet(lang);
    const toks = text.split(" ");
    const starts: number[] = [];
    let pos = 0;
    for (const t of toks) { starts.push(pos); pos += t.length + 1; }
    const ntoks = nfc(text).split(" ");
    if (ntoks.length !== toks.length) return [];
    const inside = (i: number) => {
      if (!opts.range) return true;
      const [a, b] = opts.range, s0 = starts[i], e0 = starts[i] + toks[i].length;
      return (s0 < b && e0 > a) || (a === b && s0 <= a && a <= e0);
    };
    const fixes: Fix[] = [];
    for (const [piece, idx] of piecesWithTokens(ntoks, m.L - 6)) {
      const active = idx.map(i => i >= 0 && inside(i));
      if (!active.some(x => x)) continue;
      const [out, tags] = await m.fixDetail(piece, lang, true, over, ks, ign, active);
      idx.forEach((i, k) => {
        const tag = tags[k], nw = out[k];
        if (i < 0 || tag === null || nfc(toks[i]) === nw) return;
        const [a, core, b] = splitCore(toks[i]);
        const [na, ncore, nb] = splitCore(nw);
        if (nfc(a) === na && nfc(b) === nb) fixes.push({ start: starts[i] + a.length, end: starts[i] + a.length + core.length, before: core, after: ncore, kind: tag });
        else fixes.push({ start: starts[i], end: starts[i] + toks[i].length, before: toks[i], after: nw, kind: tag });
      });
    }
    return fixes;
  });
}

/** `text` with these fixes made. A fix whose `before` no longer matches the text at its place (the text changed
 * since check) is skipped, as is one overlapping an earlier fix. */
export function apply(text: string, fixes: Fix[]): string {
  let out = "", pos = 0;
  for (const f of [...fixes].sort((x, y) => x.start - y.start || x.end - y.end)) {
    if (f.start < pos || text.slice(f.start, f.end) !== f.before) continue;
    out += text.slice(pos, f.start) + f.after;
    pos = f.end;
  }
  return out + text.slice(pos);
}

/** Spell-check view: every whitespace word with true where the model thinks it is wrong (`threshold`: how sure it
 * must be, 0-1; default calibrated). */
export async function flag(text: string, lang: string, opts: ModelOptions & { threshold?: number; eagerness?: number } = {}): Promise<[string, boolean][]> {
  return withMend(lang, opts.precision ?? "auto", opts, async (m) => {
    const out: [string, boolean][] = [];
    for (const p of piecesAtSpaces(nfc(text), m.L - 6)) {
      const f = await m.flag(p, lang, { tau: opts.threshold, eagerness: opts.eagerness }, ignoredSet(lang));
      p.split(" ").forEach((w, i) => out.push([w, f[i]]));
    }
    return out;
  });
}
