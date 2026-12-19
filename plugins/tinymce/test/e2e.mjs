// End-to-end test of yellowmist-tinymce in headless Chromium (Playwright): TinyMCE 7 from node_modules, served by a
// tiny node:http server; a fake deterministic client for the editor behaviour, then the real yellowmist package
// (onnxruntime-web, models from Hugging Face) for one translation and one suggestion.
//
// Needs: npm install here; the yellowmist package built (cd ../../js && npm install && npm run build);
// npx playwright install --with-deps chromium. Run: npm run test:e2e (builds first), or node test/e2e.mjs.
// Env: HF_TOKEN (optional), YM_SKIP_REAL=1 skips the real-model case, YM_HEADED=1 shows the browser.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const mods = join(root, "node_modules");

// ---- bundle the page script -----------------------------------------------------------------------------------
const out = await mkdtemp(join(tmpdir(), "ym-tinymce-e2e-"));
const ortDir = join(mods, "onnxruntime-web", "dist");
const oneOrt = {      // one copy of onnxruntime-web (this package's), whose wasm files are served at /ort/
  name: "one-ort",
  setup(b) {
    b.onResolve({ filter: /^onnxruntime-web$/ }, async (a) => {
      if (a.pluginData === "ym") return undefined;
      const r = await b.resolve("onnxruntime-web", { kind: a.kind, resolveDir: root, pluginData: "ym" });
      return { path: r.path, external: r.external };
    });
  },
};
await esbuild.build({
  entryPoints: [join(here, "page.mjs")], bundle: true, splitting: true, format: "esm", platform: "browser",
  target: "es2022", outdir: out, logLevel: "warning", plugins: [oneOrt],
});
await writeFile(join(out, "index.html"), `<!doctype html><html><head><meta charset="utf-8">
<script src="/tinymce/tinymce.min.js"></script><script type="module" src="/build/page.js"></script></head><body></body></html>`);

// ---- serve it -------------------------------------------------------------------------------------------------
const TYPES = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".html": "text/html",
  ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".woff": "font/woff", ".woff2": "font/woff2" };
const MOUNTS = [["/tinymce/", join(mods, "tinymce")], ["/build/", out], ["/ort/", ortDir]];
const server = createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  let file = url === "/" ? join(out, "index.html") : null;
  for (const [prefix, dir] of MOUNTS) if (!file && url.startsWith(prefix)) {
    const f = resolve(dir, "." + url.slice(prefix.length - 1));
    if (f === dir || f.startsWith(dir + sep)) file = f;
  }
  try {
    if (!file) throw new Error("not found");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end("not found"); }
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

// ---- run ------------------------------------------------------------------------------------------------------
const browser = await chromium.launch({ headless: !process.env.YM_HEADED });
const page = await browser.newPage();
page.on("pageerror", e => console.log("page error:", e.message));
await page.goto(base);
await page.waitForFunction(() => window.pageReady === true && window.tinymce);

const ev = (fn, arg) => page.evaluate(fn, arg);
const make = (html, opts = {}) => ev(([h, o]) => window.makeEditor(h, o), [html, opts]);
const content = (id) => ev(id => window.tinymce.get(id).getContent(), id);
const exec = (id, cmd, value) => ev(([id, c, v]) => window.tinymce.get(id).execCommand(c, false, v), [id, cmd, value]);
const until = (fn, arg, timeout = 10000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const clean = async (id) => {
  const html = await content(id);
  for (const bad of ["ym-ghost", "ym-mend", "data-ym", "data-mce-bogus"]) assert.ok(!html.includes(bad), `getContent() has ${bad}: ${html}`);
  const undo = await ev(id => window.undoHtml(id), id);
  for (const bad of ["ym-ghost", "ym-mend", "data-ym"]) assert.ok(!undo.includes(bad), `an undo level has ${bad}: ${undo}`);
  return html;
};
const remove = (id) => ev(id => window.tinymce.get(id).remove(), id);

let passed = 0, total = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`OK ${name}`); }
  catch (e) { console.log(`FAIL ${name}: ${e?.stack ?? e}`); }
}

const fastGhost = { autocorrect: false, suggestDelay: 50 };
const fastMend = { ghostText: false, correctDelay: 50 };

