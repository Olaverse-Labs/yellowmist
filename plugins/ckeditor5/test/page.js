// The browser side of test/e2e.mjs: a ClassicEditor with YellowMist, a fake deterministic client and helpers on
// window.T. Bundled with esbuild by e2e.mjs.
import { ClassicEditor, Essentials, Paragraph, Bold } from "ckeditor5";
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";
import { YellowMist, acceptFix, ignoreFix, getFixes } from "../dist/index.js";

ort.env.wasm.wasmPaths = "/ort/";
ort.env.wasm.numThreads = 1;          // the test server sends no COOP/COEP headers, so no threads
ym.configure({ ort, ...(window.HF_TOKEN ? { hfToken: window.HF_TOKEN } : {}) });

const log = { errors: [], ignored: [], clicks: [], suggestCalls: 0, translateCalls: 0 };
const ignoredWords = new Set();
let gate = null;

// Deterministic stand-in for the yellowmist package.
const fake = {
  async suggest(text) { log.suggestCalls++; return { text: /\s$/.test(text) ? "world" : " world", source: "fake", score: 1 }; },
  async mend(text) { return { text, suggestion: text, mode: "fake" }; },
  async punct(text) {
    const t = text.trim();
    return t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".");
  },
  async check(text) {
    const out = [];
    for (const m of text.matchAll(/\b(teh|cafe)\b/g)) {
      if (ignoredWords.has(m[1].toLowerCase())) continue;
      out.push({ start: m.index, end: m.index + m[1].length, before: m[1], after: m[1] === "teh" ? "the" : "café",
                 kind: m[1] === "teh" ? "spelling" : "accents" });
    }
    return out;
  },
  ignore(word, lang) { log.ignored.push([word, lang]); ignoredWords.add(word.toLowerCase()); },
  async translate(text, opts) {
    log.translateCalls++;
    if (gate) await gate.promise;
    return `[${opts.from}>${opts.to}] ${text}`;
  },
};
const { translate: _t, ...noTranslate } = fake;

let editor = null;
const root = () => editor.model.document.getRoot();

window.T = {
  log, ym,
  /** Make a fresh editor. client: "fake" | "notranslate" | "real" (the yellowmist package, the default client). */
  async make(data, cfg = {}, client = "fake") {
    if (editor) { await editor.destroy(); editor = null; }
    document.querySelector("#host").innerHTML = '<div id="ed"></div>';
    log.errors.length = 0; log.clicks.length = 0; ignoredWords.clear();   // each editor starts with an empty ignore list
    const c = client === "fake" ? fake : client === "notranslate" ? noTranslate : undefined;
    editor = await ClassicEditor.create(document.querySelector("#ed"), {
      licenseKey: "GPL",
      plugins: [Essentials, Paragraph, Bold, YellowMist],
      toolbar: [],
      initialData: data,
      yellowmist: {
        lang: "eng_Latn", suggestDelay: 50, correctDelay: 50, ...(c ? { client: c } : {}),
        onError: (e) => log.errors.push(String(e?.message ?? e)),
        onFixClick: (fix, rect) => log.clicks.push({ before: fix.before, after: fix.after, kind: fix.kind, rect }),
        ...cfg,
      },
    });
    window.editor = editor;
    return true;
  },
  data: () => editor.getData(),
  /** the model text of every block */
  texts: () => [...root().getChildren()].map((b) => [...b.getChildren()].map((n) => (n.is("$text") ? n.data : " ")).join("")),
  domHtml: () => editor.editing.view.getDomRoot().innerHTML,
  ghostDom: () => [...document.querySelectorAll("#host .ym-ghost")].map((e) => e.textContent),
  ghost: () => editor.plugins.get("YellowMist").ghost(),
  mendDom: () => [...document.querySelectorAll("#host .ym-mend")].map((e) => ({ text: e.textContent, cls: e.className, title: e.title })),
  fixes: () => getFixes(editor).map((f) => ({ id: f.id, before: f.before, after: f.after, kind: f.kind })),
  /** caret at the end of block i (or at offset off) */
  caret(i = 0, off = "end") {
    editor.editing.view.focus();
    editor.model.change((w) => w.setSelection(root().getChild(i), off));
  },
  selectAll() {
    editor.editing.view.focus();
    editor.model.change((w) => w.setSelection(w.createRangeIn(root())));
  },
  /** type into the model (not the DOM): fires change:data like typing does */
  insert(text, i = 0) { editor.model.change((w) => w.insertText(text, root().getChild(i), "end")); },
  acceptFirst() { return acceptFix(editor, getFixes(editor)[0]); },
  async ignoreFirst() { await ignoreFix(editor, getFixes(editor)[0]); },
  exec(name, arg) { return arg === undefined ? editor.execute(name) : editor.execute(name, arg); },
  holdTranslate() { let release; const promise = new Promise((r) => { release = r; }); gate = { promise, release }; },
  releaseTranslate() { const g = gate; gate = null; g?.release(); },
  translateStarted: () => log.translateCalls,
  /** start a command and keep its promise on window so Node can await it later */
  start(name, arg) { window.pending = editor.execute(name, arg); return true; },
  async finish() { return await window.pending; },
};
window.ready = true;
