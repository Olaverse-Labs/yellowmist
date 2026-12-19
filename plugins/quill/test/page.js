// The test page for test/e2e.mjs, bundled with esbuild. It exposes window.T: make an editor with a fake
// deterministic client (or the real yellowmist package) and read what is on screen and in the Delta.
import Quill from "quill";
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";
import { YellowMist, registerYellowMist } from "../dist/index.js";

registerYellowMist(Quill);

const T = (window.T = { quill: null, ym: null, errors: [], calls: [], clicks: [], pending: [] });

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const BASE_FIXES = { teh: ["the", "spelling"], recieve: ["receive", "spelling"], ade: ["adé", "accents"] };
let FIXES = { ...BASE_FIXES };

// A fake client: suggest -> " world", check underlines the words in FIXES, punct capitalises and adds a full stop,
// translate -> "[to] text". Every call is recorded in T.calls.
function fakeClient(kind) {
  const c = {
    async suggest(text, lang, opts) {
      T.calls.push(["suggest", text, lang, opts]);
      if (kind === "slowSuggest") await wait(400);
      return { text: " world", source: "fake", score: 1 };
    },
    async mend(text, lang) { T.calls.push(["mend", text, lang]); return { text, suggestion: text, mode: "suggest" }; },
    async punct(text, lang) {
      T.calls.push(["punct", text, lang]);
      return text.charAt(0).toUpperCase() + text.slice(1) + ".";
    },
    async check(text, lang, opts) {
      T.calls.push(["check", text, lang, opts]);
      const out = [];
      let at = 0;
      for (const w of text.split(" ")) {
        const f = FIXES[w];
        if (f) out.push({ start: at, end: at + w.length, before: w, after: f[0], kind: f[1] });
        at += w.length + 1;
      }
      return out;
    },
    ignore(word, lang) { T.calls.push(["ignore", word, lang]); for (const k of Object.keys(FIXES)) if (k === word.toLowerCase()) delete FIXES[k]; },
    async translate(text, opts) {
      T.calls.push(["translate", text, opts]);
      if (kind === "slow") await new Promise(r => T.pending.push(r));
      return `[${opts.to}] ${text}`;
    },
  };
  if (kind === "noTranslate") delete c.translate;
  return c;
}

// Make a fresh editor. o: { client: "fake" | "noTranslate" | "slow" | "slowSuggest" | "real", text, ...module options }
T.make = (o = {}) => {
  const { client = "fake", text = "", ...opts } = o;
  T.destroy();
  FIXES = { ...BASE_FIXES };
  T.errors.length = 0; T.calls.length = 0; T.clicks.length = 0; T.pending.length = 0;
  const host = document.getElementById("host");
  host.innerHTML = '<div id="ed"></div>';
  const settings = {
    lang: "eng_Latn", suggestDelay: 50, correctDelay: 100, ...opts,
    onError: (e) => T.errors.push(String(e?.message ?? e)),
    onFixClick: (fix, rect) => T.clicks.push({ fix, rect }),
  };
  if (client !== "real") settings.client = fakeClient(client);
  T.quill = new Quill("#ed", { theme: "snow", modules: { yellowmist: settings } });
  T.ym = T.quill.getModule("yellowmist");
  T.quill.focus();
  if (text) {
    T.quill.setText(text, "user");
    T.quill.setSelection(T.quill.getLength() - 1, 0, "user");
  }
  return T.ym instanceof YellowMist;
};
T.destroy = () => { T.ym?.destroy(); T.quill = null; T.ym = null; };

T.ghost = () => {
  const g = document.querySelector("#host .ym-ghost");
  if (!g || g.style.display === "none" || !g.textContent) return null;
  const r = g.getBoundingClientRect();
  return { text: g.textContent, left: r.left, top: r.top, bottom: r.bottom };
};
T.caret = () => {
  const s = T.quill.getSelection();
  if (!s) return null;
  const b = T.quill.getBounds(s.index, 0), c = T.quill.container.getBoundingClientRect();
  return { index: s.index, left: b.left + c.left, top: b.top + c.top, bottom: b.bottom + c.top };
};
T.underlines = () => [...document.querySelectorAll("#host .ym-layer .ym-mend")].map(el => {
  const r = el.getBoundingClientRect();
  return { cls: el.className, title: el.title, left: r.left, right: r.right, top: r.top, bottom: r.bottom, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
});
T.wordRect = (word) => {
  const i = T.quill.getText().indexOf(word);
  const b = T.quill.getBounds(i, word.length), c = T.quill.container.getBoundingClientRect();
  return { left: b.left + c.left, right: b.right + c.left, top: b.top + c.top, bottom: b.bottom + c.top };
};
T.tip = () => {
  const t = document.querySelector("#host .ym-tip");
  return t && t.style.display !== "none" ? t.textContent : null;
};
T.text = () => T.quill.getText();
T.contents = () => JSON.stringify(T.quill.getContents());
T.html = () => T.quill.getSemanticHTML();
T.rootHTML = () => T.quill.root.innerHTML;
T.release = () => { const p = T.pending.splice(0); p.forEach(r => r()); return p.length; };

// The real yellowmist package: onnxruntime-web from this server (/ort/), models from Hugging Face.
T.setupReal = (token) => {
  ort.env.wasm.wasmPaths = "/ort/";
  ort.env.wasm.numThreads = 1;
  ym.configure({ ort, hfToken: token || undefined });
};
T.ymTranslate = (text, from, to) => ym.translate(text, { from, to });
T.ymSuggest = (text, lang, opts) => ym.suggest(text, lang, opts);

window.__ready = true;
