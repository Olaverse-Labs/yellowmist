// The test page's script (bundled by test/e2e.mjs). TinyMCE is loaded before it as a classic script (window.tinymce).
import * as YM from "../dist/index.js";

YM.registerYellowMist(window.tinymce);

// A deterministic fake client.
const ignored = new Set();
export const fake = {
  calls: { suggest: 0, check: 0, punct: 0, translate: 0 },
  async suggest(text) {
    fake.calls.suggest++;
    return { text: !text.trim() ? "" : /\s$/.test(text) ? "world" : " world", source: "fake", score: 1 };
  },
  async mend(text) { return { text, suggestion: text.replace(/\bteh\b/g, "the"), mode: "fake" }; },
  async punct(text) {
    fake.calls.punct++;
    return text.charAt(0).toUpperCase() + text.slice(1).replace(/[.!?]?$/, ".");
  },
  async check(text) {
    fake.calls.check++;
    const out = [];
    for (const m of text.matchAll(/\bteh\b/gi)) {
      if (!ignored.has(m[0].toLowerCase())) out.push({ start: m.index, end: m.index + m[0].length, before: m[0], after: "the", kind: "spelling" });
    }
    return out;
  },
  ignore(w) { ignored.add(w.toLowerCase()); },
  ignored,
  async translate(text, { from, to }) {
    fake.calls.translate++;
    if (window.slowTranslate) await new Promise(r => { window.releaseTranslate = r; });
    return `${to}: ${text}`;
  },
};
const noTranslate = { suggest: fake.suggest, mend: fake.mend, punct: fake.punct, check: fake.check };

window.YM = YM;
window.fake = fake;
window.errors = [];
let n = 0;

/** Make an editor. client: "fake" (default), "noTranslate" or "default" (the yellowmist package). */
window.makeEditor = async (html, opts = {}) => {
  const { client = "fake", ...rest } = opts;
  const id = `ed${++n}`;
  const el = document.createElement("textarea");
  el.id = id;
  document.body.appendChild(el);
  const ym = { ...rest, onError: e => window.errors.push(String(e?.message ?? e)) };
  if (client === "fake") ym.client = fake;
  if (client === "noTranslate") ym.client = noTranslate;
  const [ed] = await window.tinymce.init({
    target: el, license_key: "gpl", plugins: "yellowmist", menubar: false, height: 300,
    toolbar: "undo redo | yellowmistcorrect yellowmistpunctuation yellowmisttranslate",
    yellowmist: ym,
  });
  ed.setContent(html);
  ed.undoManager.clear();
  ed.undoManager.add();
  return id;
};

const textNodes = (root) => {
  const out = [], w = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let t = w.nextNode(); t; t = w.nextNode()) if (!t.parentElement.closest("[data-mce-bogus='all']")) out.push(t);
  return out;
};

/** Focus the editor and put the caret at the end of block i (default the last), or after `at` characters of it. */
window.caret = (id, i = -1, at = null) => {
  const ed = window.tinymce.get(id);
  ed.focus();
  const blocks = ed.getBody().children;
  const b = blocks[i < 0 ? blocks.length + i : i];
  const ts = textNodes(b);
  if (!ts.length) { ed.selection.setCursorLocation(b, 0); return; }
  if (at === null) { const t = ts[ts.length - 1]; ed.selection.setCursorLocation(t, t.length); return; }
  for (const t of ts) { if (at <= t.length) { ed.selection.setCursorLocation(t, at); return; } at -= t.length; }
};

/** Select from block a (offset 0, or `from`) to the end of block b. */
window.selectBlocks = (id, a, b, from = 0) => {
  const ed = window.tinymce.get(id);
  ed.focus();
  const blocks = ed.getBody().children;
  const s = textNodes(blocks[a])[0], el = textNodes(blocks[b]), e = el[el.length - 1];
  const r = ed.getDoc().createRange();
  r.setStart(s, from); r.setEnd(e, e.length);
  ed.selection.setRng(r);
};

window.ghost = (id) => window.tinymce.get(id).getBody().querySelector(".ym-ghost")?.textContent ?? null;
window.underlines = (id) => Array.from(window.tinymce.get(id).getBody().querySelectorAll(".ym-mend"))
  .map(s => ({ text: s.textContent, cls: s.className, title: s.title }));
window.undoHtml = (id) => window.tinymce.get(id).undoManager.data.map(l => l.content + (l.fragments ?? []).join("")).join("\n");

/** Load the real yellowmist package with onnxruntime-web (wasm files served at /ort/). */
window.loadReal = async (hfToken) => {
  const ort = await import("onnxruntime-web");
  ort.env.wasm.wasmPaths = "/ort/";
  ort.env.wasm.numThreads = 1;
  const ym = await import("yellowmist");
  ym.configure({ ort, ...(hfToken ? { hfToken } : {}) });
  window.ym = ym;
  return typeof ym.translate === "function";
};

window.pageReady = true;
