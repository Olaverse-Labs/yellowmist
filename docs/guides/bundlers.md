# Bundlers: Vite, webpack and Next.js

`yellowmist` runs its models with [`onnxruntime-web`](https://www.npmjs.com/package/onnxruntime-web). The JavaScript
part of ONNX Runtime goes into your bundle like any other package. Its WebAssembly part is a separate file of about
30 MB that ONNX Runtime fetches at run time. Most bundler problems come down to that file not being where ONNX Runtime
looks for it.

## The three steps

1. Put the models in a Web Worker ([Web Worker guide](web-worker.md)).
2. Tell ONNX Runtime where its `.wasm` files are, with `ort.env.wasm.wasmPaths`.
3. Pass that ONNX Runtime to YellowMIST with `ym.configure({ ort })`.

```js title="ym.worker.js"
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";

ort.env.wasm.wasmPaths = "/ort/";     // or a CDN, see below
ort.env.wasm.numThreads = 1;
ym.configure({ ort });
```

Start the worker from the page with the syntax Vite, webpack 5 and Next.js all understand:

```js
const worker = new Worker(new URL("./ym.worker.js", import.meta.url), { type: "module" });
```

Write it exactly like this, with the `new URL(...)` inside `new Worker(...)`. The bundler finds the worker file
from that pattern and bundles it on its own.

## Where the .wasm files come from

They are in the installed package, in `node_modules/onnxruntime-web/dist/`. The default `onnxruntime-web` import
(version 1.31) loads `ort-wasm-simd-threaded.jsep.wasm` and `ort-wasm-simd-threaded.jsep.mjs`. You can load them from
a CDN or serve them yourself.

### From a CDN

```js
ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;
```

The files must come from exactly the same version as the JavaScript in your bundle. `ort.env.versions.web` is that
version, so the URL stays right when you upgrade. `yellowmist` asks for `onnxruntime-web` `^1.20.0`, so npm installs
the newest 1.x (1.31.1 at the time of writing); `npm ls onnxruntime-web` shows yours. Do not hard-code an older
version in the URL.

### From your own server

Copy the two files into the folder your app serves as is, and point `wasmPaths` there with an absolute URL:

```js title="scripts/copy-ort.mjs"
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const require = createRequire(import.meta.url);
const dist = dirname(require.resolve("onnxruntime-web/ort-wasm-simd-threaded.wasm"));
mkdirSync("public/ort", { recursive: true });
for (const f of readdirSync(dist).filter((f) => /^ort-wasm-simd-threaded\.jsep\.(wasm|mjs)$/.test(f))) {
  cpSync(join(dist, f), join("public/ort", f));
}
```

```json title="package.json"
"scripts": {
  "predev": "node scripts/copy-ort.mjs",
  "prebuild": "node scripts/copy-ort.mjs"
}
```

```js
ort.env.wasm.wasmPaths = new URL("/ort/", self.location.origin).href;
```

Self-hosting is the choice for apps that must work offline or behind a firewall ([Offline](offline.md)).

## Vite

```js title="vite.config.js"
import { defineConfig } from "vite";

export default defineConfig({
  worker: { format: "es" },
  optimizeDeps: { exclude: ["onnxruntime-web"] },
});
```

- `worker.format: "es"`: `yellowmist` loads ONNX Runtime with a dynamic `import()`. Older Vite versions build workers
  as `iife` by default, which cannot hold more than one chunk, and fail with
  `Invalid value "iife" for option "output.format" - UMD and IIFE output formats are not supported for code-splitting builds`.
- `optimizeDeps.exclude`: keeps Vite's development pre-bundling away from `onnxruntime-web`, which finds its own
  files relative to its module.
- Put the `.wasm` files in `public/ort/` with the copy script above, or use the CDN line.

`vite build` also copies the `.wasm` file it finds inside `onnxruntime-web` into `dist/assets/`. With `wasmPaths`
set, that copy is not used; it does no harm.

The [React autocorrect tutorial](../tutorials/react-autocorrect.md) has a complete Vite project.

## webpack 5

webpack 5 bundles `new Worker(new URL(...), { type: "module" })` on its own. Copy the `.wasm` files with
`copy-webpack-plugin`:

```bash
npm install --save-dev copy-webpack-plugin
```

```js title="webpack.config.js"
const path = require("node:path");
const CopyPlugin = require("copy-webpack-plugin");

module.exports = {
  entry: "./src/main.js",
  output: { path: path.resolve(__dirname, "dist"), publicPath: "/" },
  plugins: [
    new CopyPlugin({
      patterns: [{ from: "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.*", to: "ort/[name][ext]" }],
    }),
  ],
};
```

And in the worker, `ort.env.wasm.wasmPaths = new URL("/ort/", self.location.origin).href`.

`yellowmist` reads Node's `fs` and `os` only in Node, through an import webpack is told to skip
(`webpackIgnore`), so no `resolve.fallback` entries are needed.

## Next.js

The models run in the browser, so everything goes in a client component, and the worker starts in an effect (never
during server rendering):

```jsx title="app/composer.jsx"
"use client";
import { useEffect, useRef } from "react";

export default function Composer() {
  const worker = useRef(null);
  useEffect(() => {
    worker.current = new Worker(new URL("../lib/ym.worker.js", import.meta.url), { type: "module" });
    return () => worker.current?.terminate();
  }, []);
  // ... wrap worker.current as in the Web Worker guide
}
```

- Run the copy script before `next dev` and `next build` (`predev` / `prebuild`), and serve the files from
  `public/ort/`.
- Do not import `yellowmist` from a server component or route handler for the browser's work. On the server, use
  `onnxruntime-node` instead ([translation server tutorial](../tutorials/node-translation-server.md)).
- If you keep the worker in a module-level singleton (as in the Web Worker guide), do not terminate it on unmount.

## Threads and cross-origin isolation

ONNX Runtime can run one model on several WebAssembly threads, but only on a page that is cross-origin isolated.
YellowMIST's models are small, and one thread is usually enough; set `ort.env.wasm.numThreads = 1` and skip this
section unless you measured a gain.

To allow threads, serve the page with both headers:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

then set `ort.env.wasm.numThreads` to the number of threads you want. Check `self.crossOriginIsolated` in the
worker: it is `true` only when the headers are in place.

With these headers, every file the page loads from another origin must allow it (CORS or a
`Cross-Origin-Resource-Policy` header). That includes the CDN and the model files. Serving both from your own origin
avoids the question.

=== "Vite"

    ```js
    const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" };
    export default defineConfig({ server: { headers }, preview: { headers } });
    ```

=== "Next.js"

    ```js title="next.config.js"
    module.exports = {
      async headers() {
        return [{ source: "/(.*)", headers: [
          { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
          { key: "Cross-Origin-Embedder-Policy", value: "require-corp" },
        ] }];
      },
    };
    ```

## When it goes wrong

See [Troubleshooting](../troubleshooting.md#onnx-runtime-cannot-find-its-wasm-file) for the errors you get when the
`.wasm` file is missing or from the wrong version.
