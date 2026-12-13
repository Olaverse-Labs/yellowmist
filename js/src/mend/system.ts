// YellowMIST Mend on ONNX: autocorrect plus tone-mark / accent restoration. A port of the Python package's
// yellowmist/mend/system.py (itself a port of ymkit.mend.MendSystem), step for step.
import type { ModelRef } from "../manifest.js";
import { fetchBytes, fetchJson } from "../hub.js";
import { gunzipLines } from "../gz.js";
import * as M from "./marks.js";
import { Lexicon, foldWord } from "./lexicon.js";
import { createSession, runSerial } from "../runtime.js";
import { mendSettings } from "../eager.js";

const PUNCT = new Set(Array.from(".,;:!?\"'()[]«»“”‘’…"));
const ALPHA = /^\p{L}+$/u;
export const KINDS = ["spelling", "context", "accents"] as const;
export type Kind = typeof KINDS[number];
const ignoredTok = (tok: string, ignore: Set<string>) => ignore.size > 0 && ignore.has(splitCore(tok)[1].toLowerCase().normalize("NFC"));

export function splitCore(tok: string): [string, string, string] {
  const c = Array.from(tok);
  let i = 0, j = c.length;
  while (i < j && PUNCT.has(c[i])) i++;
  while (j > i && PUNCT.has(c[j - 1])) j--;
  return [c.slice(0, i).join(""), c.slice(i, j).join(""), c.slice(j).join("")];
}

const isUpper = (s: string) => s === s.toUpperCase() && s !== s.toLowerCase();

export function matchCase(src: string, w: string): string {
  if (isUpper(src) && Array.from(src).length > 1) return w.toUpperCase();
  const first = Array.from(src)[0] ?? "";
  if (first && isUpper(first)) { const cw = Array.from(w); return cw[0].toUpperCase() + cw.slice(1).join(""); }
  return w;
}

export interface MendResult {
  /** what to show: the corrected text when the language's mode is "auto", else the input */
  text: string;
  /** the model's corrected text, whatever the mode */
  suggestion: string;
  /** "auto" (apply), "suggest" (offer, do not apply) or "off" */
  mode: string;
}

export class MendModel {
  meta: any; cal: any = {}; labels: string[] = []; legal: Record<string, Record<string, number[]>> = {};
  langs: string[] = []; K = 8; charId = new Map<string, number>(); L = 256; CLEN = 20; MAXC = 8;
  fw: number[] = []; fb = 0; enc: any; cand: any; o: any;
  private lex = new Map<string, Promise<Lexicon | null>>();
  constructor(public ref: ModelRef) {}

  static async load(ref: ModelRef, precision: string, ort: any): Promise<MendModel> {
    const m = new MendModel(ref);
    m.o = ort;
    m.meta = await fetchJson(ref, "mend_onnx.json");
    const spec = await fetchJson(ref, "vocab.json");
    try { m.cal = await fetchJson(ref, "calibration.json"); } catch { m.cal = {}; }
    m.labels = spec.labels; m.legal = spec.legal; m.langs = spec.langs; m.K = spec.K;
    (spec.chars as string[]).forEach((c, i) => m.charId.set(c, i));
    const encFile = precision === "fp32" ? m.meta.files.encoder_fp32 : precision === "int8" ? m.meta.files.encoder_int8
      : m.meta.recommended_encoder;
    m.enc = await createSession(ort, await fetchBytes(ref, encFile));
    m.cand = await createSession(ort, await fetchBytes(ref, m.meta.files.cand));
    m.L = m.meta.length; m.CLEN = m.meta.clen; m.MAXC = m.meta.maxc;
    m.fw = m.meta.feat.weight; m.fb = m.meta.feat.bias;
    return m;
  }

  settings(label: string, over: Record<string, any> = {}) {
    const own = this.cal.per_lang?.[label] ?? {};
    const g = (k: string, d: any) => (k in own ? own[k] : k in this.cal ? this.cal[k] : d);
    const s: Record<string, any> = { mode: own.mode ?? "auto", tau: g("tau", 0.5), margin: g("margin", 1.0), minConf: g("min_conf", 0.5), guard: g("guard", null),
                                     lexGate: g("lex_gate", null), lexMargin: g("lex_margin", 1.5) };
    const { eagerness, ...rest } = over;
    const t = eagerness !== undefined && eagerness !== null ? mendSettings(s, eagerness) : s;
    for (const [k, v] of Object.entries(rest)) if (v !== undefined && v !== null) t[k] = v;
    return t;
  }

  lexicon(label: string): Promise<Lexicon | null> {
    let p = this.lex.get(label);
    if (!p) {
      p = (async () => {
        try { return new Lexicon(await gunzipLines(await fetchBytes(this.ref, `wordlists/${label}.tsv.gz`)), label.split("_")[1]); }
        catch { return null; }
      })();
      this.lex.set(label, p);
    }
    return p;
  }

