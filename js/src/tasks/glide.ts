// Next-word and phrase suggestions (YellowMIST Glide), with each language's calibrated settings: Glide suggests while
// its confidence (product of token probabilities) stays above the language's cutoff; when it has nothing confident
// to say, a word-list bigram fallback may. A port of the Python package (and ymkit.next.Suggester).
import { pick, type ModelRef } from "../manifest.js";
import type { ModelOptions } from "../options.js";
import { fetchBytes, fetchJson } from "../hub.js";
import { ByteBPE } from "../bpe.js";
import { gunzipLines } from "../gz.js";
import { createSession, runSerial, type Precision } from "../runtime.js";
import { Decoder, splitWord } from "./glide_decode.js";
import { glideSettings } from "../eager.js";
import { use } from "../pool.js";

/**
 * What {@link suggest} offers to show after the cursor.
 *
 * @category Result types
 */
export interface Suggestion {
  /** the text to show after what was typed (the rest of the current word and maybe more words); `""` when nothing
   * is confident enough to show */
  text: string;
  /** `"glide"` (the model), `"bigram"` (the word-list fallback) or `""` (no suggestion) */
  source: "glide" | "bigram" | "";
  /** confidence, 0-1: for `"glide"` the product of the token probabilities, for `"bigram"` the word's share of the
   * candidates; 0 when there is no suggestion */
  score: number;
}

// A step model (Glide 1.1, Dew): reads one token per call and carries its state. States are kept per token prefix, so
// the decoder's search, which extends the same prefixes one token at a time, costs one step per new token.
class Steps {
  names: string[]; dims: number[][];
  cache = new Map<string, [any[], Float32Array]>();   // search prefixes, least recently used first
  ctx = new Map<string, [number[], any[], Float32Array]>();   // typed-text prefixes (context())
  // stateInputs (config.json "state_inputs"): each state input's name and start shape (attention axes start at 0)
  constructor(private o: any, private session: any, stateInputs: { name: string; shape: number[] }[],
              private keep = 128, private keepContext = 4) {
    this.names = stateInputs.map((x) => x.name);
    this.dims = stateInputs.map((x) => x.shape);
  }

  private start(): any[] {
    return this.dims.map((d) => new this.o.Tensor("float32", new Float32Array(d.reduce((a, b) => a * b, 1)), d));
  }

  // the longest known prefix of ids: [length, state]
  private base(ids: number[]): [number, any[] | null] {
    let best = 0, state: any[] | null = null;
    for (const [k, v] of this.ctx) {
      const p = v[0];
      if (p.length > best && p.length <= ids.length && p.every((x, i) => x === ids[i])) { best = p.length; state = v[1]; }
      void k;
    }
    for (let n = ids.length - 1; n > best; n--) {
      const v = this.cache.get(ids.slice(0, n).join(","));
      if (v) return [n, v[0]];
    }
    return [best, state];
  }

  async logits(ids: number[]): Promise<Float32Array> {
    const key = ids.join(",");
    const hit = this.cache.get(key);
    if (hit) { this.cache.delete(key); this.cache.set(key, hit); return hit[1]; }
    const c = this.ctx.get(key);
    if (c) return c[2];
    let [n, state] = this.base(ids);
    if (!state) state = this.start();
    let lg = new Float32Array(0);
    for (let t = n; t < ids.length; t++) {
      const feeds: Record<string, unknown> = {
        input_ids: new this.o.Tensor("int64", BigInt64Array.from([BigInt(ids[t])]), [1]),
        position: new this.o.Tensor("int64", BigInt64Array.from([BigInt(t)]), [1]),
      };
      this.names.forEach((nm, i) => { feeds[nm] = state![i]; });
      const out = await runSerial(this.session, feeds);
      lg = (out.logits.data as Float32Array).slice();
      state = this.names.map((nm) => out[`new_${nm}`]);
      this.cache.set(ids.slice(0, t + 1).join(","), [state, lg]);
    }
    while (this.cache.size > this.keep) this.cache.delete(this.cache.keys().next().value!);
    return lg;
  }

