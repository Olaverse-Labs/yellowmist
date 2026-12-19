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
