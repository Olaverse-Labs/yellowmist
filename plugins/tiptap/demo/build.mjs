import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
mkdirSync("demo/dist", { recursive: true });
const ortVersion = JSON.parse(readFileSync("node_modules/onnxruntime-web/package.json", "utf8")).version;
await build({ entryPoints: ["demo/demo.js"], bundle: true, format: "esm", outfile: "demo/dist/demo.js", minify: true,
  define: { __ORT_VERSION__: JSON.stringify(ortVersion) } });
copyFileSync("demo/index.html", "demo/dist/index.html");
copyFileSync("style.css", "demo/dist/style.css");
console.log("demo built: demo/dist (serve it, e.g. npx http-server demo/dist)");
