// Which repo (pinned revision) serves each task and region, and which languages it covers. Compiled into the
// package, so a given yellowmist version always loads the same models; a newer version brings newer models.
import builtin from "./manifest_data.js";
import { SCRIPT_REGION, mainScript } from "./text.js";

/**
 * The error YellowMIST throws for a wrong argument: an unsupported language, an unknown task or region, a region
 * whose model does not cover the language, a setting out of range, or a translation pair with no model. The
 * message says what was wrong and, where it can, what to use instead (e.g. close language labels).
 *
 * Failed downloads are plain `Error`s, not this class.
 *
 * @example
 * ```js
 * try { await ym.punct(text, lang); }
 * catch (e) { if (e instanceof ym.YellowMistError) showUnsupported(e.message); else throw e; }
 * ```
 *
 * @category Errors
 */
export class YellowMistError extends Error {
  /** @param message - what was wrong */
  constructor(message: string) { super(message); this.name = "YellowMistError"; }
}

export interface ModelRef {
  task: string; region: string; repo: string; revision: string; languages: string[]; stability: string;
  subfolder?: string;   // the model's folder inside the repo (none = the repo root)
}

let current: any = builtin;

/** Replace the built-in manifest (e.g. to test a new release). */
export function setManifest(m: any): void { current = m; }
export function manifest(): any { return current; }

function task(t: string): any {
  const x = current.tasks?.[t];
  if (!x) throw new YellowMistError(`unknown task "${t}"; available: ${Object.keys(current.tasks ?? {}).join(", ")}`);
  return x;
}

export function ref(t: string, region: string): ModelRef {
  const x = task(t);
  const m = x.models[region];
  if (!m) throw new YellowMistError(`no ${t} model for region "${region}"; available: ${Object.keys(x.models).join(", ")}`);
  return { task: t, region, repo: m.repo, revision: m.revision, languages: m.languages, stability: x.stability ?? "stable", subfolder: m.subfolder };
}

/**
 * Every language label a task supports, sorted.
 *
 * @param t - the task: `"punct"`, `"switch"`, `"segment"`, `"glide"` (next-word suggestions) or `"mend"`
 *   (autocorrect). Translation pairs are listed by {@link translatePairs} instead.
 * @returns FLORES-style labels, e.g. `["afr_Latn", "amh_Ethi", ...]`
 * @throws {@link YellowMistError} when the task is unknown.
 *
 * @example
 * ```js
 * ym.languages("punct").includes("yor_Latn");   // true
 * ```
 *
 * @category Models and memory
 */
export function languages(t: string): string[] { return Object.keys(task(t).home).sort(); }

function suggest(t: string, lang: string): string {
  const code = lang.split("_")[0];
  const near = languages(t).filter(l => l.split("_")[0] === code || l.endsWith("_" + lang.split("_").pop())).slice(0, 6);
  return `${t} does not support "${lang}". Languages use FLORES-style labels such as "yor_Latn" or "hin_Deva"; ` +
    `see languages("${t}").` + (near.length ? ` Did you mean one of: ${near.join(", ")}?` : "");
}

const preferred = new Map<string, string>();       // "task\u0000lang" -> region chosen with prefer()
const key = (t: string, lang: string) => `${t}\u0000${lang}`;

/**
 * Serve `lang` from `region` from now on, instead of its default region. A language served from another region
 * uses that model's settings for it, or the model's defaults where it has none. A `region` option on a single
 * call still wins.
 *
 * @param lang - the language label, e.g. `"eng_Latn"`
 * @param region - the region code, e.g. `"WA"`; `null` goes back to the default region
 * @param opts - optional settings
 * @param opts.task - only this task. Default: every task whose `region` model covers `lang`.
 * @returns the tasks the choice applies to (with `region` `null`: the tasks it was cleared for)
 *
 * @throws {@link YellowMistError} when no model for `region` covers `lang`; with `opts.task`, also when the task
 *   or the region is unknown.
 *
 * @example
 * ```js
 * ym.prefer("eng_Latn", "WA");          // English from the WA models, for every task that has one
 * ym.prefer("eng_Latn", null);          // back to the default
 * ```
 *
 * @category Models and memory
 */
