// Next-word and phrase suggestions (YellowMIST Glide), with each language's calibrated settings: Glide suggests while
// its confidence (product of token probabilities) stays above the language's cutoff; when it has nothing confident
// to say, a word-list bigram fallback may. A port of the Python package (and ymkit.next.Suggester).
import { pick, type ModelRef } from "../manifest.js";
import type { ModelOptions } from "../options.js";
import { fetchBytes, fetchJson } from "../hub.js";
import { ByteBPE } from "../bpe.js";
import { gunzipLines } from "../gz.js";
import { runSerial, type Precision } from "../runtime.js";
import { Decoder, splitWord } from "./glide_decode.js";
import { glideSettings } from "../eager.js";

export interface Suggestion { text: string; source: "glide" | "bigram" | ""; score: number }

let ortImpl: any = null;
export function setGlideOrt(o: any) { ortImpl = o; }

class Glide {
  cfg: any; cal: any; tok!: ByteBPE; session: any; o: any;
  strs: string[] = []; special = new Set<number>(); ctx = 512; decoder!: Decoder;
  bigrams = new Map<string, { bi: Map<string, Map<string, number>>; byPrefix: Map<string, [string, number][]> } | null>();
  constructor(public ref: ModelRef) {}

  static async load(ref: ModelRef, precision: Precision): Promise<Glide> {
    const g = new Glide(ref);
    g.o = ortImpl ?? (await import("onnxruntime-web"));
    g.cfg = await fetchJson(ref, "config.json");
    g.cal = await fetchJson(ref, "calibration.json");
    g.tok = new ByteBPE(await fetchJson(ref, "tokenizer.json"));
    const file = precision === "fp32" ? "model.onnx" : "model.int8.onnx";
    g.session = await g.o.InferenceSession.create(await fetchBytes(ref, file), { executionProviders: ["wasm"], graphOptimizationLevel: "basic" });   // no fusions: same numbers as Python
    for (let i = 0; i < g.tok.size; i++) g.strs.push(g.tok.decodeOne(i));
    const eot = g.tok.tokenToId(g.cfg.eot_token ?? "<|endoftext|>");
    if (eot !== undefined) g.special.add(eot);
    g.strs.forEach((s, i) => { if (s === "") g.special.add(i); });
    g.ctx = g.cfg.ctx ?? 512;
    g.decoder = new Decoder((ids) => g.logits(ids), g.strs.map((t, i) => (g.special.has(i) ? "" : t)), g.special);
    return g;
  }

  settings(lang: string): any { return { ...(this.cal.default ?? {}), ...(this.cal.per_lang?.[lang] ?? {}) }; }

  async logits(ids: number[]): Promise<Float32Array> {
    const x = ids.slice(-this.ctx);
    const t = new this.o.Tensor("int64", BigInt64Array.from(x.map(BigInt)), [1, x.length]);
    const out = await runSerial(this.session, { ids: t });
    const lg = out.logits as any;
    const V = lg.dims[2], off = (x.length - 1) * V;
    return (lg.data as Float32Array).slice(off, off + V);
  }

  async glide(context: string, lang: string, th: number, minChars: number): Promise<[string, number]> {
    const [stem, need] = splitWord(context);
    const lt = this.tok.tokenToId(String(this.cfg.language_token).replace("{label}", lang))!;
    const cands = await this.decoder.candidates([lt, ...this.tok.encode(stem)], need, th);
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

const cache = new Map<string, Promise<Glide>>();

export interface SuggestOptions extends ModelOptions {
  /** Glide's confidence cutoff, 0-1 (higher: fewer, safer suggestions); default: the language's calibrated value */
  cutoff?: number;
  /** the word-list fallback's cutoff, 0-1; null turns the fallback off; default: calibrated */
  bigramCutoff?: number | null;
  /** shortest suggestion worth showing, in characters; default: calibrated */
  minChars?: number;
  /** one knob, 0-1: 0.5 = calibrated, higher = more suggestions, lower = fewer (the settings above still win) */
  eagerness?: number;
}

/** @internal for parity checks */
export async function load(lang: string, opts: ModelOptions): Promise<Glide> {
  const r = pick("glide", lang, opts.model, opts.revision, opts.region);
  const key = `${r.repo}@${r.revision}:${opts.precision ?? "auto"}`;
  let p = cache.get(key);
  if (!p) { p = Glide.load(r, opts.precision ?? "auto"); cache.set(key, p); p.catch(() => cache.delete(key)); }
  return p;
}

/** The calibrated settings `suggest` uses for `lang` (glide_cutoff, bigram_cutoff, min_chars, ...). */
export async function suggestSettings(lang: string, opts: ModelOptions = {}): Promise<Record<string, any>> {
  return (await load(lang, opts)).settings(lang);
}

/** What to suggest after `text` (typed so far, cursor at the end) in language `lang`. text is "" when nothing is
 * confident enough to show. Each setting can be overridden in `opts`. Runs the network several times; for live
 * typing, call it from a Web Worker. */
export async function suggest(text: string, lang: string, opts: SuggestOptions = {}): Promise<Suggestion> {
  const g = await load(lang, opts);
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
  if (s.bigram_cutoff !== null && s.bigram_cutoff !== undefined) {
    const [t, sc] = await g.bigram(text, lang, Number(s.bigram_cutoff), mc);
    if (t) return { text: t, source: "bigram", score: sc };
  }
  return { text: "", source: "", score: 0 };
}
