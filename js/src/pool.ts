// Every loaded model, for every task, in one place with a memory limit.
//
// Each model counts as the size of its ONNX files (a guide to the memory it takes, not an exact figure). When loading
// a model takes the total over the limit, the models used longest ago are freed first; the one just loaded is always
// kept, and a model a call is still running on is freed only when that call ends. Limit: YELLOWMIST_MAX_MEMORY_MB
// (Node; default 512; 0 = no limit) or setMemoryLimit().
import { forLanguage, type ModelRef } from "./manifest.js";

export const DEFAULT_MB = 512;

/** A model in memory (see loaded()). */
export interface LoadedModel {
  task: string;
  model: string;
  precision: string;
  /** size of its ONNX files, MB */
  mb: number;
  /** seconds since it was last used */
  lastUsed: number;
}

interface Entry {
  task: string; ref: ModelRef; model: string; precision: string; langs: Set<string>;
  p: Promise<any>; mb: number; used: number; busy: number; gone: boolean;
}

const pool = new Map<string, Entry>();   // least recently used first
let limit: number | undefined;           // set in code; the environment otherwise

export function memoryLimit(): number | null {
  let mb = limit;
  if (mb === undefined) {
    const v = (globalThis as any).process?.env?.YELLOWMIST_MAX_MEMORY_MB;
    mb = v !== undefined && v !== "" && !Number.isNaN(Number(v)) ? Number(v) : DEFAULT_MB;
  }
  return mb > 0 ? mb : null;
}

/** Most memory (MB) the loaded models may take together; null or 0: no limit. Applies at once. */
export function setMemoryLimit(mb: number | null): void {
  limit = mb ?? 0;
  fit(null);
}

const label = (r: ModelRef) => `${r.repo}/${r.subfolder ?? ""}`.replace(/\/$/, "");
const refKey = (r: ModelRef) => `${r.repo}@${r.revision}/${r.subfolder ?? ""}`;

function free(e: Entry): void {
  e.p.then(m => m?.release?.()).catch(() => { /* never loaded, or already gone */ });
}

function evict(k: string, e: Entry): void {
  pool.delete(k);
  e.gone = true;
  if (e.busy === 0) free(e);
}

function fit(keep: string | null): void {
  const lim = memoryLimit();
  if (lim === null) return;
  let total = 0;
  for (const e of pool.values()) total += e.mb;
  for (const [k, e] of [...pool]) {
    if (total <= lim) break;
    if (k === keep || e.busy > 0) continue;     // a model a call is running on stays
    total -= e.mb;
    evict(k, e);
  }
}

/** Run fn on the loaded model for (task, ref, precision), loading it if needed (load() must give an object with
 * `mb` and `release()`). The model stays loaded while fn runs. */
export async function use<T, R>(task: string, ref: ModelRef, precision: string, load: () => Promise<T>,
                                fn: (m: T) => R | Promise<R>, langs: Iterable<string> = []): Promise<R> {
  const k = `${task}|${refKey(ref)}:${precision}`;
  let e = pool.get(k);
  if (e) {
    pool.delete(k);
    pool.set(k, e);
  } else {
    const p = load();
    const ne: Entry = { task, ref, model: label(ref), precision, langs: new Set(langs), p, mb: 0, used: Date.now(), busy: 0, gone: false };
    e = ne;
    pool.set(k, ne);
    p.then(m => { ne.mb = Number((m as any)?.mb ?? 0); if (pool.get(k) === ne) fit(k); },
           () => { if (pool.get(k) === ne) pool.delete(k); });
  }
  const en = e;
  en.used = Date.now();
  en.busy++;
  try {
    return await fn(await en.p);
  } finally {
    en.busy--;
    if (en.gone && en.busy === 0) free(en);
  }
}

function matches(e: Entry, task?: string, lang?: string): boolean {
  if (task !== undefined && e.task !== task) return false;
  if (lang === undefined) return true;
  if (e.langs.has(lang)) return true;
  try { return refKey(forLanguage(e.task, lang)) === refKey(e.ref); } catch { return false; }
}

/** Free loaded models: all of them, or one task's, or the ones serving a language. Returns how many. A call still
 * running on a model finishes first. */
export function unloadModels(opts: { task?: string; lang?: string } = {}): number {
  let n = 0;
  for (const [k, e] of [...pool]) if (matches(e, opts.task, opts.lang)) { evict(k, e); n++; }
  return n;
}

/** The models in memory, most recently used first. */
export function loaded(): LoadedModel[] {
  const now = Date.now();
  return [...pool.values()].reverse()
    .map(e => ({ task: e.task, model: e.model, precision: e.precision, mb: Math.round(e.mb * 10) / 10, lastUsed: Math.round((now - e.used) / 100) / 10 }));
}
