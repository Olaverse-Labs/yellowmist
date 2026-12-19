// Runs the yellowmist models off the main thread, so typing never waits for a model.
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";

ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${__ORT_VERSION__}/dist/`;
ort.env.wasm.numThreads = 1;               // static Spaces are not cross-origin isolated: one WebAssembly thread
ym.configure({ ort });

const ops = {
  languages: ({ task }) => ym.languages(task),
  punct: ({ text, lang }) => ym.punct(text, lang),
  switch: ({ text, langs, sensitivity }) => ym.switchLangs(text, { langs, sensitivity }),
  segment: ({ text, lang }) => ym.segment(text, lang),
  suggest: ({ text, lang, opts }) => ym.suggest(text, lang, opts),
  mend: ({ text, lang, opts }) => ym.mend(text, lang, opts),
  check: ({ text, lang, opts }) => ym.check(text, lang, opts),
  ignore: ({ word, lang }) => { ym.ignore(word, lang); return ym.ignored(lang); },
  unignore: ({ word, lang }) => { ym.unignore(word, lang); return ym.ignored(lang); },
  ignored: ({ lang }) => ym.ignored(lang),
  translate: ({ text, opts }) => ym.translate(text, opts),
  translatePairs: () => ({ all: ym.translatePairs(true), standard: ym.translatePairs(false) }),
};

self.onmessage = async (e) => {
  const { id, op, args } = e.data;
  const t0 = performance.now();
  try {
    const r = await ops[op](args ?? {});
    self.postMessage({ id, ok: true, r, op, ms: Math.round(performance.now() - t0) });
  } catch (err) {
    self.postMessage({ id, ok: false, op, error: String(err?.message ?? err) });
  }
};
