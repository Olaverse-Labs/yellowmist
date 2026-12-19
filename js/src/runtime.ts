// Load and run one exported model: fixed-length ONNX with a padding mask (see onnx.json in each model repo).
import type { ModelRef } from "./manifest.js";
import { fetchBytes, fetchJson } from "./hub.js";
import { cps } from "./text.js";
import { use } from "./pool.js";

const queues = new WeakMap<object, Promise<unknown>>();
/** Run an ONNX session, one call at a time per session: onnxruntime-web refuses a run while another is in progress
 * ("Session already started"), which happens when typing triggers a new suggestion before the last one finishes. */
export function runSerial(session: any, feeds: Record<string, unknown>): Promise<any> {
  const prev = queues.get(session) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(() => session.run(feeds));
  queues.set(session, next.catch(() => undefined));
  return next;
}

/** A session with basic graph optimisations only (no kernel fusions: the same numbers as Python). onnxruntime-web
 * runs on its "wasm" backend; onnxruntime-node (passed with configure({ ort })) has "cpu" instead. */
export async function createSession(o: any, bytes: Uint8Array, extra?: Record<string, unknown>): Promise<any> {
  const x = extra ? { extra } : {};
  try {
    return await o.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "basic", ...x });
  } catch (e) {
    if (!/backend/i.test(String((e as any)?.message ?? e))) throw e;
    return await o.InferenceSession.create(bytes, { executionProviders: ["cpu"], graphOptimizationLevel: "basic", ...x });
  }
}

/**
 * Which model file to run: `"auto"` (the file the model recommends), `"int8"` (smaller, faster) or `"fp32"` (full
 * precision). Each precision is a separate model in memory.
 *
 * @category Option types
 */
export type Precision = "auto" | "int8" | "fp32";

let ortImpl: any = null;

/** Use a specific ONNX Runtime build (onnxruntime-node, onnxruntime-react-native, a configured onnxruntime-web). */
export function setOrt(ort: any): void { ortImpl = ort; }

export async function ort(): Promise<any> {
  if (!ortImpl) ortImpl = await import("onnxruntime-web");
  return ortImpl;
}

export class Model {
  ids = new Map<string, number>();
  labels: string[] = [];
  length = 256;
  outputs: string[] = [];
  extra: any = {};
  mb = 0;
  constructor(public ref: ModelRef, public meta: any, private session: any, private o: any) {}

  async release(): Promise<void> { await this.session?.release?.(); }

  static async load(ref: ModelRef, precision: Precision = "auto"): Promise<Model> {
    const o = await ort();
    const meta = await fetchJson(ref, "onnx.json");
    const vocab = await fetchJson(ref, "vocab.json");
    const file = precision === "auto" ? meta.recommended : meta.files[precision];
    const bytes = await fetchBytes(ref, file);
    const session = await createSession(o, bytes);
    const m = new Model(ref, meta, session, o);
    m.mb = bytes.length / 1e6;
    vocab.vocab.forEach((t: string, i: number) => m.ids.set(t, i));
    m.labels = meta.classes ?? vocab.labels;
    m.length = meta.length;
    m.outputs = meta.outputs;
    return m;
  }

  token(t: string): number {
    const v = this.ids.get(t);
    if (v === undefined) throw new Error(`yellowmist: token ${t} not in this model's vocabulary`);
    return v;
  }

  chars(text: string): number[] { return cps(text).map(c => this.ids.get(c) ?? 1); }   // 1 = <unk>

  /** Pad each token list to the model length and run in batches; returns per sequence one Float32Array per head,
   * each [n, classes] flattened, plus the class count, cut back to the sequence's own length. */
  async run(seqs: number[][], batch = 16): Promise<{ data: Float32Array; n: number; k: number }[][]> {
    const L = this.length;
    const out: { data: Float32Array; n: number; k: number }[][] = [];
    for (let i = 0; i < seqs.length; i += batch) {
      const chunk = seqs.slice(i, i + batch);
      const ids = new BigInt64Array(chunk.length * L);
      const mask = new Float32Array(chunk.length * L);
      chunk.forEach((s, j) => {
        s.slice(0, L).forEach((v, t) => { ids[j * L + t] = BigInt(v); mask[j * L + t] = 1; });
      });
      const res = await runSerial(this.session, {
        ids: new this.o.Tensor("int64", ids, [chunk.length, L]),
        mask: new this.o.Tensor("float32", mask, [chunk.length, L]),
      });
      chunk.forEach((s, j) => {
        const n = Math.min(s.length, L);
        out.push(this.outputs.map(name => {
          const t = res[name];
          const k = t.dims[2] as number;
          const all = t.data as Float32Array;
          return { data: all.slice(j * L * k, j * L * k + n * k), n, k };
        }));
      });
    }
    return out;
  }
}

/** Run fn on the loaded model (kept in the shared pool: see pool.ts); it stays loaded while fn runs. */
export function withModel<R>(task: string, ref: ModelRef, precision: Precision, fn: (m: Model) => R | Promise<R>): Promise<R> {
  return use(task, ref, precision, () => Model.load(ref, precision), fn);
}

/** Index of the largest value in row `t` of a flattened [n, k] array (optionally plus a bias per class). */
export function argmaxRow(data: Float32Array, t: number, k: number, bias?: Float32Array): number {
  let best = 0;
  let bv = -Infinity;
  for (let c = 0; c < k; c++) {
    const v = data[t * k + c] + (bias ? bias[c] : 0);
    if (v > bv) { bv = v; best = c; }
  }
  return best;
}
