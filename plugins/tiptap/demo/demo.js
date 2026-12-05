import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";
import { YellowMist } from "../dist/index.js";

ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${__ORT_VERSION__}/dist/`;
ym.configure({ ort, hfToken: localStorage.getItem("ym-token") || undefined });
const $ = (id) => document.getElementById(id);
$("token").value = localStorage.getItem("ym-token") ?? "";
$("token").onchange = () => { localStorage.setItem("ym-token", $("token").value); ym.configure({ hfToken: $("token").value || undefined }); };
const editor = new Editor({
  element: $("editor"),
  extensions: [StarterKit, YellowMist.configure({ lang: () => $("lang").value.trim(), onError: (e) => { $("status").textContent = String(e?.message ?? e); } })],
  content: "<p>Mo fe lo si oja lati ra eja ati eran</p>",
});
$("fix").onclick = () => editor.chain().focus().applyCorrections().run();
$("punct").onclick = () => editor.chain().focus().restorePunctuation().run();
