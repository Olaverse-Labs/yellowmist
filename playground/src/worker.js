// Runs the yellowmist models off the main thread, so the page never freezes while a model loads or runs.
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";

ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${__ORT_VERSION__}/dist/`;
ort.env.wasm.numThreads = 1;               // static Spaces are not cross-origin isolated: one WebAssembly thread
ym.configure({ ort });

const ops = {
  config: ({ token }) => { ym.configure({ hfToken: token || undefined }); return true; },
  tasks: () => ym.tasks(),
  languages: ({ task }) => ym.languages(task),
  punct: ({ text, lang }) => ym.punct(text, lang),
  switch: ({ text, langs, region, sensitivity }) => ym.switchLangs(text, { langs: langs?.length ? langs : undefined, region: region || undefined, sensitivity }),
  segment: ({ text, lang }) => ym.segment(text, lang),
  suggest: ({ text, lang, eagerness }) => ym.suggest(text, lang, { eagerness }),
  mend: ({ text, lang, eagerness }) => ym.mend(text, lang, { eagerness }),
};

self.onmessage = async (e) => {
  const { id, op, args } = e.data;
  const t0 = performance.now();
  try {
    const r = await ops[op](args ?? {});
    self.postMessage({ id, ok: true, r, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err?.message ?? err) });
  }
};
