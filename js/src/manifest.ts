// Which repo (pinned revision) serves each task and region, and which languages it covers. Compiled into the
// package, so a given yellowmist version always loads the same models; a newer version brings newer models.
import builtin from "./manifest_data.js";
import { SCRIPT_REGION, mainScript } from "./text.js";

export class YellowMistError extends Error {
  constructor(message: string) { super(message); this.name = "YellowMistError"; }
}

export interface ModelRef {
  task: string; region: string; repo: string; revision: string; languages: string[]; stability: string;
}

let current: any = builtin;

/** Replace the built-in manifest (e.g. to test a new release). */
export function setManifest(m: any): void { current = m; }
export function manifest(): any { return current; }

function task(t: string): any {
  const x = current.tasks?.[t];
  if (!x && t === "mend") throw new YellowMistError("autocorrect (mend) is coming in a later release; this version ships punct, switch, segment and suggest");
  if (!x) throw new YellowMistError(`unknown task "${t}"; available: ${Object.keys(current.tasks ?? {}).join(", ")}`);
  return x;
}

export function ref(t: string, region: string): ModelRef {
  const x = task(t);
  const m = x.models[region];
  if (!m) throw new YellowMistError(`no ${t} model for region "${region}"; available: ${Object.keys(x.models).join(", ")}`);
  return { task: t, region, repo: m.repo, revision: m.revision, languages: m.languages, stability: x.stability ?? "stable" };
}

/** Every language label a task supports, e.g. languages("punct"). */
export function languages(t: string): string[] { return Object.keys(task(t).home).sort(); }

function suggest(t: string, lang: string): string {
  const code = lang.split("_")[0];
  const near = languages(t).filter(l => l.split("_")[0] === code || l.endsWith("_" + lang.split("_").pop())).slice(0, 6);
  return `${t} does not support "${lang}". Languages use FLORES-style labels such as "yor_Latn" or "hin_Deva"; ` +
    `see languages("${t}").` + (near.length ? ` Did you mean one of: ${near.join(", ")}?` : "");
}

/** The model that serves `lang` for task `t` (the region where that language has the most training text). */
export function forLanguage(t: string, lang: string): ModelRef {
  const region = task(t).home[lang];
  if (!region) throw new YellowMistError(suggest(t, lang));
  return ref(t, region);
}

/** A model whose region covers every language in `langs` (Switch with the user's languages named). */
export function forLanguages(t: string, langs: string[]): ModelRef {
  const x = task(t);
  for (const l of langs) if (!x.home[l]) throw new YellowMistError(suggest(t, l));
  const pref = [...langs.filter(l => !l.startsWith("eng_")).map(l => x.home[l]), ...langs.map(l => x.home[l])];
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

export function pick(t: string, lang: string, model?: string, revision?: string): ModelRef {
  return model ? customRef(t, model, revision) : forLanguage(t, lang);
}

/** Use your own model (e.g. one made with yellowmist.train) for `t`'s languages, ahead of the built-in models. */
export function registerModel(t: string, source: string, languages: string[], revision = "main"): ModelRef {
  current.tasks ??= {};
  const x = (current.tasks[t] ??= { stability: "custom", models: {}, home: {} });
  const region = `CUSTOM${Object.keys(x.models).filter(k => k.startsWith("CUSTOM")).length + 1}`;
  x.models[region] = { repo: source, revision, languages };
  for (const l of languages) x.home[l] = region;
  return ref(t, region);
}