  private cid(c: string) { return this.charId.get(c.normalize("NFC")) ?? 1; }

  private async encoder(ids: number[], label: string) {
    const x = new BigInt64Array(this.L);
    ids.forEach((v, i) => { x[i] = BigInt(v); });
    const r = await runSerial(this.enc, {
      ids: new this.o.Tensor("int64", x, [1, this.L]),
      lang: new this.o.Tensor("int64", BigInt64Array.from([BigInt(this.langs.indexOf(label))]), [1]),
    });
    return { cl: r.char_logits.data as Float32Array, nl: r.char_logits.dims[2] as number,
             det: r.det.data as Float32Array, qh: r.qh.data as Float32Array, dq: r.qh.dims[2] as number };
  }

  private validAsTyped(core: string, lex: Lexicon | null, script: string, guard: number | null): boolean {
    if (guard === null || !core || !lex) return false;
    const f = foldWord(core, script);
    const n = lex.count.get(f) ?? 0;
    const gmin = this.meta.guard_min_count;
    if (n < gmin) return false;
    const w = core.toLowerCase().normalize("NFC");
    const forms = lex.forms.get(f);
    const k = !forms ? (w === f ? n : 0) : (forms.find(([x]) => x.toLowerCase().normalize("NFC") === w)?.[1] ?? 0);
    return k >= gmin && k / n >= guard;
  }

  /** The word-list gate: not in the list, 4+ characters, and its most frequent neighbour 1 edit away was seen at
   * least `gate` times. The word head judges words by their letters, so a typo that still looks like a word
   * ("reprot", "Firday") scores low; where calibrated, such words are still tried (with lexMargin x the margin). */
  static lexGated(tf: string, lex: Lexicon | null, gate: number | null): boolean {
    if (gate === null || gate === undefined || !lex || Array.from(tf).length < 4 || lex.known(tf)) return false;
    const nb = lex.neighbours(tf, 1, 1);
    return nb.length > 0 && (lex.count.get(nb[0][0]) ?? 0) >= gate;
  }

  private encode(text: string, script: string): [string[], number[], number[]] {
    const ids: number[] = [], ends: number[] = [];
    const toks = text.split(" ");
    const gl = (s: string) => M.graphemes(M.foldText(s, script), script).length;
    toks.forEach((x, k) => {
      if (k) ids.push(this.charId.get(" ") ?? 1);
      const fx = M.RESTORE_SCRIPTS.has(script) ? M.graphemes(M.foldText(x, script), script) : Array.from(x.normalize("NFC"));
      const [a, core] = splitCore(x);
      const aLen = a ? gl(a) : 0, coreLen = core ? gl(core) : 0;
      ends.push(core && fx.length ? Math.min(ids.length + aLen + coreLen - 1, ids.length + fx.length - 1) : -1);
      ids.push(...fx.map(c => this.cid(c)));
    });
    return [toks, ids, ends];
  }

  /** Free the ONNX sessions. */
  async release(): Promise<void> {
    await this.enc?.release?.();
    await this.cand?.release?.();
  }

  async flag(text: string, label: string, over: Record<string, any> = {}, ignore: Set<string> = new Set()): Promise<boolean[]> {
    const s = this.settings(label, over), script = label.split("_")[1];
    const [toks, ids, ends] = this.encode(text, script);
    if (ids.length > this.L) return toks.map(() => false);
    const { det } = await this.encoder(ids, label);
    const lex = s.lexGate !== null && s.lexGate !== undefined ? await this.lexicon(label) : null;
    const byLex = (t: string) => {
      const core = splitCore(t)[1];
      return Array.from(core).length >= 2 && ALPHA.test(core) && MendModel.lexGated(foldWord(core, script), lex, s.lexGate);
    };
    return ends.map((e, k) => e >= 0 && (1 / (1 + Math.exp(-det[e])) >= s.tau || byLex(toks[k])) && !ignoredTok(toks[k], ignore));
  }

  async fix(text: string, label: string, restore = true, over: Record<string, any> = {}): Promise<string> {
    return (await this.fixDetail(text, label, restore, over))[0].join(" ");
  }

