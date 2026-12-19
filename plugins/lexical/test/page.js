// Test page for test/e2e.mjs: a Lexical editor (vanilla or React) with yellowmist-lexical and a fake, deterministic
// client. Bundled with esbuild and driven by Playwright; everything the test needs is on window.T.
import { $createParagraphNode, $createRangeSelection, $createTextNode, $getRoot, $setSelection, createEditor } from "lexical";
import { HeadingNode, QuoteNode, registerRichText } from "@lexical/rich-text";
import { createEmptyHistoryState, registerHistory } from "@lexical/history";
import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import * as YL from "../dist/index.js";
import { YellowMistPlugin } from "../dist/react.js";

const FIX = { teh: ["the", "spelling"], becuase: ["because", "spelling"], cafe: ["café", "accents"], form: ["from", "context"] };
const log = { suggest: [], check: [], ignore: [], translate: [], punct: [] };
const ignored = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The fake client: suggest -> " zebrafish" (" stale" after a 1.2 s wait for text ending in "slow"), check -> the
 * FIX words, punct -> capital + full stop, translate -> "[to] text" (waits for window.__gate when set). */
function fakeClient() {
  return {
    async suggest(text, lang, opts) {
      log.suggest.push({ text, lang, opts });
      if (/slow$/.test(text)) { await sleep(1200); return { text: " stale", source: "fake", score: 1 }; }
      return { text: " zebrafish", source: "fake", score: 1 };
    },
    async mend(text) { return { text, suggestion: text, mode: "fake" }; },
    async punct(text, lang) {
      log.punct.push({ text, lang });
      const t = text.trim();
      return t[0].toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".");
    },
    async check(text, lang, opts) {
      log.check.push({ text, lang, opts });
      const out = [];
      for (const m of text.matchAll(/\p{L}+/gu)) {
        const f = FIX[m[0].toLowerCase()];
        if (f && !ignored.has(m[0].toLowerCase())) out.push({ start: m.index, end: m.index + m[0].length, before: m[0], after: f[0], kind: f[1] });
      }
      return out;
    },
    ignore(word) { ignored.add(word.toLowerCase()); log.ignore.push(word); },
    async translate(text, o) {
      log.translate.push({ text, o });
      if (window.__gate) await window.__gate;
      return `[${o.to}] ${text}`;
    },
  };
}

const host = document.getElementById("host");
let un = null, reactRoot = null;

