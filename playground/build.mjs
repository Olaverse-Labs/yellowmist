// Bundle the editor page and the model worker into dist/ (a static Hugging Face Space serves dist/ as is).
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
mkdirSync("dist", { recursive: true });
const ortVersion = JSON.parse(readFileSync("node_modules/onnxruntime-web/package.json", "utf8")).version;
// one copy of ProseMirror for TipTap and the yellowmist-tiptap plugin (a linked package would bring its own)
const pm = (n) => resolve("node_modules", n);
const alias = Object.fromEntries(["prosemirror-state", "prosemirror-view", "prosemirror-model", "prosemirror-transform"].map((n) => [n, pm(n)]));
// the page passes its worker client, so the plugin never loads yellowmist itself: keep it (and ONNX Runtime) out
await build({ entryPoints: ["src/main.js"], bundle: true, format: "esm", outfile: "dist/main.js", minify: true, alias,
  external: ["yellowmist", "onnxruntime-web"] });
await build({ entryPoints: ["src/worker.js"], bundle: true, format: "esm", outfile: "dist/worker.js", minify: true,
  define: { __ORT_VERSION__: JSON.stringify(ortVersion) } });
copyFileSync("src/index.html", "dist/index.html");
copyFileSync("src/style.css", "dist/style.css");
copyFileSync("../plugins/tiptap/style.css", "dist/yellowmist-tiptap.css");
writeFileSync("dist/README.md", readFileSync("README.md", "utf8"));
console.log("built dist/ (onnxruntime-web", ortVersion + ")");
