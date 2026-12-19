// Model files from the Hugging Face Hub, fetched once and cached: the Cache API in browsers and service workers,
// a folder on disk in Node (~/.cache/yellowmist, or YELLOWMIST_CACHE), memory elsewhere (e.g. React Native,
// unless a custom store is configured).
import type { ModelRef } from "./manifest.js";

/**
 * A file cache for model files, set with `configure({ store })`. Keys are the files' full URLs.
 *
 * The default store is the Cache API (cache `"yellowmist-v1"`) in browsers and service workers, a folder on disk
 * in Node (`~/.cache/yellowmist`, or the `YELLOWMIST_CACHE` environment variable), and memory elsewhere (e.g.
 * React Native).
 *
 * @example
 * ```js
 * const files = new Map();
 * ym.configure({ store: { get: async (k) => files.get(k) ?? null, put: async (k, d) => { files.set(k, d); } } });
 * ```
 *
 * @category Setup
 */
export interface Store {
  /**
   * Read a cached file.
   *
   * @param key - the file's URL
   * @returns its bytes, or `null` when it is not cached (it is then downloaded and passed to `put`)
   */
  get(key: string): Promise<Uint8Array | null>;
  /**
   * Keep a downloaded file.
   *
   * @param key - the file's URL
   * @param data - its bytes
   */
  put(key: string, data: Uint8Array): Promise<void>;
}

/**
 * Where model files come from and where they are kept. Set with {@link configure}.
 *
 * @category Setup
 */
export interface Config {
  /**
   * Hugging Face token, only needed for private models (development). Never ship one in a public app.
   *
   * @defaultValue none; in Node, the `HF_TOKEN` environment variable
   */
  hfToken?: string;
  /**
   * Where files come from. A mirror or your own CDN can serve the same paths
   * (`{host}/{repo}/resolve/{revision}/{file}`).
   *
   * @defaultValue `"https://huggingface.co"`
   */
  host?: string;
  /**
   * Custom file store (e.g. IndexedDB, a React Native file system). See {@link Store}.
   *
   * @defaultValue the Cache API in browsers, `~/.cache/yellowmist` (or `YELLOWMIST_CACHE`) in Node, memory elsewhere
   */
  store?: Store;
  /**
   * A custom fetch (e.g. with a proxy).
   *
   * @defaultValue the global `fetch`
   */
  fetch?: typeof fetch;
}

export const config: Config = {};

// Node built-ins are imported through a variable so browser bundlers (esbuild, webpack, Vite) never try to resolve them.
const nodeImport = (m: string): Promise<any> => import(/* webpackIgnore: true */ /* @vite-ignore */ m);

const isNode = typeof process !== "undefined" && !!(process as any).versions?.node && typeof window === "undefined";

class MemoryStore implements Store {
  private m = new Map<string, Uint8Array>();
  async get(k: string) { return this.m.get(k) ?? null; }
  async put(k: string, d: Uint8Array) { this.m.set(k, d); }
}

class CacheApiStore implements Store {
  private name = "yellowmist-v1";
  async get(k: string) {
    const r = await (await caches.open(this.name)).match(k);
    return r ? new Uint8Array(await r.arrayBuffer()) : null;
  }
  async put(k: string, d: Uint8Array) {
    await (await caches.open(this.name)).put(k, new Response(d as any));
  }
}

class NodeFsStore implements Store {
  private dir: Promise<string>;
  constructor() {
    this.dir = (async () => {
      const os = await nodeImport("node:os");
      const path = await nodeImport("node:path");
      return process.env.YELLOWMIST_CACHE || path.join(os.homedir(), ".cache", "yellowmist");
    })();
  }
  private async file(k: string) {
    const path = await nodeImport("node:path");
    return path.join(await this.dir, k.replace(/^https?:\/\//, "").replace(/[^A-Za-z0-9._/-]/g, "_"));
  }
  async get(k: string) {
    const fs = await nodeImport("node:fs/promises");
    try { return new Uint8Array(await fs.readFile(await this.file(k))); } catch { return null; }
  }
  async put(k: string, d: Uint8Array) {
    const fs = await nodeImport("node:fs/promises");
    const path = await nodeImport("node:path");
    const f = await this.file(k);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f + ".part", d);
    await fs.rename(f + ".part", f);
  }
}

let defaultStore: Store | null = null;
function store(): Store {
  if (config.store) return config.store;
  if (!defaultStore) {
    defaultStore = isNode ? new NodeFsStore() : (typeof caches !== "undefined" ? new CacheApiStore() : new MemoryStore());
  }
  return defaultStore;
}

const inflight = new Map<string, Promise<Uint8Array>>();
const counted = new Set<string>();

/** Models kept in a folder of a shared repo (one folder per region) are invisible to the Hub's download count,
 * which only counts requests for the repo's root config.json: ask for it once per repo per session (from main,
 * never cached, never fails). Skipped for your own server. */
function countDownload(repo: string, host: string) {
  if (counted.has(repo) || /^https?:\/\//.test(repo)) return;
  counted.add(repo);
  const f = config.fetch ?? fetch;
  try { Promise.resolve(f(`${host}/${repo}/resolve/main/config.json`)).catch(() => {}); } catch { /* ignore */ }
}

/** One file of a model repo as bytes (cached after the first download). */
export function fetchBytes(ref: ModelRef, file: string): Promise<Uint8Array> {
  const host = (config.host ?? "https://huggingface.co").replace(/\/$/, "");
  if (ref.subfolder) {
    countDownload(ref.repo, host);
    file = `${ref.subfolder.replace(/\/$/, "")}/${file}`;
  }
  const url = /^https?:\/\//.test(ref.repo) ? `${ref.repo.replace(/\/$/, "")}/${file}`       // your own server
    : `${host}/${ref.repo}/resolve/${ref.revision}/${file}`;
  let p = inflight.get(url);
  if (!p) {
    p = (async () => {
      const s = store();
      const hit = await s.get(url);
      if (hit) return hit;
      const f = config.fetch ?? fetch;
      const headers: Record<string, string> = {};
      const tok = config.hfToken ?? (isNode ? process.env.HF_TOKEN : undefined);
      if (tok) headers.Authorization = `Bearer ${tok}`;
      const r = await f(url, { headers });
      if (!r.ok) throw new Error(`yellowmist: download failed (${r.status}) for ${ref.repo}/${file}` +
        (r.status === 401 || r.status === 404 ? " (private model? set configure({ hfToken }) or HF_TOKEN)" : ""));
      const data = new Uint8Array(await r.arrayBuffer());
      await s.put(url, data);
      return data;
    })();
    inflight.set(url, p);
    p.catch(() => inflight.delete(url));
  }
  return p;
}

export async function fetchJson(ref: ModelRef, file: string): Promise<any> {
  return JSON.parse(new TextDecoder().decode(await fetchBytes(ref, file)));
}
