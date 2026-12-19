# Tutorial: autocorrect in a React app

This tutorial builds a small React app with a text box that underlines typos, wrong words and missing tone marks,
lists each fix, and applies the ones you accept. The models run in a Web Worker, on the device.

You will use two functions from `yellowmist`:

- `check(text, lang)` returns the fixes, each `{ start, end, before, after, kind }`, in order and never overlapping.
- `apply(text, fixes)` makes the fixes you pass, and skips any whose `before` no longer matches the text.

The finished project is in
[`examples/react-autocorrect`](https://github.com/Olaverse-Labs/yellowmist/tree/main/examples/react-autocorrect).

You need Node 18 or later.

## 1. Create the app

```bash
npm create vite@latest react-autocorrect -- --template react-ts
cd react-autocorrect
npm install yellowmist onnxruntime-web
```

`yellowmist` already depends on `onnxruntime-web`; installing it in your app too lets the worker import it, and npm
keeps one copy.

Replace the template's `package.json`, `vite.config.ts`, `tsconfig.json` and `src/` files with the ones below.
Delete `tsconfig.app.json`, `tsconfig.node.json`, `src/index.css` and `src/assets/`, which this app does not use.

```json title="tsconfig.json"
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable", "WebWorker"],
    "jsx": "react-jsx",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "types": ["vite/client"]
  },
  "include": ["src", "vite.config.ts"]
}
```

## 2. Configure Vite

```ts title="vite.config.ts"
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // yellowmist loads onnxruntime-web with a dynamic import, so the worker bundle has more than one chunk:
  // that needs ES module workers (the default, "iife", cannot split code).
  worker: { format: "es" },
  // keep Vite's dev pre-bundling away from onnxruntime-web; it loads its own .wasm files at run time
  optimizeDeps: { exclude: ["onnxruntime-web"] },
});
```

`worker.format: "es"` lets the worker bundle hold more than one chunk. `optimizeDeps.exclude` keeps Vite's
development pre-bundling away from `onnxruntime-web` ([Bundlers](../guides/bundlers.md#vite)).

## 3. Serve ONNX Runtime's WebAssembly files

ONNX Runtime loads a `.wasm` file at run time. This script copies it from `node_modules` into `public/ort/`, so the
app serves it itself:

```js title="scripts/copy-ort.mjs"
// Copy ONNX Runtime's WebAssembly files into public/ort/, so the app serves them itself (no CDN).
// Runs before `npm run dev` and `npm run build`. The default onnxruntime-web build loads the "jsep" files.
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const dist = dirname(require.resolve("onnxruntime-web/ort-wasm-simd-threaded.wasm"));
const out = join("public", "ort");
mkdirSync(out, { recursive: true });
const files = readdirSync(dist).filter((f) => /^ort-wasm-simd-threaded\.jsep\.(wasm|mjs)$/.test(f));
for (const f of files) cpSync(join(dist, f), join(out, f));
console.log(`copied ${files.length} onnxruntime-web files to ${out}/`);
```

Run it before `dev` and `build`:

```json title="package.json"
{
  "name": "yellowmist-react-autocorrect",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "copy-ort": "node scripts/copy-ort.mjs",
    "predev": "npm run copy-ort",
    "dev": "vite",
    "prebuild": "npm run copy-ort",
    "build": "vite build",
    "preview": "vite preview",
    "typecheck": "tsc --noEmit",
    "smoke": "node smoke.mjs"
  },
  "dependencies": {
    "onnxruntime-web": "^1.20.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "yellowmist": "^0.3.0"
  },
  "devDependencies": {
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "@vitejs/plugin-react": "^6.0.0",
    "playwright": "^1.50.0",
    "typescript": "^5.6.0",
    "vite": "^8.0.0"
  }
}
```

The `playwright` dev dependency and the `smoke` script are for the automatic check in step 9; leave them out if you
do not need it. Add `public/ort/` to `.gitignore`.

## 4. The worker

The worker loads `yellowmist`, points ONNX Runtime at `public/ort/`, and answers messages from the page:

```ts title="src/ym.worker.ts"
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
```

`ignore()` keeps a word as typed from now on. It must run in the worker, where `check` runs.

## 5. The page's side of the worker

One worker for the whole page. Each call posts a message with an id and returns a promise that the answer with the
same id settles:

```ts title="src/yellowmist.ts"
// The page's side of the worker: each call posts a message and returns a promise for the answer.
import type * as YM from "yellowmist";

type Remote<F extends (...args: any[]) => any> = (...args: Parameters<F>) => Promise<Awaited<ReturnType<F>>>;

export interface YellowMist {
  preload: Remote<typeof YM.preload>;
  check: Remote<typeof YM.check>;
  apply: Remote<typeof YM.apply>;
  ignore: Remote<typeof YM.ignore>;
  ignored: Remote<typeof YM.ignored>;
  loaded: Remote<typeof YM.loaded>;
}

function wrap(worker: Worker): YellowMist {
  let seq = 0;
  const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  worker.onmessage = (e) => {
    const { id, ok, result, error } = e.data;
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (ok) p.resolve(result);
    else p.reject(Object.assign(new Error(error.message), { name: error.name }));
  };
  worker.onerror = (e) => {
    // the worker failed to start (e.g. a bundling problem): fail every waiting call
    for (const p of pending.values()) p.reject(new Error(e.message || "the YellowMIST worker failed"));
    pending.clear();
  };
  const call = (op: string) => (...args: unknown[]) =>
    new Promise<any>((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      worker.postMessage({ id, op, args });
    });
  return {
    preload: call("preload"),
    check: call("check"),
    apply: call("apply"),
    ignore: call("ignore"),
    ignored: call("ignored"),
    loaded: call("loaded"),
  };
}

let client: YellowMist | null = null;

/** One worker for the whole page, started on first use. */
export function yellowmist(): YellowMist {
  if (!client) client = wrap(new Worker(new URL("./ym.worker.ts", import.meta.url), { type: "module" }));
  return client;
}
```

`Remote<typeof YM.check>` gives each function the same arguments as in the `yellowmist` package, with a promise as
the result.

## 6. Two hooks

`useAutocorrectModel` downloads and loads the model when the language changes. `useFixes` checks the text once
typing stops for half a second, and drops answers for text that has changed since:

```ts title="src/hooks.ts"
import { useEffect, useState } from "react";
import type { Fix } from "yellowmist";
import { yellowmist } from "./yellowmist";

export type ModelState = { state: "loading" } | { state: "ready" } | { state: "error"; message: string };

/** Download and load the autocorrect model for `lang` in the worker. */
export function useAutocorrectModel(lang: string): ModelState {
  const [s, setS] = useState<ModelState>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setS({ state: "loading" });
    yellowmist().preload("mend", { lang }).then(
      () => live && setS({ state: "ready" }),
      (e: Error) => live && setS({ state: "error", message: e.message }),
    );
    return () => { live = false; };
  }, [lang]);
  return s;
}

/** The fixes for `text`, checked in the worker once typing stops for `delay` ms. `again` re-checks when it changes. */
export function useFixes(text: string, lang: string, ready: boolean, again = 0, delay = 500) {
  const [fixes, setFixes] = useState<Fix[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!ready || !text.trim()) { setFixes([]); return; }
    let live = true;                       // an answer for older text is dropped
    const t = setTimeout(() => {
      yellowmist().check(text, lang).then(
        (f) => { if (live) { setFixes(f); setError(null); } },
        (e: Error) => { if (live) setError(e.message); },
      );
    }, delay);
    return () => { live = false; clearTimeout(t); };
  }, [text, lang, ready, again, delay]);
  return { fixes, error };
}
```

## 7. The text box

A `<textarea>` cannot style parts of its text. So the app draws a copy of the text behind it (the "backdrop"), with
each word to fix wrapped in a `<mark>`. The copy's text is transparent and only the underlines show through:

```tsx title="src/App.tsx"
import { useRef, useState, type ReactNode } from "react";
import type { Fix } from "yellowmist";
import { useAutocorrectModel, useFixes } from "./hooks";
import { yellowmist } from "./yellowmist";

const LANGS: [string, string][] = [
  ["eng_Latn", "English"],
  ["yor_Latn", "Yoruba"],
  ["hau_Latn", "Hausa"],
  ["swh_Latn", "Swahili"],
  ["fra_Latn", "French"],
  ["deu_Latn", "German"],
];

/** Fixes that still match the text (the text may have changed since the check). */
const current = (text: string, fixes: Fix[]) => fixes.filter((f) => text.slice(f.start, f.end) === f.before);

/** The text again, with each fix wrapped in a <mark>: drawn behind the textarea to underline the words. */
function Underlines({ text, fixes }: { text: string; fixes: Fix[] }) {
  const parts: ReactNode[] = [];
  let pos = 0;
  for (const f of fixes) {
    parts.push(text.slice(pos, f.start));
    parts.push(<mark key={f.start} className={`ym-${f.kind}`}>{f.before}</mark>);
    pos = f.end;
  }
  parts.push(text.slice(pos) + "\n"); // a last line break keeps the two layers the same height
  return <>{parts}</>;
}

export default function App() {
  const [lang, setLang] = useState("eng_Latn");
  const [text, setText] = useState("");
  const [again, setAgain] = useState(0);
  const model = useAutocorrectModel(lang);
  const { fixes, error } = useFixes(text, lang, model.state === "ready", again);
  const shown = current(text, fixes);
  const textRef = useRef(text);
  textRef.current = text;
  const backdrop = useRef<HTMLDivElement>(null);

  async function applyFixes(fs: Fix[]) {
    const before = text;
    const after = await yellowmist().apply(before, fs);
    if (textRef.current === before) setText(after); // typed meanwhile: keep what was typed
  }

  async function ignoreWord(f: Fix) {
    await yellowmist().ignore(f.before, lang); // kept as typed from now on (in the worker)
    setAgain((n) => n + 1);
  }

  const status = model.state === "error" ? `Could not load the model: ${model.message}`
    : model.state === "loading" ? "Loading the autocorrect model (the first time downloads 12-40 MB)..."
    : error ? `Check failed: ${error}`
    : "Ready.";

  return (
    <main>
      <h1>Autocorrect</h1>
      <label>
        Language{" "}
        <select value={lang} onChange={(e) => setLang(e.target.value)}>
          {LANGS.map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
        </select>
      </label>

      <div className="editor">
        <div className="backdrop" ref={backdrop} aria-hidden="true">
          <Underlines text={text} fixes={shown} />
        </div>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onScroll={(e) => { if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop; }}
          placeholder="Type here, e.g. I recieve teh letter yesterday"
          spellCheck={false}
          rows={6}
        />
      </div>

      <p className="status" data-status={model.state}>{status}</p>

      <h2>Fixes ({shown.length})</h2>
      <button data-testid="fix-all" disabled={!shown.length} onClick={() => applyFixes(shown)}>Fix all</button>
      <ul>
        {shown.map((f) => (
          <li key={`${f.start}:${f.before}`} className="fix">
            <s>{f.before}</s> → <b>{f.after}</b> <small>{f.kind}</small>{" "}
            <button onClick={() => applyFixes([f])}>Apply</button>{" "}
            <button onClick={() => ignoreWord(f)}>Ignore</button>
          </li>
        ))}
      </ul>
    </main>
  );
}
```

A fix is shown only while `text.slice(start, end)` is still its `before`: while you type, older fixes for words
you changed disappear until the next check. `apply` makes the same test, so a fix never lands in the wrong place.

```css title="src/App.css"
body { font-family: system-ui, sans-serif; margin: 2rem auto; max-width: 42rem; padding: 0 1rem; }

/* The textarea sits on top of a copy of its text (the backdrop). The copy is invisible except for the
   underlines, so both layers must lay out text exactly the same way. */
.editor { position: relative; }
.editor textarea,
.editor .backdrop {
  box-sizing: border-box;
  width: 100%;
  margin: 0;
  padding: 0.6rem;
  border: 1px solid #999;
  font: 16px/1.5 system-ui, sans-serif;
  white-space: pre-wrap;
  overflow-wrap: break-word;
}
.editor .backdrop {
  position: absolute;
  inset: 0;
  overflow: hidden;
  color: transparent;
  border-color: transparent;
  pointer-events: none;
}
.editor textarea { position: relative; background: transparent; resize: vertical; }

.backdrop mark { color: transparent; background: none; text-decoration: underline wavy; text-decoration-skip-ink: none; }
.backdrop mark.ym-spelling { text-decoration-color: #d33; }
.backdrop mark.ym-context { text-decoration-color: #c80; }
.backdrop mark.ym-accents { text-decoration-color: #36c; }

.status { color: #555; }
.fix small { color: #777; }
```

The textarea and the backdrop must lay out text the same way (font, padding, border, wrapping), or the underlines
drift.

```tsx title="src/main.tsx"
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./App.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

```html title="index.html"
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>YellowMIST autocorrect</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

## 8. Run it

```bash
npm run dev
```

Open the address Vite prints. The first time, the status line says the model is loading (12–40 MB, depending on the
language). Then type:

```
I recieve teh letter yesterday
```

After a short pause, the typos are underlined and listed. **Apply** makes one fix, **Ignore** keeps the word as
typed from now on, and **Fix all** makes every fix listed. Pick Yoruba and type `Mo fe lo si oja` to see tone marks
put back.

The model is cached by the browser, so the next visit only loads it.

## 9. Check it automatically

`smoke.mjs` serves the built app, opens it in headless Chromium, types the sentence above, waits for a fix to be
listed and underlined, presses **Fix all**, and checks that the text changed:

```js title="smoke.mjs"
// End-to-end check of the built app: serve dist/ with `vite preview`, open it in headless Chromium, type a sentence
// with typos and wait until a fix is listed, then press "Fix all" and check the text changed.
//
// Needs: `npm install`, `npm run build`, `npx playwright install --with-deps chromium`, and internet access (the
// model downloads from huggingface.co on the first run). Exits non-zero on failure.
//
//   npm run build && npm run smoke
import { spawn } from "node:child_process";
import { chromium } from "playwright";

const PORT = Number(process.env.PORT ?? 4179);
const URL_ = `http://127.0.0.1:${PORT}/`;
const TEXT = process.env.SMOKE_TEXT ?? "I recieve teh letter yesterday";
const LOAD_MS = 10 * 60_000; // first model download

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
  { stdio: ["ignore", "inherit", "inherit"] });
let serverExited = false;
server.on("exit", () => { serverExited = true; });

let browser;
let code = 0;
try {
  for (let i = 0; ; i++) {                       // wait for the preview server
    if (serverExited) throw new Error("vite preview exited (did you run npm run build?)");
    try { if ((await fetch(URL_)).ok) break; } catch { /* not up yet */ }
    if (i > 60) throw new Error("vite preview did not start");
    await sleep(500);
  }

  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on("console", (m) => console.log(`[page ${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => console.log(`[page error] ${e.message}`));
  await page.goto(URL_);

  const status = page.locator(".status");
  await page.waitForFunction(() => {
    const s = document.querySelector(".status")?.getAttribute("data-status");
    return s === "ready" || s === "error";
  }, null, { timeout: LOAD_MS });
  if ((await status.getAttribute("data-status")) !== "ready") throw new Error(await status.innerText());
  console.log("model loaded");

  await page.locator("textarea").fill(TEXT);
  await page.locator("li.fix").first().waitFor({ timeout: 120_000 });
  const fixes = await page.locator("li.fix").allInnerTexts();
  console.log("fixes:\n  " + fixes.join("\n  "));
  const marks = await page.locator(".backdrop mark").count();
  if (marks !== fixes.length) throw new Error(`${fixes.length} fixes listed but ${marks} underlined`);

  await page.getByTestId("fix-all").click();
  await page.waitForFunction((t) => document.querySelector("textarea")?.value !== t, TEXT, { timeout: 30_000 });
  const fixed = await page.locator("textarea").inputValue();
  console.log(`before: ${TEXT}\nafter:  ${fixed}`);
  console.log("smoke ok");
} catch (e) {
  console.error("smoke failed:", e?.message ?? e);
  code = 1;
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
process.exit(code);
```

```bash
npm run build
npx playwright install --with-deps chromium
npm run smoke
```

It needs internet access the first time, for the model download. It exits with code 1 on failure.

## Next steps

- Underline only some kinds: `check(text, lang, { kinds: ["spelling"] })`.
- More or fewer fixes: `check(text, lang, { eagerness: 0.7 })` (0.5 is each language's calibrated setting).
- A rich-text editor: the [editor plugin](../editor-plugins.md) does all of this for TipTap and ProseMirror, and
  takes the same worker as its `client` ([Web Worker guide](../guides/web-worker.md#with-the-editor-plugin)).
- Building for production: [Bundlers](../guides/bundlers.md), [Offline deployment](../guides/offline.md).
