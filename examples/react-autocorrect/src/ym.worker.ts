/// <reference lib="webworker" />
// Runs the YellowMIST models off the main thread, so typing never waits for a model.
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";

// ONNX Runtime's .wasm files, copied to public/ort/ by scripts/copy-ort.mjs
ort.env.wasm.wasmPaths = new URL(`${import.meta.env.BASE_URL}ort/`, self.location.origin).href;
ort.env.wasm.numThreads = 1; // the page is not cross-origin isolated: one WebAssembly thread
ym.configure({ ort });

// Every function the page may call, by name.
const ops: Record<string, (...args: any[]) => unknown> = {
  preload: ym.preload,
  check: ym.check,
  apply: ym.apply,
  ignore: ym.ignore,
  ignored: ym.ignored,
  loaded: ym.loaded,
};

self.onmessage = async (e: MessageEvent<{ id: number; op: string; args: unknown[] }>) => {
  const { id, op, args } = e.data;
  try {
    const fn = ops[op];
    if (!fn) throw new Error(`unknown operation "${op}"`);
    const result = await fn(...args);
    self.postMessage({ id, ok: true, result });
  } catch (err: any) {
    // Error objects lose their class on the way to the page: send the name and message
    self.postMessage({ id, ok: false, error: { name: err?.name ?? "Error", message: String(err?.message ?? err) } });
  }
};