  // read the typed text (language tag + text before the word being finished) and keep its state
  async context(ids: number[]): Promise<void> {
    const key = ids.join(",");
    if (this.ctx.has(key)) { const v = this.ctx.get(key)!; this.ctx.delete(key); this.ctx.set(key, v); return; }
    await this.logits(ids);
    const v = this.cache.get(key)!;
    this.ctx.set(key, [ids.slice(), v[0], v[1]]);
    while (this.ctx.size > this.keepContext) this.ctx.delete(this.ctx.keys().next().value!);
  }
}

let ortImpl: any = null;
export function setGlideOrt(o: any) { ortImpl = o; }

class Glide {
  cfg: any; cal: any; tok!: ByteBPE; session: any; o: any;
  strs: string[] = []; special = new Set<number>(); ctx = 512; decoder!: Decoder;
  bigrams = new Map<string, { bi: Map<string, Map<string, number>>; byPrefix: Map<string, [string, number][]> } | null>();
  step: Steps | null = null;
  mb = 0;
  constructor(public ref: ModelRef) {}

  static async load(ref: ModelRef, precision: Precision): Promise<Glide> {
    const g = new Glide(ref);
    g.o = ortImpl ?? (await import("onnxruntime-web"));
    g.cfg = await fetchJson(ref, "config.json");
    g.cal = await fetchJson(ref, "calibration.json");
    g.tok = new ByteBPE(await fetchJson(ref, "tokenizer.json"));
    const file = precision === "fp32" ? "model.onnx" : "model.int8.onnx";
    const bytes = await fetchBytes(ref, file);
    g.session = await createSession(g.o, bytes);
    g.mb = bytes.length / 1e6;
    for (let i = 0; i < g.tok.size; i++) g.strs.push(g.tok.decodeOne(i));
    const eot = g.tok.tokenToId(g.cfg.eot_token ?? "<|endoftext|>");
    if (eot !== undefined) g.special.add(eot);
    g.strs.forEach((s, i) => { if (s === "") g.special.add(i); });
    g.ctx = g.cfg.ctx ?? 512;
    if (g.cfg.runtime === "step") g.step = new Steps(g.o, g.session, g.cfg.state_inputs);    // Glide 1.1 (Dew): one token per call
    g.decoder = new Decoder((ids) => g.logits(ids), g.strs.map((t, i) => (g.special.has(i) ? "" : t)), g.special);
    return g;
  }

  async release(): Promise<void> { await this.session?.release?.(); }

  settings(lang: string): any { return { ...(this.cal.default ?? {}), ...(this.cal.per_lang?.[lang] ?? {}) }; }

  async logits(ids: number[]): Promise<Float32Array> {
    const x = ids.slice(-this.ctx);
    if (this.step) return this.step.logits(x);
    const t = new this.o.Tensor("int64", BigInt64Array.from(x.map(BigInt)), [1, x.length]);
    const out = await runSerial(this.session, { ids: t });
    const lg = out.logits as any;
    const V = lg.dims[2], off = (x.length - 1) * V;
    return (lg.data as Float32Array).slice(off, off + V);
  }

  async glide(context: string, lang: string, th: number, minChars: number): Promise<[string, number]> {
    const [stem, need] = splitWord(context);
    const lt = this.tok.tokenToId(String(this.cfg.language_token).replace("{label}", lang))!;
    const prompt = [lt, ...this.tok.encode(stem)];
    if (this.step) await this.step.context(prompt.slice(-this.ctx));
    const cands = await this.decoder.candidates(prompt, need, th);
    let best: [string, number] = ["", 0];
    for (const [text, c] of cands) if (c >= th) best = [text.trimEnd(), c];
    return Array.from(best[0]).length >= minChars ? best : ["", 0];
  }