export function prefer(lang: string, region: string | null, opts: { task?: string } = {}): string[] {
  const names = opts.task ? [opts.task] : Object.keys(current.tasks ?? {});
  if (region === null) { for (const t of names) preferred.delete(key(t, lang)); return names; }
  const done: string[] = [];
  for (const t of names) {
    const m = task(t).models[region];
    if (m && m.languages.includes(lang)) { preferred.set(key(t, lang), region); done.push(t); }
    else if (opts.task) {
      ref(t, region);                                   // unknown region: says which ones exist
      throw new YellowMistError(`the ${t} model for region "${region}" does not cover "${lang}"`);
    }
  }
  if (!done.length) throw new YellowMistError(`no model for region "${region}" covers "${lang}"`);
  return done;
}

/**
 * The choices made with {@link prefer}.
 *
 * @returns `{ task: { lang: region } }`, e.g. `{ punct: { eng_Latn: "WA" } }`
 *
 * @category Models and memory
 */
export function preferences(): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [k, r] of preferred) { const [t, l] = k.split("\u0000"); (out[t] ??= {})[l] = r; }
  return out;
}

function home(t: string, lang: string): string | undefined { return preferred.get(key(t, lang)) ?? task(t).home[lang]; }

/** The `region` model for task `t`, checked to cover `lang`. */
export function forRegion(t: string, lang: string, region: string): ModelRef {
  const r = ref(t, region);
  if (!r.languages.includes(lang)) {
    throw new YellowMistError(`the ${t} model for region "${region}" does not cover "${lang}"; its default region is "${task(t).home[lang]}"`);
  }
  return r;
}

/** The model that serves `lang` for task `t`: the region chosen with prefer(), else the region where that language does best. */
export function forLanguage(t: string, lang: string): ModelRef {
  const region = home(t, lang);
  if (!region) throw new YellowMistError(suggest(t, lang));
  return ref(t, region);
}

/** A model whose region covers every language in `langs` (Switch with the user's languages named). */
export function forLanguages(t: string, langs: string[]): ModelRef {
  const x = task(t);
  for (const l of langs) if (!x.home[l]) throw new YellowMistError(suggest(t, l));
  const pref = [...langs.filter(l => !l.startsWith("eng_")).map(l => home(t, l)!), ...langs.map(l => home(t, l)!)];
  for (const region of new Set(pref)) {
    const have = new Set(x.models[region].languages);
    if (langs.every(l => have.has(l))) return ref(t, region);
  }
  throw new YellowMistError(`no single ${t} model covers all of ${langs.join(", ")}; they belong to different regions`);
}

/** Pick the region from the script of the text (every script except Latin, which spans five regions). */
export function forText(t: string, text: string): ModelRef {
  const s = mainScript(text);
  const region = s ? SCRIPT_REGION[s] : undefined;
  if (!region || !task(t).models[region]) {
    throw new YellowMistError(`cannot pick a ${t} model from ${s ? s.toLowerCase() : "this"} text alone: pass ` +
      `langs (e.g. ["hin_Latn", "eng_Latn"]) or region (${Object.keys(task(t).models).join(", ")})`);
  }
  return ref(t, region);
}

/** A model chosen for one call: a Hub repo id ("you/your-model") or a base URL serving the model's files. */
export function customRef(t: string, model: string, revision = "main"): ModelRef {
  return { task: t, region: "CUSTOM", repo: model, revision, languages: [], stability: "custom" };
}

export function pick(t: string, lang: string, model?: string, revision?: string, region?: string): ModelRef {
  if (model) return customRef(t, model, revision);
  return region ? forRegion(t, lang, region) : forLanguage(t, lang);
}

/** Use your own model (e.g. one made with yellowmist.train) for `t`'s languages, ahead of the built-in models. */
export function registerModel(t: string, source: string, languages: string[], revision = "main"): ModelRef {
  current.tasks ??= {};
  const x = (current.tasks[t] ??= { stability: "custom", models: {}, home: {} });
  const region = `CUSTOM${Object.keys(x.models).filter(k => k.startsWith("CUSTOM")).length + 1}`;
  x.models[region] = { repo: source, revision, languages };
  for (const l of languages) { x.home[l] = region; preferred.delete(key(t, l)); }   // the newest choice wins
  return ref(t, region);
}
