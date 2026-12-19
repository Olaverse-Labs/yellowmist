# Run YellowMIST in a Web Worker

The models run on the CPU. A call takes from a few milliseconds (punctuation) to a second or more (translation
of a long text), and the first call also downloads the model. Run them in a Web Worker so typing and scrolling
never wait for a model.

This page builds three small files:

- `ym.worker.js`: loads `yellowmist` and answers messages.
- `ym.js`: the page's side. Each call posts a message and returns a promise.
- (optional) `useYellowMist.js`: a React hook.

Then it shows how to give the worker to the editor plugin.

## The worker

```js title="ym.worker.js"
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";

// Where ONNX Runtime loads its .wasm files from (see Bundlers). The version must match the installed package.
ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;
ort.env.wasm.numThreads = 1;        // one thread unless the page is cross-origin isolated
ym.configure({ ort });

// Every function the page may call, by name.
const ops = {
  punct: ym.punct,
  switch: ym.switchLangs,
  segment: ym.segment,
  suggest: ym.suggest,
  mend: ym.mend,
  check: ym.check,
  apply: ym.apply,
  flag: ym.flag,
  translate: ym.translate,
  ignore: ym.ignore,
  unignore: ym.unignore,
  ignored: ym.ignored,
  preload: ym.preload,
  setMemoryLimit: ym.setMemoryLimit,
  loaded: ym.loaded,
  unload: ym.unload,
  languages: ym.languages,
  translatePairs: ym.translatePairs,
  translateSizes: ym.translateSizes,
};

self.onmessage = async (e) => {
  const { id, op, args } = e.data;
  try {
    const fn = ops[op];
    if (!fn) throw new Error(`unknown operation "${op}"`);
    const result = await fn(...args);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    // An Error loses its class on the way to the page: send its name and message.
    self.postMessage({ id, ok: false, error: { name: err?.name ?? "Error", message: String(err?.message ?? err) } });
  }
};
```

Everything stays inside the worker: the loaded models, the memory limit, and the word list of `ignore()`.
Call `ignore` through the worker too, or `check` will not see it.

## The page's side

```js title="ym.js"
function wrap(worker) {
  let seq = 0;
  const pending = new Map();
  worker.onmessage = (e) => {
    const { id, ok, result, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (ok) p.resolve(result);
    else p.reject(Object.assign(new Error(error.message), { name: error.name }));
  };
  worker.onerror = (e) => {               // the worker failed to start: fail every waiting call
    for (const p of pending.values()) p.reject(new Error(e.message || "the YellowMIST worker failed"));
    pending.clear();
  };
  const call = (op) => (...args) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, op, args });
  });
  const names = ["punct", "switch", "segment", "suggest", "mend", "check", "apply", "flag", "translate",
                 "ignore", "unignore", "ignored", "preload", "setMemoryLimit", "loaded", "unload",
                 "languages", "translatePairs", "translateSizes"];
  return Object.fromEntries(names.map((n) => [n, call(n)]));
}

let client = null;

/** One worker for the whole page, started on first use. */
export function yellowmist() {
  client ??= wrap(new Worker(new URL("./ym.worker.js", import.meta.url), { type: "module" }));
  return client;
}
```

Every function has the same arguments as in the `yellowmist` package, and every one returns a promise (even
`apply`, `ignore` and `loaded`, which are synchronous in the package):

```js
import { yellowmist } from "./ym.js";

const ym = yellowmist();
await ym.punct("e kaaro bawo ni", "yor_Latn");
const fixes = await ym.check("I recieve teh letter yesterday", "eng_Latn");
const fixed = await ym.apply("I recieve teh letter yesterday", fixes);
await ym.translate("Good morning", { from: "eng_Latn", to: "fra_Latn" });
```

### Errors

A wrong language label, an opt-in translation pair or a pair with no model throws `YellowMistError` in the worker.
On the page it arrives as an `Error` with the same message and `name === "YellowMistError"` (use the name, not
`instanceof`):

```js
try {
  await ym.punct("hello", "eng");
} catch (e) {
  if (e.name === "YellowMistError") showMessage(e.message);   // punct does not support "eng". ... Did you mean ...
  else throw e;                                               // a download or runtime failure
}
```

### What crosses between the threads

Arguments and results are copied with the structured clone algorithm. They are all small: strings, arrays of
strings, and plain objects (`Fix`, `Word`, `Suggestion`, `MendResult`). There is nothing to transfer; copying a few
kilobytes costs far less than running a model. Transfer an `ArrayBuffer` (`postMessage(msg, [buffer])`) only if you
add your own operations that move large binary data.

## Load models at start-up

The first call for a language downloads its model (about 16 MB; autocorrect up to about 40 MB; translation 36–170 MB)
and loads it. Ask for it as the page opens, so the first real call is fast:

