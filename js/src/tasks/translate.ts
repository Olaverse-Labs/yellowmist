// Translation with small third-party models (proof of concept): Helsinki-NLP OPUS-MT tiny (Marian) exported to ONNX.
// Same steps as the Python and Rust packages: NFKC + whitespace, punctuation first when the text has none, split into
// sentences, SentencePiece unigram encoding, greedy decoding.
import { YellowMistError, customRef, manifest, type ModelRef } from "../manifest.js";
import { fetchBytes, fetchJson } from "../hub.js";
import { createSession, ort, runSerial, type Precision } from "../runtime.js";
import { punct as punctTask } from "./punct.js";
import { use } from "../pool.js";

const ENDS = new Set([".", "!", "?", "…", "。", "؟", "।"]);
const CHUNK = 100;

/**
 * Options for {@link translate}. `from` and `to` are required.
 *
 * @category Option types
 */
export interface TranslateOptions {
  /**
   * The language of the text, a FLORES-style label such as `"eng_Latn"`.
   *
   * @defaultValue required
   */
  from: string;
  /**
   * The language to translate into, e.g. `"fra_Latn"`.
   *
   * @defaultValue required
   */
  to: string;
  /**
   * Restore punctuation with {@link yellowmist!punct | punct} before translating: `"auto"` when the text has no sentence marks and at
   * least three words, `true` always, `false` never. Skipped without an error when punct does not support `from`.
   *
   * @defaultValue `"auto"`
   */
  punct?: "auto" | boolean;
  /**
   * `"auto"`, `"int8"` or `"fp32"`.
   *
   * @defaultValue `"auto"`
   */
  precision?: Precision;
  /**
   * `"auto"` (the standard model, or mini when that is the only one), `"standard"` or `"mini"` (smaller, faster).
   * See {@link translateSizes}. When the call goes through English, a hop that lacks the size uses `"auto"`.
   *
   * @defaultValue `"auto"`
   */
  size?: "auto" | "standard" | "mini";
  /**
   * Your own model: a Hub repo id or a base URL of a folder with `translate.json` (e.g. from
   * `yellowmist export-translate`). Used for the whole call; `pivot`, `size` and `allowOptIn` are then ignored.
   *
   * @defaultValue the built-in model for the `from>to` pair
   */
  model?: string;
  /**
   * Hub revision (branch, tag or commit) of `model`.
   *
   * @defaultValue `"main"`
   */
  revision?: string;
  /**
   * With no model for the pair, translate through English (`from` to `eng_Latn`, then `eng_Latn` to `to`).
   *
   * @defaultValue `true`
   */
  pivot?: boolean;
  /**
   * Also use opt-in models: low quality (FLORES chrF below 35) or trained partly on data whose licence is unclear.
   *
   * @defaultValue `false`; in Node, `true` when the `YELLOWMIST_ALLOW_OPT_IN` environment variable is `1`, `true`,
   *   `yes` or `on`
   */
  allowOptIn?: boolean;
}

const PIVOT = "eng_Latn";
const SIZES = ["standard", "mini"] as const;
const entries = (): Record<string, any> => manifest().translate ?? {};
const sizesOf = (e: any): Record<string, string> => e.sizes ?? { standard: e.subfolder ?? "" };

/** YELLOWMIST_ALLOW_OPT_IN=1 (Node) makes opt-in models usable when allowOptIn / includeOptIn is left unset. */
export function optInDefault(): boolean {
  const v = (globalThis as any).process?.env?.YELLOWMIST_ALLOW_OPT_IN;
  return typeof v === "string" && ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());
}

const why = (key: string): string => entries()[key]?.opt_in_reason ?? "its training-data licence is unclear";

/**
 * Every built-in translation pair. Pairs reachable only through English are not listed.
 *
 * @param includeOptIn - also list opt-in pairs (see {@link TranslateOptions.allowOptIn}). Default: `false`, or
 *   `true` when `YELLOWMIST_ALLOW_OPT_IN` is set in Node.
 * @returns `"from>to"` keys, sorted, e.g. `["eng_Latn>fra_Latn", ...]`
 *
 * @category Translation
 */
export function translatePairs(includeOptIn?: boolean): string[] {
  const inc = includeOptIn ?? optInDefault();
  return Object.entries(entries()).filter(([, e]) => inc || !e.opt_in).map(([k]) => k).sort();
}