await test("ghost text appears at the end of a block, not in getContent()", async () => {
  const id = await make("<p>Say</p>", fastGhost);
  await ev(id => window.caret(id), id);
  await page.keyboard.type(" Hello");
  await until(id => window.ghost(id) === " world", id);
  assert.equal(await clean(id), "<p>Say Hello</p>");
  assert.equal(await ev(id => window.tinymce.get(id).getContent({ format: "text" }), id), "Say Hello");
  await remove(id);
});

await test("ghost text only at the end of a block", async () => {
  const id = await make("<p>Hello there</p>", fastGhost);
  await ev(id => window.caret(id, 0, 5), id);
  await page.keyboard.type("x");
  await sleep(400);
  assert.equal(await ev(id => window.ghost(id), id), null);
  await page.keyboard.press("End");
  await until(id => window.ghost(id) === " world", id);
  await remove(id);
});

await test("Tab inserts the ghost text, one undo level", async () => {
  const id = await make("<p>Say</p>", fastGhost);
  await ev(id => window.caret(id), id);
  await page.keyboard.type(" Hello");
  await until(id => window.ghost(id) === " world", id);
  await page.keyboard.press("Tab");
  assert.equal(await clean(id), "<p>Say Hello world</p>");
  await ev(id => window.tinymce.get(id).undoManager.undo(), id);
  assert.equal(await content(id), "<p>Say Hello</p>");
  await remove(id);
});

await test("Escape clears the ghost text; typing clears it", async () => {
  const id = await make("<p>Say</p>", { autocorrect: false, suggestDelay: 400 });
  await ev(id => window.caret(id), id);
  await page.keyboard.type(" Hello");
  await until(id => window.ghost(id) === " world", id);
  await page.keyboard.press("Escape");
  assert.equal(await ev(id => window.ghost(id), id), null);
  await sleep(700);
  assert.equal(await ev(id => window.ghost(id), id), null, "came back after Escape without typing");
  assert.equal(await content(id), "<p>Say Hello</p>");
  await page.keyboard.type("x");
  assert.equal(await ev(id => window.ghost(id), id), null);
  await until(id => window.ghost(id) === " world", id);       // a new suggestion for the new text
  await page.keyboard.type("y");
  assert.equal(await ev(id => window.ghost(id), id), null);
  assert.equal(await clean(id), "<p>Say Helloxy</p>");
  await remove(id);
});

await test("an underline appears for a fix, never in getContent()", async () => {
  const id = await make("<p>I saw teh cat</p>", fastMend);
  await ev(id => window.caret(id), id);
  await page.keyboard.type(" today");
  await until(id => window.underlines(id).length === 1, id);
  const [u] = await ev(id => window.underlines(id), id);
  assert.equal(u.text, "teh");
  assert.match(u.cls, /\bym-mend\b/);
  assert.match(u.cls, /\bym-spelling\b/);
  assert.equal(u.title, "spelling: the");
  assert.equal(await clean(id), "<p>I saw teh cat today</p>");
  await page.keyboard.type("!");                             // typing next to underlines keeps the text intact
  assert.equal(await clean(id), "<p>I saw teh cat today!</p>");
  await until(id => window.underlines(id).length === 1, id);
  await remove(id);
});

await test("acceptFix applies one fix", async () => {
  const id = await make("<p>I saw teh cat</p>", fastMend);
  await ev(id => window.caret(id), id);
  await page.keyboard.type(".");
  await until(id => window.underlines(id).length === 1, id);
  const ok = await ev(id => { const ed = window.tinymce.get(id); return window.YM.acceptFix(ed, window.YM.listFixes(ed)[0]); }, id);
  assert.equal(ok, true);
  assert.equal(await clean(id), "<p>I saw the cat.</p>");
  assert.equal((await ev(id => window.underlines(id), id)).length, 0);
  await remove(id);
});

