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
  const r = pick("mend", lang, opts.model, opts.revision);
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
export async function mend(text: string, lang: string, opts: ModelOptions & { restore?: boolean } = {}): Promise<MendResult> {
  const m = await model(lang, opts.precision ?? "auto", opts);
  const mode = m.settings(lang).mode;
  const pieces = piecesAtSpaces(nfc(text), m.L - 6);
  const parts: string[] = [];
  for (const p of pieces) parts.push(await m.fix(p, lang, opts.restore ?? true));
  const suggestion = pieces.length ? parts.join(" ") : text;
  return { text: mode === "auto" ? suggestion : text, suggestion, mode };
}

/** Spell-check view: every whitespace word with true where the model thinks it is wrong. */
export async function flag(text: string, lang: string, opts: ModelOptions = {}): Promise<[string, boolean][]> {
  const m = await model(lang, opts.precision ?? "auto", opts);
  const out: [string, boolean][] = [];
  for (const p of piecesAtSpaces(nfc(text), m.L - 6)) {
    const f = await m.flag(p, lang);
    p.split(" ").forEach((w, i) => out.push([w, f[i]]));
  }
  return out;
}