/**
 * The model sizes built in for a pair.
 *
 * @param from - the source language, e.g. `"eng_Latn"`
 * @param to - the target language, e.g. `"fra_Latn"`
 * @returns `["standard", "mini"]`, `["standard"]` or `["mini"]`; `[]` when the pair has no model of its own (it may
 *   still be translated through English)
 *
 * @category Translation
 */
export function translateSizes(from: string, to: string): string[] {
  const e = entries()[`${from}>${to}`];
  return e ? SIZES.filter(z => z in sizesOf(e)) : [];
}

const usable = (key: string, allowOptIn: boolean): boolean => { const e = entries()[key]; return !!e && (allowOptIn || !e.opt_in); };

function refOf(key: string, size: string): ModelRef {
  const e = entries()[key];
  const zs = sizesOf(e);
  const z = size === "auto" ? ("standard" in zs ? "standard" : "mini") : size;
  if (!(z in zs)) throw new YellowMistError(`no '${z}' model for ${key}; sizes: ${SIZES.filter(x => x in zs).join(", ")}`);
  return { task: "translate", region: key, repo: e.repo, revision: e.revision, languages: key.split(">"), stability: e.stability ?? "stable", subfolder: zs[z] };
}

/** The model(s) to run: the pair's own model, or from -> English -> to when there is none. */
function route(from: string, to: string, size: string, allowOptIn: boolean, pivot: boolean): ModelRef[] {
  const key = `${from}>${to}`;
  if (usable(key, allowOptIn)) return [refOf(key, size)];
  const a = `${from}>${PIVOT}`, b = `${PIVOT}>${to}`;
  if (pivot && from !== PIVOT && to !== PIVOT && usable(a, allowOptIn) && usable(b, allowOptIn)) {
    return [refOf(a, translateSizes(from, PIVOT).includes(size) ? size : "auto"), refOf(b, translateSizes(PIVOT, to).includes(size) ? size : "auto")];
  }
  if (pivot && from !== PIVOT && to !== PIVOT && usable(a, true) && usable(b, true)) {
    const hop = usable(a, false) ? b : a;
    throw new YellowMistError(`${key} goes through English, and ${hop} is opt-in (${why(hop)}). Pass allowOptIn: true to use it anyway.`);
  }
  const e = entries()[key];
  if (e?.opt_in) throw new YellowMistError(`the ${key} model is opt-in: ${why(key)}. Pass allowOptIn: true to use it anyway.`);
  throw new YellowMistError(`no translation model for ${key}${pivot ? "" : " (pivot through English is off)"}; see translatePairs()`);
}

export const normalize = (s: string): string => s.normalize("NFKC").split(/\s+/u).filter(Boolean).join(" ");

export function sentences(text: string): string[] {
  const cs = Array.from(text);
  const out: string[] = [];
  let cur = "";
  cs.forEach((c, i) => {
    cur += c;
    if (ENDS.has(c) && i + 1 < cs.length && cs[i + 1] === " ") { out.push(cur.trim()); cur = ""; }
  });
  if (cur.trim()) out.push(cur.trim());
  const res: string[] = [];                  // no marks for a long stretch: 100-word pieces (the model's window)
  for (const s of out) {
    const w = s.split(" ");
    for (let i = 0; i < w.length; i += CHUNK) res.push(w.slice(i, i + CHUNK).join(" "));
  }
  return res.filter(Boolean);
}

const OOV = -2;   // a SentencePiece piece the vocabulary lacks (Marian turns it into <unk>)

export class Spm {
  pieces: string[];
  target: string[];
  score = new Map<string, [number, number]>();
  ids = new Map<string, number>();   // an unknown span is looked up as text in the vocabulary (as Marian's tokenizer does)
  unk: number;
  unkScore: number;
  maxlen = 0;
  constructor(meta: any) {
    this.pieces = meta.pieces.map((p: [string, number | null]) => p[0]);
    this.target = meta.target_pieces ?? this.pieces;     // a separate target vocabulary, if the model has one
    this.pieces.forEach((p, i) => { if (p && !this.ids.has(p)) this.ids.set(p, i); });
    let min = Infinity;
    meta.pieces.forEach(([p, s]: [string, number | null], i: number) => {
      if (s === null || s === undefined) return;
      this.score.set(p, [i, s]);
      if (s < min) min = s;
      this.maxlen = Math.max(this.maxlen, Array.from(p).length);
    });
    this.unk = meta.unk;
    for (const [p, sc] of Object.entries((meta.oov ?? {}) as Record<string, number>)) {
      // pieces the vocabulary lacks: <unk>, one each
      if (this.score.has(p)) continue;
      this.score.set(p, [OOV, sc]);
      if (sc < min) min = sc;
      this.maxlen = Math.max(this.maxlen, Array.from(p).length);
    }
    this.unkScore = min - 10;
  }