const T = {
  YL, log, ignored, errors: [], clicked: [], editor: null, real: null,
  /** a fresh vanilla Lexical editor (rich text + history) with registerYellowMist(editor, opts) */
  make(opts = {}) {
    T.reset();
    host.innerHTML = '<div id="ed" class="editor" contenteditable="true"></div>';
    const editor = createEditor({ namespace: "t", nodes: [HeadingNode, QuoteNode], onError: (e) => { throw e; } });
    editor.setRootElement(document.getElementById("ed"));
    const c1 = registerRichText(editor), c2 = registerHistory(editor, createEmptyHistoryState(), 300);
    const client = opts.useReal ? T.real : fakeClient();
    if (opts.noTranslate) delete client.translate;
    const { useReal, noTranslate, ...rest } = opts;
    const u = YL.registerYellowMist(editor, {
      lang: "eng_Latn", client, onError: (e) => T.errors.push(String(e?.message ?? e)),
      onFixClick: (fix, rect) => T.clicked.push({ fix, rect }), ...rest,
    });
    un = () => { u(); c1(); c2(); editor.setRootElement(null); };
    T.editor = editor;
    return true;
  },
  /** the same with the React entry: <LexicalComposer> + <RichTextPlugin> + <YellowMistPlugin> */
  async makeReact(opts = {}) {
    T.reset();
    host.innerHTML = '<div id="rhost"></div>';
    let ready;
    const got = new Promise((r) => { ready = r; });
    function Grab() { const [editor] = useLexicalComposerContext(); ready(editor); return null; }
    reactRoot = createRoot(document.getElementById("rhost"));
    reactRoot.render(h(LexicalComposer, { initialConfig: { namespace: "r", nodes: [HeadingNode, QuoteNode], onError: (e) => { throw e; } } },
      h(RichTextPlugin, { contentEditable: h(ContentEditable, { id: "ed", className: "editor" }), ErrorBoundary: LexicalErrorBoundary }),
      h(YellowMistPlugin, { lang: "eng_Latn", client: fakeClient(), onError: (e) => T.errors.push(String(e?.message ?? e)), ...opts }),
      h(Grab)));
    T.editor = await got;
    un = () => { reactRoot.unmount(); reactRoot = null; };
    await sleep(50);
    return true;
  },
  reset() {
    if (un) un();
    un = null;
    T.errors.length = 0; T.clicked.length = 0; ignored.clear();
    for (const k of Object.keys(log)) log[k].length = 0;
    window.__gate = null;
  },
  /** replace the content with these paragraphs */
  set(paras) {
    T.editor.update(() => {
      const root = $getRoot();
      root.clear();
      for (const p of paras) root.append($createParagraphNode().append(...(p ? [$createTextNode(p)] : [])));
    }, { discrete: true });
  },
  /** focus and put the caret in paragraph i at offset off (end when omitted) */
  caret(i, off) {
    document.getElementById("ed").focus();
    T.editor.update(() => {
      const p = $getRoot().getChildAtIndex(i);
      if (off === undefined) p.selectEnd(); else p.getFirstChild().select(off, off);
    }, { discrete: true });
  },
  /** focus and select from (paragraph i, offset a) to (paragraph j, offset b) */
  select(i, a, j, b) {
    document.getElementById("ed").focus();
    T.editor.update(() => {
      const ta = $getRoot().getChildAtIndex(i).getFirstChild(), tb = $getRoot().getChildAtIndex(j).getFirstChild();
      const s = $createRangeSelection();
      s.anchor.set(ta.getKey(), a, "text"); s.focus.set(tb.getKey(), b, "text");
      $setSelection(s);
    }, { discrete: true });
  },
  paras() { return T.editor.getEditorState().read(() => $getRoot().getChildren().map((n) => n.getTextContent())); },
  json() { return JSON.stringify(T.editor.getEditorState().toJSON()); },
  html() { return document.getElementById("ed").innerHTML; },
  ghost() { const g = document.querySelector(".ym-layer .ym-ghost"); return g ? g.textContent : null; },
  ghostBox() { const g = document.querySelector(".ym-layer .ym-ghost"); if (!g) return null; const r = g.getBoundingClientRect(); return { left: r.left, top: r.top, bottom: r.bottom, width: r.width }; },
  marks() {
    return [...document.querySelectorAll(".ym-layer .ym-mend")].map((s) => {
      const r = s.getBoundingClientRect();
      return { cls: s.className, title: s.title, text: s.textContent, left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    });
  },
  /** where the n-th occurrence of `word` is drawn in the editor */
  wordBox(word, n = 0) {
    const w = document.createTreeWalker(document.getElementById("ed"), NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      let i = -1;
      while ((i = t.data.indexOf(word, i + 1)) >= 0) {
        if (n-- > 0) continue;
        const r = document.createRange(); r.setStart(t, i); r.setEnd(t, i + word.length);
        const q = r.getBoundingClientRect();
        return { left: q.left, top: q.top, right: q.right, bottom: q.bottom };
      }
    }
    return null;
  },
  /** the right edge of the last character of paragraph i (where ghost text should start) */
  endBox(i) {
    const el = document.getElementById("ed").children[i];
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let t = w.nextNode(); t; t = w.nextNode()) last = t;
    const r = document.createRange(); r.setStart(last, last.data.length - 1); r.setEnd(last, last.data.length);
    const q = r.getBoundingClientRect();
    return { right: q.right, top: q.top, bottom: q.bottom };
  },
  fixes() { return YL.getFixes(T.editor); },
  /** load the real yellowmist package (onnxruntime-web, models from Hugging Face) as T.real / T.ym */
  async loadReal() {
    const ort = await import("onnxruntime-web");
    ort.env.wasm.wasmPaths = "/ort/";
    ort.env.wasm.numThreads = 1;                    // no cross-origin isolation here, so no threads
    const ym = await import("yellowmist");
    ym.configure({ ort, hfToken: window.__HF_TOKEN || undefined });
    T.ym = ym;
    T.real = { suggest: ym.suggest, mend: ym.mend, punct: ym.punct, check: ym.check, ignore: ym.ignore, translate: ym.translate };
    return true;
  },
};
window.T = T;
window.__pageReady = true;