```js
const ym = yellowmist();
ym.preload("mend", { lang: "yor_Latn" });          // autocorrect
ym.preload("glide", { lang: "yor_Latn" });         // next-word suggestions (the task is called "glide" here)
ym.preload("punct", { lang: "yor_Latn" });
```

`preload` takes the task names `punct`, `switch`, `segment`, `glide` and `mend`. It has no `translate` task: load a
pair by translating a short text once, for example `ym.translate("Hello.", { from: "eng_Latn", to: "fra_Latn" })`.

Files are kept with the Cache API, so the download happens once per browser.

## Only the latest answer

When a call runs on every key press, answers can come back for text that has changed since. Keep only the answer
for the latest request:

```js
let latest = 0;
async function onInput(text) {
  const mine = ++latest;
  const s = await ym.suggest(text, "eng_Latn");
  if (mine !== latest) return;                     // the person typed again meanwhile
  showGhostText(s.text);
}
```

Wait for a short pause in typing (300–800 ms) before calling `check` or `suggest`, as the editor plugin does.
Calls to one model run one after another inside the worker.

## A React hook

```js title="useYellowMist.js"
import { useEffect, useState } from "react";
import { yellowmist } from "./ym.js";

/** The worker client, plus whether the models in `preloads` are loaded: [["mend", { lang: "yor_Latn" }], ...]. */
export function useYellowMist(preloads = []) {
  const ym = yellowmist();
  const [state, setState] = useState({ ready: preloads.length === 0, error: null });
  const key = JSON.stringify(preloads);
  useEffect(() => {
    let live = true;
    setState({ ready: false, error: null });
    Promise.all(preloads.map(([task, opts]) => ym.preload(task, opts))).then(
      () => live && setState({ ready: true, error: null }),
      (error) => live && setState({ ready: false, error }),
    );
    return () => { live = false; };
  }, [key]);
  return { ym, ...state };
}
```

```jsx
function Composer({ lang }) {
  const { ym, ready, error } = useYellowMist([["punct", { lang }]]);
  const [text, setText] = useState("");
  if (error) return <p>Could not load the model: {error.message}</p>;
  return (
    <>
      <textarea value={text} onChange={(e) => setText(e.target.value)} />
      <button disabled={!ready} onClick={async () => setText(await ym.punct(text, lang))}>Punctuate</button>
    </>
  );
}
```

The worker is shared by every component and is not stopped when one unmounts. React's development mode runs
effects twice; that is fine, because loading the same model twice loads it once. The
[React autocorrect tutorial](../tutorials/react-autocorrect.md) builds a full app with this pattern.

## With the editor plugin

`yellowmist-tiptap` runs the models wherever its `client` option says. The client needs `suggest`, `mend` and
`punct`, and uses `check`, `ignore` and `translate` when present, with the same arguments as the `yellowmist`
package. The object from `yellowmist()` above has all six, so pass it as is:

=== "TipTap"

    ```js
    import { Editor } from "@tiptap/core";
    import StarterKit from "@tiptap/starter-kit";
    import { YellowMist } from "yellowmist-tiptap";
    import "yellowmist-tiptap/style.css";
    import { yellowmist } from "./ym.js";

    const client = yellowmist();
    client.preload("mend", { lang: "yor_Latn" });
    client.preload("glide", { lang: "yor_Latn" });

    const editor = new Editor({
      element: document.querySelector("#editor"),
      extensions: [StarterKit, YellowMist.configure({ lang: "yor_Latn", client })],
    });
    ```

=== "ProseMirror"

    ```js
    import { EditorState } from "prosemirror-state";
    import { yellowMistPlugins, ignoreFix } from "yellowmist-tiptap/prosemirror";
    import { yellowmist } from "./ym.js";

    const opts = { lang: "yor_Latn", client: yellowmist() };
    const state = EditorState.create({ schema, plugins: [...yellowMistPlugins(opts)] });
    // ignoreFix(view, fix, opts) calls client.ignore, so the word list lives in the worker
    ```

If you write your own client, these are the methods the plugin calls:

| Method | Used for |
|---|---|
| `suggest(text, lang, { eagerness?, fallback? })` | ghost text |
| `mend(text, lang, { eagerness? })` | underlines, when there is no `check` |
| `punct(text, lang)` | `restorePunctuation` |
| `check(text, lang, { eagerness?, kinds? })` (optional) | underlines with their kind |
| `ignore(word, lang)` (optional) | `ignoreFix` |
| `translate(text, { from, to, size?, allowOptIn?, pivot? })` (optional) | `translateSelection` |

With a `client`, the plugin never loads `yellowmist` on the main thread. A bundler may still emit the package as a
separate chunk that is never fetched; mark `yellowmist` and `onnxruntime-web` as external in the page's bundle
(not the worker's) if you want it gone.