  encode(s: string): number[] {
    if (!s) return [];
    const x = Array.from("▁" + s.replace(/ /g, "▁"));
    const n = x.length;
    const best = new Array<number>(n + 1).fill(-Infinity);
    const back: [number, number][] = new Array(n + 1).fill([0, 0]);
    best[0] = 0;
    for (let i = 0; i < n; i++) {
      if (best[i] === -Infinity) continue;
      let piece = "";
      for (let ln = 1; ln <= Math.min(this.maxlen, n - i); ln++) {
        piece += x[i + ln - 1];
        let hit = this.score.get(piece);
        if (hit === undefined) {
          if (ln !== 1) continue;
          hit = [this.unk, this.unkScore];
        }
        const v = best[i] + hit[1];
        if (v > best[i + ln]) { best[i + ln] = v; back[i + ln] = [i, hit[0]]; }
      }
    }
    const segs: [number, number, number][] = [];
    let j = n;
    while (j > 0) {
      const [i, t] = back[j];
      const last = segs[segs.length - 1];
      if (t === this.unk && last && last[2] === this.unk) last[0] = i;   // consecutive unknown characters: one span
      else segs.push([i, j, t]);
      j = i;
    }
    return segs.reverse().map(([i, k, t]) => (t === this.unk ? this.ids.get(x.slice(i, k).join("")) ?? this.unk : t === OOV ? this.unk : t));
  }

  decode(ids: number[], skip: Set<number>): string {
    return ids.filter(i => !skip.has(i) && i < this.target.length).map(i => this.target[i]).join("").replace(/▁/g, " ").split(/\s+/u).filter(Boolean).join(" ");
  }
}

class Translator {
  mb = 0;
  constructor(public spm: Spm, public meta: any, private enc: any, private dec: any, private o: any) {}

  async release(): Promise<void> {
    await this.enc?.release?.();
    await this.dec?.release?.();
  }

  static async load(ref: ModelRef, precision: Precision): Promise<Translator> {
    const o = await ort();
    const meta = await fetchJson(ref, "translate.json");
    const spm = new Spm(await fetchJson(ref, "spm.json"));
    const files = meta.files[precision === "auto" ? meta.recommended : precision];
    if (!files) throw new Error("precision must be 'auto', 'int8' or 'fp32'");
    const extra = { session: { disable_quant_qdq: "1" } };     // int8 weights expanded once, at load
    const eb = await fetchBytes(ref, files.encoder), db = await fetchBytes(ref, files.decoder);
    const enc = await createSession(o, eb, extra);
    const dec = await createSession(o, db, extra);
    const t = new Translator(spm, meta, enc, dec, o);
    t.mb = (eb.length + db.length) / 1e6;
    return t;
  }

  /** A model with several target languages expects a tag (e.g. ">>fra<<") as the first source token. */
  ids(s: string, to?: string): number[] {
    const max = this.meta.max_input ?? 256;
    const targets: Record<string, string> | undefined = this.meta.targets;
    if (targets && Object.keys(targets).length) {
      if (!to || !(to in targets)) throw new YellowMistError(`this model translates into ${Object.keys(targets).sort().join(", ")}, not ${to}`);
      return [this.spm.pieces.indexOf(targets[to]), ...this.spm.encode(s).slice(0, max - 2), this.meta.eos];
    }
    return [...this.spm.encode(s).slice(0, max - 1), this.meta.eos];
  }