await test("ignoreFix removes the underline and keeps the word", async () => {
  const id = await make("<p>teh one and teh other</p>", fastMend);
  await ev(id => window.caret(id), id);
  await page.keyboard.type(".");
  await until(id => window.underlines(id).length === 2, id);
  await ev(id => { const ed = window.tinymce.get(id); return window.YM.ignoreFix(ed, window.YM.listFixes(ed)[0]); }, id);
  assert.equal((await ev(id => window.underlines(id), id)).length, 0);
  assert.equal(await ev(() => window.fake.ignored.has("teh")), true);
  assert.equal(await clean(id), "<p>teh one and teh other.</p>");
  await page.keyboard.type(" Yes");
  await sleep(400);
  assert.equal((await ev(id => window.underlines(id), id)).length, 0);
  await ev(() => window.fake.ignored.clear());
  await remove(id);
});

await test("yellowmistApplyCorrections applies every fix, one undo reverts", async () => {
  const id = await make("<p>teh cat</p><p>and teh dog</p>", fastMend);
  await ev(id => window.caret(id, 0), id);
  await page.keyboard.type(" sat");
  await until(id => window.underlines(id).length === 1, id);
  await ev(id => window.caret(id, 1), id);
  await page.keyboard.type(" ran");
  await until(id => window.underlines(id).length === 2, id);
  await exec(id, "yellowmistApplyCorrections");
  assert.equal(await clean(id), "<p>the cat sat</p>\n<p>and the dog ran</p>");
  await ev(id => window.tinymce.get(id).undoManager.undo(), id);
  assert.equal(await content(id), "<p>teh cat sat</p>\n<p>and teh dog ran</p>");
  await remove(id);
});

await test("yellowmistRestorePunctuation replaces the current block", async () => {
  const id = await make("<p>hello world</p><p>second line</p>", { ghostText: false, autocorrect: false });
  await ev(id => window.caret(id, 0), id);
  await exec(id, "yellowmistRestorePunctuation");
  await until(id => window.tinymce.get(id).getContent().startsWith("<p>Hello"), id);
  assert.equal(await clean(id), "<p>Hello world.</p>\n<p>second line</p>");
  await remove(id);
});

await test("yellowmistTranslate replaces the current block", async () => {
  const id = await make("<p>Good morning</p><p>Stay</p>", { ghostText: false, autocorrect: false });
  await ev(id => window.caret(id, 0, 3), id);
  await exec(id, "yellowmistTranslate", { to: "fra_Latn" });
  await until(id => window.tinymce.get(id).getContent().includes("fra_Latn"), id);
  assert.equal(await clean(id), "<p>fra_Latn: Good morning</p>\n<p>Stay</p>");
  await remove(id);
});

await test("yellowmistTranslate: each selected block on its own, one undo reverts", async () => {
  const id = await make("<p>One <strong>bold</strong> thing.</p><p>Two.</p><p>Keep.</p>", { ghostText: false, autocorrect: false });
  const before = await content(id);
  await ev(id => window.selectBlocks(id, 0, 1), id);
  await exec(id, "yellowmistTranslate", { to: "deu_Latn" });
  await until(id => window.tinymce.get(id).getContent().includes("deu_Latn: Two."), id);
  assert.equal(await clean(id), "<p>deu_Latn: One bold thing.</p>\n<p>deu_Latn: Two.</p>\n<p>Keep.</p>");
  await ev(id => window.tinymce.get(id).undoManager.undo(), id);
  assert.equal(await content(id), before);
  await remove(id);
});

await test("yellowmistTranslate: part of a block", async () => {
  const id = await make("<p>Keep this. Thank you.</p>", { ghostText: false, autocorrect: false });
  await ev(id => window.selectBlocks(id, 0, 0, "Keep this. ".length), id);
  await exec(id, "yellowmistTranslate", { to: "fra_Latn" });
  await until(id => window.tinymce.get(id).getContent().includes("fra_Latn"), id);
  assert.equal(await clean(id), "<p>Keep this. fra_Latn: Thank you.</p>");
  await remove(id);
});

await test("an edit during a slow translation is not overwritten", async () => {
  const id = await make("<p>Hello there.</p>", { ghostText: false, autocorrect: false });
  await ev(() => { window.slowTranslate = true; window.releaseTranslate = null; });
  await ev(id => window.caret(id), id);
  await exec(id, "yellowmistTranslate", { to: "fra_Latn" });
  await until(() => typeof window.releaseTranslate === "function");
  await page.keyboard.type(" Edited");
  await ev(() => { window.slowTranslate = false; window.releaseTranslate(); });
  await sleep(300);
  assert.equal(await clean(id), "<p>Hello there. Edited</p>");
  await remove(id);
});

