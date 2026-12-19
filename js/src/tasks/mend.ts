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

/**
 * Never change these words (names, slang, brand names...): no correction, no tone marks or accents added. Applies
 * to {@link mend}, {@link check} and {@link flag} from now on, for this page or process (it is not saved). Case
 * does not matter; punctuation around a word in the text is ignored when matching.
 *
 * @param words - one word or a list; blank entries are skipped
 * @param lang - only for this language; default every language
 *
 * @example
 * ```js
 * ym.ignore(["Olaverse", "YellowMIST"]);
 * ym.ignore("oja", "yor_Latn");
 * ```
 *
 * @category Autocorrect
 */
export function ignore(words: string | string[], lang?: string): void {
  const s = IGNORE.get(lang ?? "") ?? new Set<string>();
  for (const w of Array.isArray(words) ? words : [words]) if (w.trim()) s.add(key(w));
  IGNORE.set(lang ?? "", s);
}

/**
 * Undo {@link ignore} for these words.
 *
 * @param words - one word or a list
 * @param lang - remove them from this language's list; default the every-language list. A word added for every
 *   language is not removed by naming a language.
 *
 * @category Autocorrect
 */
export function unignore(words: string | string[], lang?: string): void {
  const s = IGNORE.get(lang ?? "");
  if (s) for (const w of Array.isArray(words) ? words : [words]) s.delete(key(w));
}

/**
 * The words {@link ignore} keeps unchanged.
 *
 * @param lang - list this language's words plus the every-language list; default the every-language list only
 * @returns the words, lowercased and NFC-normalised, sorted
 *
 * @category Autocorrect
 */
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

/**
 * One fix from {@link check}: replace `text.slice(start, end)` (which is `before`) with `after`. Punctuation
 * around a word is left out of the fix when it does not change.
 *
 * @category Result types
 */
