// End-to-end check of translateSelection with the real translation models, in a TipTap editor on jsdom.
// Needs: npm run build (here and in ../../js), npm i --no-save jsdom onnxruntime-node. Run: node test/translate.e2e.mjs
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!doctype html><html><body><div id=ed></div></body></html>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "Node", "HTMLElement", "MutationObserver", "getComputedStyle",
                 "requestAnimationFrame", "cancelAnimationFrame", "DOMParser", "Element", "Text"]) {
  if (!(k in globalThis)) Object.defineProperty(globalThis, k, { value: dom.window[k] ?? dom.window[k.toLowerCase()], configurable: true });
}
dom.window.document.getSelection ??= () => null;

const ort = await import("onnxruntime-node");
const ym = await import("yellowmist");
ym.configure({ ort, hfToken: process.env.HF_TOKEN });
const { Editor } = await import("@tiptap/core");
const StarterKit = (await import("@tiptap/starter-kit")).default;
const { YellowMist } = await import("../dist/index.js");
const pm = await import("../dist/prosemirror.js");

const errors = [];
const client = { suggest: ym.suggest, mend: ym.mend, punct: ym.punct, check: ym.check, translate: ym.translate };
const make = (html, extra = {}) => new Editor({
  element: document.querySelector("#ed"), content: html,
  extensions: [StarterKit, YellowMist.configure({ lang: "eng_Latn", ghostText: false, autocorrect: false, client,
                                                 onError: e => errors.push(String(e?.message ?? e)), ...extra })],
});
const paras = ed => { const out = []; ed.state.doc.forEach(n => out.push(n.textContent)); return out; };
const tr = (s, from = "eng_Latn", to = "fra_Latn") => ym.translate(s, { from, to });
const until = async (f, ms = 300000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error("timeout"); await new Promise(r => setTimeout(r, 200)); } };
let n = 0;
const ok = (name) => { n++; console.log(`OK ${name}`); };

// 1. cursor in a paragraph, nothing selected: that paragraph is translated, the other stays
{
  const ed = make("<p>Good morning, how are you?</p><p>This stays.</p>");
  ed.commands.setTextSelection(5);
  const want = await tr("Good morning, how are you?");
  assert.equal(ed.commands.translateSelection({ to: "fra_Latn" }), true);
  await until(() => paras(ed)[0] !== "Good morning, how are you?");
  assert.deepEqual(paras(ed), [want, "This stays."]);
  ok(`paragraph: ${want}`);
  ed.destroy();
}
// 2. a selection over two paragraphs: each translated on its own, still two paragraphs
{
  const ed = make("<p>The weather is fine today.</p><p>We are going to the market.</p>");
  ed.commands.setTextSelection({ from: 1, to: ed.state.doc.content.size - 1 });
  const want = [await tr("The weather is fine today."), await tr("We are going to the market.")];
  ed.commands.translateSelection({ to: "fra_Latn" });
  await until(() => paras(ed)[1] !== "We are going to the market.");
  assert.deepEqual(paras(ed), want);
  ok(`two paragraphs: ${JSON.stringify(want)}`);
  ed.destroy();
}
// 3. part of a paragraph: only the selected words change
{
  const ed = make("<p>Keep this. Thank you very much.</p>");
  const start = "Keep this. ".length + 1;
  ed.commands.setTextSelection({ from: start, to: ed.state.doc.content.size - 1 });
  const want = await tr("Thank you very much.");
  ed.commands.translateSelection({ to: "fra_Latn" });
  await until(() => !paras(ed)[0].endsWith("very much."));
  assert.equal(paras(ed)[0], "Keep this. " + want);
  ok(`part of a paragraph: ${paras(ed)[0]}`);
  ed.destroy();
}
// 4. `from` other than the document's language
{
  const ed = make("<p>Guten Morgen, wie geht es dir?</p>");
  ed.commands.setTextSelection(3);
  const want = await tr("Guten Morgen, wie geht es dir?", "deu_Latn", "eng_Latn");
  ed.commands.translateSelection({ from: "deu_Latn", to: "eng_Latn" });
  await until(() => !paras(ed)[0].startsWith("Guten"));
  assert.equal(paras(ed)[0], want);
  ok(`from deu_Latn: ${want}`);
  ed.destroy();
}
// 5. the text changes while the translation runs: nothing is overwritten
{
  let release;
  const slow = { ...client, translate: (s, o) => new Promise(r => { release = () => r(ym.translate(s, o)); }) };
  const ed = make("<p>Hello there.</p>", { client: slow });
  ed.commands.setTextSelection(2);
  ed.commands.translateSelection({ to: "fra_Latn" });
  await until(() => release);
  ed.commands.insertContentAt(ed.state.doc.content.size - 1, " Edited.");
  release();
  await new Promise(r => setTimeout(r, 3000));
  assert.equal(paras(ed)[0], "Hello there. Edited.");
  ok("text edited meanwhile: not overwritten");
  ed.destroy();
}
// 6. a client without translate(): the error goes to onError, the text stays
{
  errors.length = 0;
  const ed = make("<p>Hello there.</p>", { client: { suggest: ym.suggest, mend: ym.mend, punct: ym.punct } });
  ed.commands.setTextSelection(2);
  ed.commands.translateSelection({ to: "fra_Latn" });
  await until(() => errors.length);
  assert.match(errors[0], /translate/);
  assert.equal(paras(ed)[0], "Hello there.");
  ok(`client without translate: ${errors[0]}`);
  ed.destroy();
}
// 7. the plain ProseMirror function (yellowmist-tiptap/prosemirror)
{
  const ed = make("<p>Thank you.</p>");
  ed.commands.setTextSelection(2);
  const want = await tr("Thank you.", "eng_Latn", "deu_Latn");
  const done = await pm.translateSelection(ed.view, { lang: "eng_Latn", client }, { to: "deu_Latn" });
  assert.equal(done, true);
  assert.equal(paras(ed)[0], want);
  ok(`prosemirror translateSelection: ${want}`);
  ed.destroy();
}
console.log(`PLUGIN TRANSLATE: ${n}/7 passed`);
process.exit(0);