  /** Greedy decoding with a cache: the encoder gives each decoder layer's cross-attention keys/values once; every
   * step feeds one token and the self-attention keys/values so far (empty at the start), and scores the whole
   * vocabulary. The padding token is never chosen; the first (lowest id) wins a tie, as in Python and Rust. */
  async generate(src: number[]): Promise<number[]> {
    const n = src.length;
    const T = this.o.Tensor;
    const i64 = (a: number[]) => BigInt64Array.from(a.map(BigInt));
    const { layers: L, heads: H, head_dim: D } = this.meta;
    const mask = new T("int64", i64(new Array(n).fill(1)), [1, n]);
    const enc = await runSerial(this.enc, { input_ids: new T("int64", i64(src), [1, n]), attention_mask: mask });
    const cross: Record<string, any> = {};
    let past: Record<string, any> = {};
    for (let i = 0; i < L; i++) for (const t of ["k", "v"]) {
      cross[`cross_${t}${i}`] = enc[`cross_${t}${i}`];
      past[`past_${t}${i}`] = new T("float32", new Float32Array(0), [1, H, 0, D]);
    }
    let tok = this.meta.start as number;
    const out: number[] = [];
    for (let step = 0; step < Math.min((this.meta.max_output ?? 256) - 1, 3 * n + 10); step++) {
      const res = await runSerial(this.dec, {
        input_ids: new T("int64", i64([tok]), [1, 1]), position: new T("int64", i64([step]), [1]),
        encoder_attention_mask: mask, ...past, ...cross,
      });
      past = {};
      for (let i = 0; i < L; i++) for (const t of ["k", "v"]) past[`past_${t}${i}`] = res[`present_${t}${i}`];
      const row = res.logits.data as Float32Array;
      const pad = this.meta.pad as number;
      let best = 0, bv = -Infinity;
      for (let j = 0; j < row.length; j++) if (j !== pad && row[j] > bv) { bv = row[j]; best = j; }
      if (best === this.meta.eos) break;
      tok = best;
      out.push(best);
    }
    return out;
  }

  async sentence(s: string, to?: string): Promise<string> {
    return this.spm.decode(await this.generate(this.ids(s, to)), new Set([this.meta.eos, this.meta.pad, this.spm.unk]));
  }
}

/** The languages a translation folder serves, from its name (eng_Latn-fra_Latn/...), for unload({ lang }). */
function langsOf(ref: ModelRef): string[] {
  const head = (ref.subfolder ?? "").split("/")[0];
  return head.includes("-") && head.includes("_") ? head.split("-") : [];
}

export const needsPunct = (s: string): boolean => !Array.from(s).some(c => ENDS.has(c)) && s.split(" ").length >= 3;

/**
 * Translate text with small third-party models (OPUS-MT). With no model for the pair it goes through English
 * (`pivot: false` turns that off).
 *
 * The text is normalised (NFKC, runs of whitespace made one space), split into sentences (and 100-word pieces when
 * a sentence is longer), and each piece is translated on its own.
 *
 * @param text - the text to translate
 * @param opts - {@link TranslateOptions}; `from` and `to` are required
 * @returns the translation; `""` when the text is empty or only whitespace
 *
 * @throws
 * - {@link YellowMistError} when the pair has no model (and none through English, or `pivot` is `false`);
 *   when the pair or a hop through English is opt-in and `allowOptIn` is not set; when the pair has no model of
 *   the `size` asked for; or when your own multi-target `model` does not translate into `to`.
 * - `Error` when `size` or `precision` is not one of the allowed values, or when a model file cannot be
 *   downloaded.
 *
 * @example
 * ```js
 * await ym.translate("how are you", { from: "eng_Latn", to: "fra_Latn" });
 * ```
 *
 * @category Translation
 */
export async function translate(text: string, opts: TranslateOptions): Promise<string> {
  const size = opts.size ?? "auto";
  if (!["auto", ...SIZES].includes(size)) throw new Error("size must be 'auto', 'standard' or 'mini'");
  const refs = opts.model ? [customRef("translate", opts.model, opts.revision)]
    : route(opts.from, opts.to, size, opts.allowOptIn ?? optInDefault(), opts.pivot ?? true);
  let s = normalize(text);
  if (!s) return "";
  const mode = opts.punct ?? "auto";
  if (mode === true || (mode === "auto" && needsPunct(s))) {
    try { s = normalize(await punctTask(s, opts.from)); } catch (e) { if (!(e instanceof YellowMistError)) throw e; }
  }
  for (let i = 0; i < refs.length; i++) {
    const r = refs[i], precision = opts.precision ?? "auto";
    const to = i === refs.length - 1 ? opts.to : PIVOT;
    const src = s;
    s = await use("translate", r, precision, () => Translator.load(r, precision), async (tr) => {
      const parts: string[] = [];
      for (const p of sentences(src)) parts.push(await tr.sentence(p, to));
      return parts.join(" ");
    }, langsOf(r));
  }
  return s;
}