  async bigramTable(lang: string) {
    if (!this.bigrams.has(lang)) {
      let lines: string[];
      try { lines = await gunzipLines(await fetchBytes(this.ref, `bigram/${lang}.tsv.gz`)); }
      catch { this.bigrams.set(lang, null); return null; }
      const uni: [string, number][] = [];
      const bi = new Map<string, Map<string, number>>();
      for (const l of lines) {
        const p = l.split("\t");
        if (p[0] === "U" && p.length === 3) uni.push([p[1], Number(p[2])]);
        else if (p[0] === "B" && p.length === 4) {
          let m = bi.get(p[1]);
          if (!m) bi.set(p[1], (m = new Map()));
          m.set(p[2], Number(p[3]));
        }
      }
      uni.sort((a, b) => b[1] - a[1]);                       // most_common: stable for ties, like Python
      const byPrefix = new Map<string, [string, number][]>();
      for (const [w, n] of uni.slice(0, 200000)) {
        const cp = Array.from(w);
        for (let k = 1; k <= Math.min(cp.length, 6); k++) {
          const key = cp.slice(0, k).join("");
          let arr = byPrefix.get(key);
          if (!arr) byPrefix.set(key, (arr = []));
          if (arr.length < 50) arr.push([w, n]);
        }
      }
      this.bigrams.set(lang, { bi, byPrefix });
    }
    return this.bigrams.get(lang)!;
  }

  async bigram(context: string, lang: string, th: number, minChars: number): Promise<[string, number]> {
    const t = await this.bigramTable(lang);
    if (!t) return ["", 0];
    const sp = context.lastIndexOf(" ");
    const head = sp >= 0 ? context.slice(0, sp) : "";
    const partial = sp >= 0 ? context.slice(sp + 1) : context;
    const hw = head.split(/\s+/u).filter(Boolean);
    const prev = hw.length ? hw[hw.length - 1] : null;
    let cands: [string, number][];
    let s: string;
    const top = (xs: [string, number][]) => xs.reduce((a, b) => (b[1] > a[1] ? b : a));
    if (partial) {
      cands = prev && t.bi.get(prev) ? [...t.bi.get(prev)!].filter(([w]) => w.startsWith(partial)) : [];
      if (!cands.length) cands = (t.byPrefix.get(Array.from(partial).slice(0, 6).join("")) ?? []).filter(([w]) => w.startsWith(partial));
      if (!cands.length) return ["", 0];
      const [w] = top(cands);
      s = w.slice(partial.length);
    } else {
      if (!prev || !t.bi.get(prev)) return ["", 0];
      cands = [...t.bi.get(prev)!];
      s = top(cands)[0];
    }
    const best = top(cands)[1];
    const conf = best / Math.max(cands.reduce((a, [, n]) => a + n, 0), 1);
    return conf >= th && Array.from(s).length >= minChars ? [s, conf] : ["", 0];
  }
}

/**
 * Options for {@link suggest}: the {@link ModelOptions} plus the suggestion settings. Each setting defaults to the
 * language's calibrated value (see {@link suggestSettings}).
 *
 * @category Option types
 */
export interface SuggestOptions extends ModelOptions {
  /**
   * Glide's confidence cutoff, 0-1 (higher: fewer, safer suggestions).
   *
   * @defaultValue the language's calibrated `glide_cutoff`
   */
  cutoff?: number;
  /**
   * The word-list fallback's cutoff, 0-1; `null` turns the fallback off.
   *
   * @defaultValue the language's calibrated `bigram_cutoff`
   */
  bigramCutoff?: number | null;
  /**
   * `false`: only the model's own suggestions, never the word-list bigram fallback.
   *
   * @defaultValue `true`
   */
  fallback?: boolean;
  /**
   * Shortest suggestion worth showing, in characters (code points).
   *
   * @defaultValue the language's calibrated `min_chars` (4 when it has none)
   */
  minChars?: number;
  /**
   * One knob, 0-1: 0.5 = calibrated, higher = more suggestions (lower cutoffs, shorter suggestions allowed), lower
   * = fewer. The settings above still win over it.
   *
   * @defaultValue `0.5`
   */
  eagerness?: number;
}