await test("a client without translate(): the error goes to onError", async () => {
  await ev(() => { window.errors.length = 0; });
  const id = await make("<p>Hello there.</p>", { ghostText: false, autocorrect: false, client: "noTranslate" });
  await ev(id => window.caret(id), id);
  await exec(id, "yellowmistTranslate", { to: "fra_Latn" });
  await until(() => window.errors.length > 0);
  assert.match((await ev(() => window.errors))[0], /translate/);
  assert.equal(await content(id), "<p>Hello there.</p>");
  await remove(id);
});

await test("ghost text and underlines together: getContent() and undo levels stay clean", async () => {
  const id = await make("<p>teh start</p>", { suggestDelay: 50, correctDelay: 50 });
  await ev(id => window.caret(id), id);
  await page.keyboard.type(" Hello");
  await until(id => window.ghost(id) === " world" && window.underlines(id).length === 1, id);
  assert.equal(await clean(id), "<p>teh start Hello</p>");
  assert.equal(await ev(id => window.tinymce.get(id).getContent({ format: "text" }), id), "teh start Hello");
  // store an undo level while both are showing: no level may keep their markup
  const levels = await ev(id => { const um = window.tinymce.get(id).undoManager; um.add(); return um.data.length; }, id);
  assert.ok(levels >= 2, `expected a stored undo level, got ${levels}`);
  const undo = await ev(id => window.undoHtml(id), id);
  for (const bad of ["ym-", "data-ym"]) assert.ok(!undo.includes(bad), `an undo level has ${bad}: ${undo}`);
  await until(id => window.underlines(id).length === 1 && window.ghost(id) === " world", id);   // both still shown
  await clean(id);
  await page.keyboard.press("Tab");
  assert.equal(await clean(id), "<p>teh start Hello world</p>");
  await remove(id);
});

// ---- the real yellowmist package ------------------------------------------------------------------------------
if (!process.env.YM_SKIP_REAL) {
  await test("real yellowmist: translate eng_Latn -> fra_Latn and a suggestion", async () => {
    const hasTranslate = await ev(t => window.loadReal(t), process.env.HF_TOKEN ?? "");
    assert.ok(hasTranslate, "the yellowmist package has no translate(): build it (cd ../../js && npm run build)");
    const src = "Good morning, how are you?";
    const id = await make(`<p>${src}</p><p>This stays.</p>`, { client: "default", ghostText: false, autocorrect: false });
    await ev(id => window.caret(id, 0), id);
    const done = await page.evaluate(id => window.YM.translateSelection(window.tinymce.get(id), { to: "fra_Latn" }), id);
    const errs = await ev(() => window.errors);
    assert.equal(done, true, `translateSelection failed: ${errs.join("; ")}`);
    const want = await ev(s => window.ym.translate(s, { from: "eng_Latn", to: "fra_Latn" }), src);
    const got = await ev(id => Array.from(window.tinymce.get(id).getBody().children).map(b => b.textContent.replace(/\u00a0/g, " ")), id);
    assert.deepEqual(got, [want, "This stays."]);
    console.log(`   translation: ${want}`);
    await remove(id);

    const typed = "Thank you very";
    const s = await ev(t => window.ym.suggest(t, "eng_Latn", { eagerness: 0.5 }), typed);
    assert.equal(typeof s.text, "string");
    console.log(`   suggestion after "${typed}": ${JSON.stringify(s.text)} (${s.source})`);
    if (s.text) {
      const id2 = await make("<p></p>", { client: "default", autocorrect: false, suggestDelay: 50 });
      await ev(id => window.caret(id), id2);
      await page.keyboard.type(typed);
      await until(([id, t]) => window.ghost(id) === t, [id2, s.text], 120000);
      assert.equal(await clean(id2), `<p>${typed}</p>`);
      await remove(id2);
    }
  });
}

console.log(`TINYMCE: ${passed}/${total} passed`);
await browser.close();
server.close();
await rm(out, { recursive: true, force: true });
process.exit(passed === total ? 0 : 1);
