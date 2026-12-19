/**
 * YellowMIST: tiny on-device text models for every language your users type. Browser and Node.
 *
 * ```js
 * import * as ym from "yellowmist";
 * await ym.punct("e kaaro bawo ni", "yor_Latn");                                            // punctuation + capitals
 * await ym.switch("Yaar aaj office mein meetings thi", { langs: ["hin_Latn", "eng_Latn"] });  // language of every word
 * await ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai");                                     // word boundaries
 * await ym.suggest("Nitakupigia simu bada", "swh_Latn");                                     // next word / phrase
 * (await ym.mend("Mo fe lo si oja", "yor_Latn")).suggestion;                                 // autocorrect + tone marks
 * ```
 *
 * Models download from the Hugging Face Hub on first use and are cached (Cache API in browsers, `~/.cache/yellowmist`
 * in Node). Everything runs locally with ONNX Runtime; no text leaves the device.
 *
 * Languages use FLORES-style labels: a three-letter language code plus the script, such as `"yor_Latn"`,
 * `"hin_Deva"` or `"hin_Latn"`. Every task returns a Promise.
 *
 * Errors: most wrong arguments (an unsupported language, an unknown region or task, a setting out of range) throw a
 * {@link YellowMistError}; each function lists its cases. A failed download throws a plain `Error` whose message
 * starts with `yellowmist: download failed`.
 *
 * `switch` is a reserved word, so with named imports use {@link switchLangs}; `ym.switch` is the same function.
 *
 * @packageDocumentation
 */
import { config, type Config, type Store } from "./hub.js";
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

/**
 * The version string of this module.
 *
 * @category Setup
 */
export const version = "0.3.0";

/**
 * Options for {@link configure}: the download settings of {@link Config}, plus the ONNX Runtime build and the
 * model manifest.
 *
 * @category Setup
 */
export interface Options extends Config {
  /**
   * An ONNX Runtime build to use instead of onnxruntime-web: onnxruntime-node (faster in Node),
   * onnxruntime-react-native, or an onnxruntime-web you have configured yourself.
   *
   * @defaultValue `onnxruntime-web`, imported on first use
   */
  ort?: any;
  /**
   * Replace the built-in model manifest (which repo and revision serves each task and region). For testing a new
   * release; most apps never set it.
   *
   * @defaultValue the manifest built into this `yellowmist` version
   */
  manifest?: any;
}

/**
 * Set options once at start-up. Each call adds to the options set before; fields you leave out keep their value.
 *
 * @param opts - the options to set; see {@link Options} and {@link Config}
 *
 * @example
 * ```js
 * import * as ort from "onnxruntime-node";
 * ym.configure({ ort, host: "https://cdn.example.com/models" });
 * ```
 *
 * @category Setup
 */
export function configure(opts: Options): void {
  const { ort, manifest: m, ...rest } = opts;
  if (ort) { setOrt(ort); setGlideOrt(ort); setMendOrt(ort); }
  if (m) setManifest(m);
  Object.assign(config, rest);
}

/**
 * The tasks this version ships, each with its stability.
 *
 * @returns `{ task: stability }`, e.g. `{ punct: "stable", switch: "stable", ... }`. Tasks added with
 *   {@link register} show `"custom"`.
 *
 * @category Models and memory
 */
export function tasks(): Record<string, string> {
  const t = manifest().tasks ?? {};
  return Object.fromEntries(Object.entries(t).map(([k, v]: [string, any]) => [k, v.stability ?? "stable"]));
}

/**
 * Download and load a model ahead of time (e.g. at app start, or in a Web Worker), so the first call is fast.
 * The model is chosen the way the task picks it: `model` first, then `region`, then `lang`.
 *
 * @param task - `"punct"`, `"switch"`, `"segment"`, `"glide"` (for {@link suggest}) or `"mend"` (for {@link mend},
 *   {@link check} and {@link flag}). Translation models cannot be preloaded this way; they load on the first
 *   {@link translate} call.
 * @param opts - which model to load. For `"glide"`, give `lang` (with `region` to load another region's model).
 * @param opts.lang - load the model that serves this language
 * @param opts.region - load this region's model (e.g. `"WA"`)
 * @param opts.precision - `"auto"` (default), `"int8"` or `"fp32"`; use the same value as your later calls, since
 *   each precision is a separate model in memory
 * @param opts.model - your own model: a Hub repo id or a base URL
 *
 * @throws
 * - {@link YellowMistError} when none of `lang`, `region` and `model` is given, when the task is unknown,
 *   when the language is not supported, when the region has no model for the task, or (for `"glide"`) when
 *   `region` is given without `lang`.
 * - `Error` when a model file cannot be downloaded.
 *
 * @example
 * ```js
 * await ym.preload("glide", { lang: "swh_Latn" });
 * ```
 *
 * @category Models and memory
 */
export async function preload(task: string, opts: { lang?: string; region?: string; precision?: Precision; model?: string }): Promise<void> {
  const r = opts.model ? customRef(task, opts.model) : opts.region ? ref(task, opts.region) : opts.lang ? forLanguage(task, opts.lang) : null;
  if (!r) throw new YellowMistError("preload needs lang or region");
  const precision = opts.precision ?? "auto";
  if (task === "mend") await preloadMend(r, precision);
  else if (task === "glide") await loadGlide(opts.lang ?? "", { model: opts.model, region: opts.region, precision });
  else await withModel(task, r, precision, () => undefined);
}

/**
 * Use your own model for a task's languages, ahead of the built-in models, from now on. Calls for those languages
 * then load your model. The newest registration wins, and it clears any {@link prefer} choice for those languages.
 *
 * @param task - the task the model is for, e.g. `"punct"` or `"switch"`
 * @param source - a Hub repo id (`"you/your-model"`) or a base URL serving the model's files
 * @param opts - optional settings
 * @param opts.languages - the languages it serves. Default: read from the model's files (`punct.json`, else
 *   `onnx.json`, else `vocab.json`), which downloads them now.
 * @param opts.revision - Hub revision (branch, tag or commit) of `source`; default `"main"`
 * @returns the languages the model now serves
 *
 * @throws `Error` when `languages` is not given and the model's files cannot be downloaded.
 *
 * @example
 * ```js
 * await ym.register("switch", "https://cdn.example.com/my-switch");
 * ```
 *
 * @category Models and memory
 */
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

/**
 * Free loaded models. They load again on the next call that needs them. A call still running on a model finishes
 * first. See {@link loaded} and {@link setMemoryLimit}.
 *
 * @param opts - which models to free; with neither field, every model
 * @param opts.task - only this task's models, e.g. `"translate"`
 * @param opts.lang - only the models serving this language, e.g. `"hau_Latn"`
 * @returns how many models were freed
 *
 * @category Models and memory
 */
export async function unload(opts: { task?: string; lang?: string } = {}): Promise<number> {
  return unloadModels(opts);
}

export { loaded, memoryLimit, setMemoryLimit, translate, translatePairs, translateSizes, punct, segment, switchLangs, switchLangs as switch, suggest, suggestSettings, mend, flag, check, apply, ignore, unignore, ignored, languages, prefer, preferences, YellowMistError };
export type { LoadedModel, TranslateOptions, Word, SwitchOptions, Precision, Config, Store, Suggestion, SuggestOptions, MendResult, MendOptions, CheckOptions, Fix, Kind, ModelOptions };
