// Bundle the page and the model worker into dist/ (a static Hugging Face Space serves dist/ as is).
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
mkdirSync("dist", { recursive: true });
const ortVersion = JSON.parse(readFileSync("node_modules/onnxruntime-web/package.json", "utf8")).version;
await build({ entryPoints: ["src/main.js"], bundle: true, format: "esm", outfile: "dist/main.js", minify: true });
await build({ entryPoints: ["src/worker.js"], bundle: true, format: "esm", outfile: "dist/worker.js", minify: true,
  define: { __ORT_VERSION__: JSON.stringify(ortVersion) } });
copyFileSync("src/index.html", "dist/index.html");
copyFileSync("src/style.css", "dist/style.css");
writeFileSync("dist/README.md", readFileSync("README.md", "utf8"));
console.log("built dist/ (onnxruntime-web", ortVersion + ")");