export interface Fix {
  /** where the fix starts: a JS string (UTF-16) index into the text you passed */
  start: number;
  /** where it ends (exclusive), same units as `start` */
  end: number;
  /** the text being replaced, `text.slice(start, end)` */
  before: string;
  /** the replacement */
  after: string;
  /** `"spelling"` (not a word), `"context"` (a real word used wrongly) or `"accents"` (tone marks or accents put
   * back) */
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
/**
 * Options for {@link mend}: the {@link ModelOptions} plus the autocorrect settings. Each setting defaults to the
 * language's calibrated value.
 *
 * @category Option types
 */
export interface MendOptions extends ModelOptions {
  /**
   * `false` skips the tone-mark and accent pass.
   *
   * @defaultValue `true`
   */
  restore?: boolean;
  /**
   * What {@link MendResult.text} shows: `"auto"` (the correction), `"suggest"` or `"off"` (the input). Does not
   * change {@link MendResult.suggestion}.
   *
   * @defaultValue the language's calibrated mode (`"auto"` when it has none)
   */
  mode?: "auto" | "suggest" | "off";
  /**
   * How sure the model must be that a word is wrong before trying to fix it, 0-1.
   *
   * @defaultValue calibrated (`0.5` when the model has none)
   */
  threshold?: number;
  /**
   * How much better a fix must score than the typed word (higher: fewer, safer changes).
   *
   * @defaultValue calibrated (`1.0` when the model has none)
   */
  margin?: number;
  /**
   * How sure the model must be before adding a tone mark or accent, 0-1.
   *
   * @defaultValue calibrated (`0.5` when the model has none)
   */
  restoreConfidence?: number;
  /**
   * One knob, 0-1: 0.5 = calibrated, higher = more corrections and tone marks, lower = fewer. Above 0.75 it also
   * puts tone marks back on words that are common as typed. The settings above still win over it.
   *
   * @defaultValue `0.5`
   */
  eagerness?: number;
  /**
   * Which fixes to make: `"spelling"`, `"context"`, `"accents"`, or a list of them.
   *
   * @defaultValue all three: `["spelling", "context", "accents"]`
   */
  kinds?: Kind | Kind[];
}

/**
 * Options for {@link check}: those of {@link MendOptions} except `restore` and `mode`, plus `range`.
 *
 * @category Option types
 */
export interface CheckOptions extends Omit<MendOptions, "restore" | "mode"> {
  /**
   * `[start, end]` as JS string indexes: only words overlapping it are fixed; the rest of the text is still read
   * as context. With `start === end`, the word touching that position.
   *
   * @defaultValue the whole `text`
   */
  range?: [number, number];
}

/**
 * Fix typos and real-word errors, and put back missing tone marks and accents (YellowMIST Mend). Words given to
 * {@link ignore} are never changed.
 *
 * @param text - the text to correct
 * @param lang - its language, e.g. `"yor_Latn"` (see `languages("mend")`)
 * @param opts - {@link MendOptions}; every calibrated setting can be overridden
 * @returns a {@link MendResult}: `suggestion` is the corrected text (NFC-normalised);
 *   `text` is what to show (the correction when the mode is `"auto"`, else the input as given)
 *
 * @throws
 * - {@link YellowMistError} when `lang` is not supported, when the `region` model does not cover it or does
 *   not exist, or when `eagerness` is outside 0-1.
 * - `Error` when `kinds` names an unknown kind, or when a model file cannot be downloaded.
 *
 * @example
 * ```js
 * const r = await ym.mend("Mo fe lo si oja", "yor_Latn");
 * r.suggestion;   // the text with tone marks put back
 * ```
 *
 * @category Autocorrect
 */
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

/**
 * The fixes Mend would make, as positioned edits, in order and never overlapping. Show them (e.g. underline), then
 * make the ones the person accepts with {@link apply}. Words given to {@link ignore} are never changed. Always
 * includes the tone-mark and accent pass (unless `kinds` leaves out `"accents"`).
 *
 * Words are split at single spaces, so positions match the text you passed.
 *
 * @param text - the text to check
 * @param lang - its language, e.g. `"yor_Latn"`
 * @param opts - {@link CheckOptions}; `range` limits the fixes to part of the text
 * @returns the {@link Fix | fixes}, sorted by position; `[]` when there are none, and also when NFC normalisation
 *   changes the number of space-separated words in the text
 *
 * @throws
 * - {@link YellowMistError} when `lang` is not supported, when the `region` model does not cover it or does
 *   not exist, or when `eagerness` is outside 0-1.
 * - `Error` when `kinds` names an unknown kind, or when a model file cannot be downloaded.
 *
 * @example
 * ```js
 * const fixes = await ym.check(text, "yor_Latn");
 * const fixed = ym.apply(text, fixes.filter((f) => f.kind !== "context"));
 * ```
 *
 * @category Autocorrect
 */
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

/**
 * Make fixes from {@link check} in a text. Does not load a model.
 *
 * A fix whose `before` no longer matches the text at its place (the text changed since `check`) is skipped, as is
 * one overlapping an earlier fix. The fixes may be in any order.
 *
 * @param text - the text the fixes were made for
 * @param fixes - the fixes to make, e.g. the ones the person accepted
 * @returns `text` with those fixes made
 *
 * @category Autocorrect
 */
export function apply(text: string, fixes: Fix[]): string {
  let out = "", pos = 0;
  for (const f of [...fixes].sort((x, y) => x.start - y.start || x.end - y.end)) {
    if (f.start < pos || text.slice(f.start, f.end) !== f.before) continue;
    out += text.slice(pos, f.start) + f.after;
    pos = f.end;
  }
  return out + text.slice(pos);
}

/**
 * Spell-check view: every word, with `true` where the model thinks it is wrong. Flags only; it suggests no fixes
 * (use {@link check} for those). Words given to {@link ignore} are never flagged.
 *
 * @param text - the text (NFC-normalised before splitting)
 * @param lang - its language, e.g. `"yor_Latn"`
 * @param opts - the {@link ModelOptions}, plus `threshold` (how sure the model must be that a word is wrong, 0-1;
 *   default calibrated, `0.5` when the model has none) and `eagerness` (0-1: `0.5` = calibrated, higher flags more,
 *   lower fewer; `threshold` still wins)
 * @returns `[word, flagged]` pairs, one per space-separated word, in order
 *
 * @throws
 * - {@link YellowMistError} when `lang` is not supported, when the `region` model does not cover it or does
 *   not exist, or when `eagerness` is outside 0-1.
 * - `Error` when a model file cannot be downloaded.
 *
 * @category Autocorrect
 */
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