function withGlide<R>(lang: string, opts: ModelOptions, fn: (g: Glide) => R | Promise<R>): Promise<R> {
  const r = pick("glide", lang, opts.model, opts.revision, opts.region);
  const precision = opts.precision ?? "auto";
  return use("glide", r, precision, () => Glide.load(r, precision), fn);
}

/** @internal for parity checks */
export function load(lang: string, opts: ModelOptions): Promise<Glide> {
  return withGlide(lang, opts, g => g);
}

/**
 * The calibrated settings {@link suggest} uses for `lang`. Loads the model if needed.
 *
 * @param lang - the language label, e.g. `"swh_Latn"`
 * @param opts - {@link ModelOptions}: which model's settings to read
 * @returns the settings object from the model's calibration file, e.g. `{ glide_cutoff, bigram_cutoff, min_chars,
 *   ... }`. A cutoff of `null` means that source is off for the language.
 *
 * @throws
 * - {@link YellowMistError} when `lang` is not supported, or when the `region` model does not cover it or does
 *   not exist.
 * - `Error` when a model file cannot be downloaded.
 *
 * @category Next-word suggestions
 */
export async function suggestSettings(lang: string, opts: ModelOptions = {}): Promise<Record<string, any>> {
  return withGlide(lang, opts, g => g.settings(lang));
}

/**
 * What to suggest after `text`: the end of the word being typed, or the next word or phrase (YellowMIST Glide).
 * Glide suggests while its confidence stays above the language's cutoff; when it has nothing confident to say, a
 * word-list bigram fallback may.
 *
 * Runs the network several times; for live typing, call it from a Web Worker.
 *
 * @param text - what was typed so far, with the cursor at the end
 * @param lang - its language, e.g. `"swh_Latn"` (see `languages("glide")`)
 * @param opts - {@link SuggestOptions}; each calibrated setting can be overridden
 * @returns a {@link Suggestion}; its `text` is `""` when nothing is confident enough to show
 *
 * @throws
 * - {@link YellowMistError} when `lang` is not supported, when the `region` model does not cover it or does
 *   not exist, or when `eagerness` is outside 0-1.
 * - `Error` when a model file cannot be downloaded.
 *
 * @example
 * ```js
 * const s = await ym.suggest("Nitakupigia simu bada", "swh_Latn");
 * if (s.text) showGhostText(s.text);
 * ```
 *
 * @category Next-word suggestions
 */
export async function suggest(text: string, lang: string, opts: SuggestOptions = {}): Promise<Suggestion> {
  return withGlide(lang, opts, async (g) => {
    let s = g.settings(lang);
    if (opts.eagerness !== undefined && opts.eagerness !== null) s = glideSettings(s, opts.eagerness);
    if (opts.cutoff !== undefined) s.glide_cutoff = opts.cutoff;
    if (opts.bigramCutoff !== undefined) s.bigram_cutoff = opts.bigramCutoff;
    if (opts.minChars !== undefined) s.min_chars = opts.minChars;
    const mc = Number(s.min_chars ?? 4);
    if (s.glide_cutoff !== null && s.glide_cutoff !== undefined) {
      const [t, sc] = await g.glide(text, lang, Number(s.glide_cutoff), mc);
      if (t) return { text: t, source: "glide", score: sc };
    }
    if (opts.fallback !== false && s.bigram_cutoff !== null && s.bigram_cutoff !== undefined) {
      const [t, sc] = await g.bigram(text, lang, Number(s.bigram_cutoff), mc);
      if (t) return { text: t, source: "bigram", score: sc };
    }
    return { text: "", source: "", score: 0 };
  });
}
