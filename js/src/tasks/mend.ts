// Autocorrect and tone-mark / accent restoration (YellowMIST Mend), one model for all its languages.
import { pick } from "../manifest.js";
import type { ModelOptions } from "../options.js";
import { MendModel, type MendResult } from "../mend/system.js";
import type { Precision } from "../runtime.js";
import { nfc, piecesAtSpaces } from "../text.js";

let ortImpl: any = null;
export function setMendOrt(o: any) { ortImpl = o; }

const cache = new Map<string, Promise<MendModel>>();

async function model(lang: string, precision: Precision, opts: ModelOptions = {}): Promise<MendModel> {
  const r = pick("mend", lang, opts.model, opts.revision, opts.region);
  const key = `${r.repo}:${precision}`;
  let p = cache.get(key);
  if (!p) {
    p = (async () => MendModel.load(r, precision, ortImpl ?? (await import("onnxruntime-web"))))();
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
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
}

/** Fix typos and put back tone marks and accents. Every calibrated setting can be overridden in `opts`. */
export async function mend(text: string, lang: string, opts: MendOptions = {}): Promise<MendResult> {
  const m = await model(lang, opts.precision ?? "auto", opts);
  const over = { mode: opts.mode, tau: opts.threshold, margin: opts.margin, minConf: opts.restoreConfidence, eagerness: opts.eagerness };
  const mode = m.settings(lang, over).mode;
  const pieces = piecesAtSpaces(nfc(text), m.L - 6);
  const parts: string[] = [];
  for (const p of pieces) parts.push(await m.fix(p, lang, opts.restore ?? true, over));
  const suggestion = pieces.length ? parts.join(" ") : text;
  return { text: mode === "auto" ? suggestion : text, suggestion, mode };
}

/** Spell-check view: every whitespace word with true where the model thinks it is wrong (`threshold`: how sure it
 * must be, 0-1; default calibrated). */
export async function flag(text: string, lang: string, opts: ModelOptions & { threshold?: number; eagerness?: number } = {}): Promise<[string, boolean][]> {
  const m = await model(lang, opts.precision ?? "auto", opts);
  const out: [string, boolean][] = [];
  for (const p of piecesAtSpaces(nfc(text), m.L - 6)) {
    const f = await m.flag(p, lang, { tau: opts.threshold, eagerness: opts.eagerness });
    p.split(" ").forEach((w, i) => out.push([w, f[i]]));
  }
  return out;
}