  /** The space-separated tokens after fixing, and per token what changed it ("spelling", "context", "accents") or
   * null. kinds: the kinds of fix to make; ignore: lowercased NFC words never changed; active: per token, false =
   * read as context only, never changed. */
  async fixDetail(text: string, label: string, restore = true, over: Record<string, any> = {},
                  kinds: readonly Kind[] = KINDS, ignore: Set<string> = new Set(), active: boolean[] | null = null): Promise<[string[], (Kind | null)[]]> {
    const s = this.settings(label, over), script = label.split("_")[1];
    const lex = await this.lexicon(label);
    const [toks, ids, ends] = this.encode(text, script);
    const tags: (Kind | null)[] = toks.map(() => null);
    if (ids.length > this.L || !lex) return [toks, tags];
    const skip = toks.map((t, k) => ignoredTok(t, ignore) || (active !== null && !active[k]));
    const { det, qh, dq } = await this.encoder(ids, label);
    const outToks = [...toks];
    for (let k = 0; k < toks.length; k++) {
      const e = ends[k];
      if (e < 0 || skip[k]) continue;
      const [a, core, b] = splitCore(toks[k]);
      if (Array.from(core).length < 2 || !ALPHA.test(core)) continue;
      const tf = foldWord(core, script);
      const byLex = 1 / (1 + Math.exp(-det[e])) < s.tau;
      if (byLex && !MendModel.lexGated(tf, lex, s.lexGate)) continue;
      const kind: Kind = lex.known(tf) ? "context" : "spelling";
      if (!kinds.includes(kind)) continue;
      const nb = lex.neighbours(tf, 2, this.MAXC - 1);
      if (!nb.length) continue;
      const names = [tf, ...nb.map(([w]) => w)];
      const dists = [0, ...nb.map(([, d]) => d)];
      const rows = new BigInt64Array(names.length * this.CLEN);
      names.forEach((w, i) => {
        if (i === 0 && !lex.known(w)) return;            // unknown typed word: blank row, as in training
        M.graphemes(w, script).slice(0, this.CLEN).forEach((c, t) => { rows[i * this.CLEN + t] = BigInt(this.charId.get(c) ?? 1); });
      });
      const cv = (await runSerial(this.cand, { cand_ids: new this.o.Tensor("int64", rows, [names.length, this.CLEN]) })).cand_vec.data as Float32Array;
      const sc = names.map((w, i) => {
        let dot = 0;
        for (let d = 0; d < dq; d++) dot += qh[e * dq + d] * cv[i * dq + d];
        const f = [dists[i] / 2, lex.logp(w) / 20, i === 0 ? 1 : 0];
        return dot + f[0] * this.fw[0] + f[1] * this.fw[1] + f[2] * this.fw[2] + this.fb;
      });
      let j = 0;
      for (let i = 1; i < sc.length; i++) if (sc[i] > sc[j]) j = i;
      const need = s.margin * (byLex ? s.lexMargin : 1) + (this.validAsTyped(core, lex, script, s.guard) ? this.meta.guard_extra_margin : 0);
      if (j !== 0 && sc[j] - sc[0] >= need) { outToks[k] = a + matchCase(core, lex.bestForm(names[j])) + b; tags[k] = kind; }
    }
    const text2 = outToks.join(" ");
    if (!restore || !kinds.includes("accents") || !M.RESTORE_SCRIPTS.has(script) || !(label in this.legal)) return [outToks, tags];
    const fin = (await this.restore(text2, outToks, label, script, s, lex, skip)).split(" ");
    if (fin.length !== outToks.length) return [outToks, tags];
    fin.forEach((t, k) => { if (tags[k] === null && t !== outToks[k]) tags[k] = "accents"; });
    return [fin, tags];
  }

  private async restore(text2: string, outToks: string[], label: string, script: string, s: any, lex: Lexicon, skip: boolean[] | null = null): Promise<string> {
    const typed = M.graphemes(text2, script);
    let [f] = M.pairs(M.foldText(text2, script), script);
    f = f.slice(0, this.L);
    if (f.length !== typed.length) return text2;
    const legal = this.legal[label] ?? {};
    const cand = f.map(c => legal[c] ?? [0]);
    const ids2 = f.map(c => this.charId.get(c) ?? 1);
    const frozen = new Array(typed.length).fill(false);
    if (s.guard !== null || (skip && skip.some(x => x))) {   // so do ignored words and words outside the range
      const spans: [number, number, string][] = [];
      let pos = 0;
      outToks.forEach((tok, k) => { if (k) pos += 1; const n = M.graphemes(tok, script).length; spans.push([pos, pos + n, tok]); pos += n; });
      if (pos === typed.length) spans.forEach(([a0, b0, tok], k) => {
        if ((skip && skip[k]) || this.validAsTyped(splitCore(tok)[1], lex, script, s.guard)) frozen.fill(true, a0, b0);
      });
    }
    const { cl, nl } = await this.encoder(ids2, label);
    const out: string[] = [];
    f.forEach((base, t) => {
      const g = typed[t].normalize("NFC");
      let c = cand[t];
      if (c.length <= 1 || g !== base || frozen[t]) { out.push(g); return; }
      c = c.slice(0, this.K);
      const z = c.map(i => cl[t * nl + i]);
      const mx = Math.max(...z);
      const ex = z.map(v => Math.exp(v - mx));
      const sum = ex.reduce((x, y) => x + y, 0);
      let j = 0;
      for (let i = 1; i < ex.length; i++) if (ex[i] > ex[j]) j = i;
      out.push(ex[j] / sum >= s.minConf ? M.apply(base, this.labels[c[j]]) : g);
    });
    return out.join("").normalize("NFC");
  }
}
