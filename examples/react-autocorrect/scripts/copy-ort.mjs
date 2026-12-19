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
