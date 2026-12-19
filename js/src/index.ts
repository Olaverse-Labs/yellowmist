/**
 * YellowMIST: tiny on-device text models for every language your users type. Browser and Node.
 *
 *   import * as ym from "yellowmist";
 *   await ym.punct("e kaaro bawo ni", "yor_Latn");                              // punctuation + capitals
 *   await ym.switch("Yaar aaj office mein meetings thi", { langs: ["hin_Latn", "eng_Latn"] });  // language of every word
 *   await ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai");                     // word boundaries
 *   await ym.suggest("Nitakupigia simu bada", "swh_Latn");                       // next word / phrase
 *   (await ym.mend("Mo fe lo si oja", "yor_Latn")).suggestion;                   // autocorrect + tone marks
 *
 * Models download from the Hugging Face Hub on first use and are cached (Cache API in browsers, ~/.cache/yellowmist
 * in Node). Everything runs locally with ONNX Runtime; no text leaves the device.
 */
import { config, type Config } from "./hub.js";
import { YellowMistError, customRef, forLanguage, languages, manifest, prefer, preferences, ref, registerModel, setManifest } from "./manifest.js";
import { fetchJson } from "./hub.js";
import type { ModelOptions } from "./options.js";
import { setOrt, withModel, type Precision } from "./runtime.js";
import { loaded, memoryLimit, setMemoryLimit, unloadModels, type LoadedModel } from "./pool.js";
import { punct } from "./tasks/punct.js";
import { segment } from "./tasks/segment.js";
import { switchLangs, type SwitchOptions, type Word } from "./tasks/switch.js";
import { load as loadGlide, setGlideOrt, suggest, suggestSettings, type Suggestion, type SuggestOptions } from "./tasks/glide.js";
import { apply, check, flag, ignore, ignored, mend, preloadMend, setMendOrt, unignore, type CheckOptions, type Fix, type MendOptions } from "./tasks/mend.js";
import type { Kind, MendResult } from "./mend/system.js";
import { translate, translatePairs, translateSizes, type TranslateOptions } from "./tasks/translate.js";

export const version = "0.2.0";

export interface Options extends Config {
  /** an ONNX Runtime build to use instead of onnxruntime-web (onnxruntime-node, onnxruntime-react-native) */
  ort?: any;
  /** replace the built-in model manifest */
  manifest?: any;
}

/** Set options once at start-up: configure({ ort, hfToken, host, store, fetch, manifest }). */
export function configure(opts: Options): void {
  const { ort, manifest: m, ...rest } = opts;
  if (ort) { setOrt(ort); setGlideOrt(ort); setMendOrt(ort); }
  if (m) setManifest(m);
  Object.assign(config, rest);
}

/** {task: stability} for every task this version ships. */
export function tasks(): Record<string, string> {
  const t = manifest().tasks ?? {};
  return Object.fromEntries(Object.entries(t).map(([k, v]: [string, any]) => [k, v.stability ?? "stable"]));
}

/** Download and load a model ahead of time (e.g. at app start, or in a Web Worker), so the first call is fast. */
export async function preload(task: string, opts: { lang?: string; region?: string; precision?: Precision; model?: string }): Promise<void> {
  const r = opts.model ? customRef(task, opts.model) : opts.region ? ref(task, opts.region) : opts.lang ? forLanguage(task, opts.lang) : null;
  if (!r) throw new YellowMistError("preload needs lang or region");
  const precision = opts.precision ?? "auto";
  if (task === "mend") await preloadMend(r, precision);
  else if (task === "glide") await loadGlide(opts.lang ?? "", { model: opts.model, region: opts.region, precision });
  else await withModel(task, r, precision, () => undefined);
}

/** Use your own model (a Hub repo id or a base URL) for a task's languages, ahead of the built-in models. The
 * languages are read from the model's files unless given. */
export async function register(task: string, source: string, opts: { languages?: string[]; revision?: string } = {}): Promise<string[]> {
  let langs = opts.languages;
  if (!langs) {
    const r = customRef(task, source, opts.revision);
    try { langs = Object.keys((await fetchJson(r, "punct.json")).glyphs ?? {}); } catch { langs = undefined; }
    if (!langs?.length) {
      let classes: string[] | undefined;
      try { classes = (await fetchJson(r, "onnx.json")).classes; } catch { classes = undefined; }
      langs = classes?.length ? classes.filter(l => l !== "other") : (await fetchJson(r, "vocab.json")).labels;
    }
  }
  registerModel(task, source, langs!, opts.revision);
  return langs!;
}

/** Free loaded models (they load again on the next call): every one, or one task's ({ task: "translate" }), or
 * the ones serving a language ({ lang: "hau_Latn" }), or both. Returns how many were freed. A call still running on
 * a model finishes first. See loaded() and setMemoryLimit(). */
export async function unload(opts: { task?: string; lang?: string } = {}): Promise<number> {
  return unloadModels(opts);
}

export { loaded, memoryLimit, setMemoryLimit, translate, translatePairs, translateSizes, punct, segment, switchLangs, switchLangs as switch, suggest, suggestSettings, mend, flag, check, apply, ignore, unignore, ignored, languages, prefer, preferences, YellowMistError };
export type { LoadedModel, TranslateOptions, Word, SwitchOptions, Precision, Config, Suggestion, SuggestOptions, MendResult, MendOptions, CheckOptions, Fix, Kind, ModelOptions };
