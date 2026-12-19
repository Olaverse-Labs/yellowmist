// End-to-end test of yellowmist-lexical in headless Chromium (Playwright). Bundles test/page.js with esbuild,
// serves it on 127.0.0.1, and checks ghost text, underlines, the commands and the React entry with a fake client,
// then translate + suggest with the real yellowmist package (onnxruntime-web; models download from Hugging Face).
//
// Needs: npm install (here, and npm install && npm run build in ../../js), npx playwright install --with-deps chromium
// Run:   npm run test:e2e        (builds dist first)  or  node test/e2e.mjs
// Env:   HF_TOKEN (optional, private models), SKIP_REAL=1 (skip the real-model case), HEADED=1 (show the browser)
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, "..");
if (!existsSync(join(pkg, "dist/index.js"))) { console.error("dist/ is missing: run npm run build first"); process.exit(2); }

// 1. bundle the page
const out = mkdtempSync(join(tmpdir(), "ym-lexical-e2e-"));
await build({
  entryPoints: [join(here, "page.js")], bundle: true, format: "esm", platform: "browser", outfile: join(out, "page.js"),
  define: { "process.env.NODE_ENV": '"development"' }, logLevel: "error", target: "es2022",
});
const html = `<!doctype html><html><head><meta charset="utf-8"><title>yellowmist-lexical e2e</title>
<link rel="stylesheet" href="/style.css">
<style>
  body { font-family: serif; margin: 30px; }
  .editor { width: 640px; min-height: 120px; border: 1px solid #ccc; padding: 10px; font: 20px/1.6 serif; outline: none; }
  .editor p { margin: 0 0 8px; }
</style></head>
<body><div id="host"></div><script type="module" src="/page.js"></script></body></html>`;

// 2. serve it
const ortDist = join(pkg, "node_modules/onnxruntime-web/dist");
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm", ".html": "text/html" };
const server = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const send = (file) => {
    if (!existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end("not found"); return; }
    res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
    createReadStream(file).pipe(res);
  };
  if (path === "/") { res.writeHead(200, { "content-type": "text/html" }).end(html); return; }
  if (path === "/page.js") return send(join(out, "page.js"));
  if (path === "/style.css") return send(join(pkg, "style.css"));
  if (path.startsWith("/ort/")) {
    const f = normalize(join(ortDist, path.slice(5)));
    if (!f.startsWith(ortDist)) { res.writeHead(403).end(); return; }
    return send(f);
  }
  res.writeHead(404).end("not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`;

// 3. the browser
const browser = await chromium.launch({ headless: !process.env.HEADED });
const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
page.on("pageerror", (e) => console.log("  [page error]", e.message));
page.on("console", (m) => { if (m.type() === "error") console.log("  [console]", m.text()); });
await page.addInitScript((t) => { window.__HF_TOKEN = t; }, process.env.HF_TOKEN ?? "");
await page.goto(url);
await page.waitForFunction(() => window.__pageReady === true);

const ev = (fn, arg) => page.evaluate(fn, arg);
const waitFor = (fn, arg, timeout = 5000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const type = (s) => page.keyboard.type(s, { delay: 15 });
const near = (a, b, tol, what) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);
/** The ghost text and underline markup never reach the editor state or the editor's own DOM. */
async function clean(words) {
  const { json, html } = await ev(() => ({ json: T.json(), html: T.html() }));
  for (const w of ["ym-ghost", "ym-mend", "ym-layer", ...words]) {
    assert.ok(!json.includes(w), `editor state contains ${w}`);
    assert.ok(!html.includes(w), `editor DOM contains ${w}`);
  }
}

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

test("ghost text at line end, Tab inserts it, not in the saved state", async () => {
  await ev(() => { T.make(); T.set(["Hello there"]); T.caret(0); });
  await type(" friend");
  await waitFor(() => T.ghost() === " zebrafish");
  await clean(["zebrafish"]);
  const [g, end] = await ev(() => [T.ghostBox(), T.endBox(0)]);
  near(g.left, end.right, 3, "ghost starts at the caret");
  near(g.top, end.top, 4, "ghost on the caret's line");
  assert.ok(g.width > 20, "ghost has width");
  const call = await ev(() => T.log.suggest.at(-1));
  assert.equal(call.text, "Hello there friend");
  assert.equal(call.lang, "eng_Latn");
  assert.equal(call.opts.eagerness, 0.5);
  await page.keyboard.press("Tab");
  await waitFor(() => T.paras()[0] === "Hello there friend zebrafish");
  assert.equal(await ev(() => document.activeElement?.id), "ed", "Tab stayed in the editor");
});

test("no ghost text when the caret is not at the end", async () => {
  await ev(() => { T.make(); T.set(["Hello there"]); T.caret(0, 5); });
  await type("x");
  await sleep(700);
  assert.equal(await ev(() => T.ghost()), null);
  assert.equal(await ev(() => T.log.suggest.length), 0);
});

test("Escape dismisses, typing clears", async () => {
  await ev(() => { T.make(); T.set(["One two"]); T.caret(0); });
  await type(" three");
  await waitFor(() => T.ghost() === " zebrafish");
  await page.keyboard.press("Escape");
  await waitFor(() => T.ghost() === null);
  assert.deepEqual(await ev(() => T.paras()), ["One two three"]);
  await type(" four");
  await waitFor(() => T.ghost() === " zebrafish");
  await page.keyboard.type("x");
  await waitFor(() => T.ghost() === null, null, 250);     // cleared at once, before the next suggestion
  assert.deepEqual(await ev(() => T.paras()), ["One two three fourx"]);
});

test("stale suggestion dropped", async () => {
  await ev(() => {
    T.make(); T.set(["go"]); T.caret(0);
    window.__sawStale = false;
    new MutationObserver(() => { if (T.ghost() === " stale") window.__sawStale = true; })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await type(" slow");
  await sleep(550);                                       // the slow suggest() is running now
  await type(" x");
  await waitFor(() => T.ghost() === " zebrafish");
  await sleep(1500);                                      // the slow answer arrives meanwhile
  assert.equal(await ev(() => T.ghost()), " zebrafish");
  assert.equal(await ev(() => window.__sawStale), false);
});

test("underlines: drawn over the words, classes, hover, click, acceptFix, applyCorrections", async () => {
  await ev(() => { T.make({ ghostText: false }); T.set(["I like teh cat becuase it is cute"]); T.caret(0); });
  await waitFor(() => T.marks().length === 2);
  const marks = await ev(() => T.marks());
  assert.equal(marks[0].cls, "ym-mend ym-spelling");
  assert.equal(marks[0].title, "spelling: the");
  assert.equal(marks[0].text, "teh");
  assert.equal(marks[1].title, "spelling: because");
  const w = await ev(() => T.wordBox("teh"));
  near(marks[0].left, w.left, 2, "underline left"); near(marks[0].right, w.right, 2, "underline right");
  near(marks[0].top, w.top, 2, "underline top");
  await clean(["because"]);
  const cx = (marks[0].left + marks[0].right) / 2, cy = (marks[0].top + marks[0].bottom) / 2;
  await page.mouse.move(cx, cy);
  assert.equal(await ev(() => document.getElementById("ed").title), "spelling: the", "hover title");
  await page.mouse.click(cx, cy);
  await waitFor(() => T.clicked.length === 1);
  const fix = await ev(() => T.clicked[0].fix);
  assert.equal(fix.before, "teh"); assert.equal(fix.after, "the"); assert.equal(fix.kind, "spelling");
  await ev(() => T.YL.acceptFix(T.editor, T.clicked[0].fix));
  assert.deepEqual(await ev(() => T.paras()), ["I like the cat becuase it is cute"]);
  await waitFor(() => T.marks().length === 1);
  const m2 = (await ev(() => T.marks()))[0], w2 = await ev(() => T.wordBox("becuase"));
  assert.equal(m2.text, "becuase");
  near(m2.left, w2.left, 2, "remaining underline moved with the text");
  assert.equal(await ev(() => T.YL.applyCorrections(T.editor)), 1);
  assert.deepEqual(await ev(() => T.paras()), ["I like the cat because it is cute"]);
  await waitFor(() => T.marks().length === 0);
  assert.equal(await ev(() => T.YL.applyCorrections(T.editor)), 0);
});

test("underlines follow edits before them and stay out of the saved state", async () => {
  await ev(() => { T.make({ ghostText: false }); T.set(["the cafe is open"]); T.caret(0); });
  await waitFor(() => T.marks().length === 1);
  assert.equal((await ev(() => T.marks()))[0].cls, "ym-mend ym-accents");
  await ev(() => T.caret(0, 0));
  await type("Yes ");
  await sleep(100);
  const [m, w] = await ev(() => [T.marks()[0], T.wordBox("cafe")]);
  assert.ok(m, "underline kept while typing elsewhere");
  near(m.left, w.left, 2, "underline shifted with the text");
  await clean(["café"]);
});

test("ignoreFix removes the underline and asks the client to ignore", async () => {
  await ev(() => { T.make({ ghostText: false }); T.set(["teh cafe"]); T.caret(0); });
  await waitFor(() => T.marks().length === 2);
  await ev(() => T.YL.ignoreFix(T.editor, T.fixes().find((f) => f.before === "teh")));
  await waitFor(() => T.marks().length === 1);
  assert.deepEqual(await ev(() => T.log.ignore), ["teh"]);
  await type(" more");
  await sleep(1300);                                     // checked again: "teh" stays unmarked
  assert.deepEqual(await ev(() => T.marks().map((m) => m.text)), ["cafe"]);
  assert.equal(await ev(() => T.editor.dispatchCommand(T.YL.APPLY_CORRECTIONS_COMMAND, undefined)), true);
  await waitFor(() => T.paras()[0] === "teh café more");
});

test("restorePunctuation: current paragraph, selection, command", async () => {
  await ev(() => { T.make({ ghostText: false, autocorrect: false }); T.set(["hello world", "second para", "third one"]); T.caret(0, 3); });
  assert.equal(await ev(() => T.YL.restorePunctuation(T.editor)), true);
  assert.deepEqual(await ev(() => T.paras()), ["Hello world.", "second para", "third one"]);
  await ev(() => T.select(1, 7, 2, 5));
  assert.equal(await ev(() => T.YL.restorePunctuation(T.editor)), true);
  assert.deepEqual(await ev(() => T.paras()), ["Hello world.", "second Para.", "Third. one"]);
  await ev(() => { T.set(["via the command"]); T.caret(0); T.editor.dispatchCommand(T.YL.RESTORE_PUNCTUATION_COMMAND, undefined); });
  await waitFor(() => T.paras()[0] === "Via the command.");
});

test("translateSelection: paragraph, two paragraphs, part of one, from", async () => {
  await ev(() => { T.make({ ghostText: false, autocorrect: false }); T.set(["Good morning", "This stays."]); T.caret(0, 2); });
  assert.equal(await ev(() => T.YL.translateSelection(T.editor, undefined, { to: "fra_Latn" })), true);
  assert.deepEqual(await ev(() => T.paras()), ["[fra_Latn] Good morning", "This stays."]);
  assert.deepEqual(await ev(() => T.log.translate[0].o), { to: "fra_Latn", from: "eng_Latn" });
  await ev(() => { T.set(["The weather.", "We go."]); T.select(0, 0, 1, 6); });
  await ev(() => T.YL.translateSelection(T.editor, undefined, { to: "fra_Latn", size: "mini" }));
  assert.deepEqual(await ev(() => T.paras()), ["[fra_Latn] The weather.", "[fra_Latn] We go."]);
  await ev(() => { T.set(["Keep this. Thank you."]); T.select(0, 11, 0, 21); });
  await ev(() => T.YL.translateSelection(T.editor, undefined, { to: "deu_Latn", from: "eng_Latn" }));
  assert.deepEqual(await ev(() => T.paras()), ["Keep this. [deu_Latn] Thank you."]);
  await ev(() => { T.set(["Guten Morgen"]); T.caret(0); T.editor.dispatchCommand(T.YL.TRANSLATE_SELECTION_COMMAND, { from: "deu_Latn", to: "eng_Latn" }); });
  await waitFor(() => T.paras()[0] === "[eng_Latn] Guten Morgen");
  assert.equal(await ev(() => T.log.translate.at(-1).o.from), "deu_Latn");
});

test("an edit during a slow translate prevents the overwrite", async () => {
  await ev(() => {
    T.make({ ghostText: false, autocorrect: false }); T.set(["Hello there."]); T.caret(0);
    window.__gate = new Promise((r) => { window.__release = r; });
    window.__done = T.YL.translateSelection(T.editor, undefined, { to: "fra_Latn" });
  });
  await waitFor(() => T.log.translate.length === 1);
  await type(" Edited.");
  await ev(() => window.__release());
  assert.equal(await ev(() => window.__done), false);
  assert.deepEqual(await ev(() => T.paras()), ["Hello there. Edited."]);
});

test("a client without translate(): error to onError, text stays", async () => {
  await ev(() => { T.make({ ghostText: false, autocorrect: false, noTranslate: true }); T.set(["Hello there."]); T.caret(0); });
  assert.equal(await ev(() => T.YL.translateSelection(T.editor, undefined, { to: "fra_Latn" })), false);
  const errs = await ev(() => T.errors);
  assert.equal(errs.length, 1);
  assert.match(errs[0], /translate/);
  assert.deepEqual(await ev(() => T.paras()), ["Hello there."]);
});

test("React: <YellowMistPlugin /> ghost text + Tab, underline, clean state", async () => {
  await ev(() => T.makeReact());
  await ev(() => { T.set(["I saw teh"]); T.caret(0); });
  await type(" dog");
  await waitFor(() => T.ghost() === " zebrafish");
  await waitFor(() => T.marks().length === 1);
  await clean(["zebrafish"]);
  await page.keyboard.press("Tab");
  await waitFor(() => T.paras()[0] === "I saw teh dog zebrafish");
  await ev(() => T.makeReact({ lang: "yor_Latn", ghostText: false }));
  await ev(() => { T.set(["Bawo ni"]); T.caret(0); });
  await type(" teh");
  await waitFor(() => T.marks().length === 1);
  assert.equal(await ev(() => T.log.check.at(-1).lang), "yor_Latn");
  assert.equal(await ev(() => T.ghost()), null);
});

test("cleanup removes the overlay and stops listening", async () => {
  await ev(() => { T.make(); T.set(["teh end"]); T.caret(0); });
  await waitFor(() => T.marks().length === 1);
  await ev(() => T.reset());
  assert.equal(await ev(() => document.querySelectorAll(".ym-layer").length), 0);
});

if (!process.env.SKIP_REAL) {
  test("real yellowmist: translateSelection eng_Latn -> fra_Latn, and suggest", async () => {
    await ev(() => T.loadReal());
    const src = "Good morning, how are you?";
    const want = await page.evaluate((s) => T.ym.translate(s, { from: "eng_Latn", to: "fra_Latn" }), src);
    assert.ok(want && want !== src, `translation: ${want}`);
    await ev((s) => { T.make({ useReal: true, ghostText: false, autocorrect: false }); T.set([s, "This stays."]); T.caret(0, 3); }, src);
    assert.equal(await ev(() => T.YL.translateSelection(T.editor, undefined, { to: "fra_Latn" })), true);
    assert.deepEqual(await ev(() => T.paras()), [want, "This stays."]);
    assert.deepEqual(await ev(() => T.errors), []);
    console.log(`  translation: ${want}`);
    const r = await ev(() => T.ym.suggest("Good morning, how are", "eng_Latn", { eagerness: 0.5 }));
    assert.equal(typeof r.text, "string"); assert.equal(typeof r.source, "string"); assert.equal(typeof r.score, "number");
    console.log(`  suggest: ${JSON.stringify(r)}`);
    if (r.text) {                                         // the plugin shows the same suggestion as ghost text
      await ev(() => { T.make({ useReal: true, autocorrect: false }); T.set(["Good morning, how ar"]); T.caret(0); });
      await type("e");
      await waitFor((t) => T.ghost() === t, r.text, 60000);
    }
  });
}

// run
let passed = 0;
for (const c of cases) {
  let timer;
  try {
    const limit = c.name.startsWith("real") ? 600000 : 30000;
    await Promise.race([c.fn(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error("case timeout")), limit); })]);
    passed++;
    console.log(`OK ${c.name}`);
  } catch (e) {
    console.log(`FAIL ${c.name}\n  ${String(e?.stack ?? e).split("\n").slice(0, 4).join("\n  ")}`);
  } finally { clearTimeout(timer); }
}
await ev(() => T.reset()).catch(() => {});
await browser.close();
server.close();
rmSync(out, { recursive: true, force: true });
console.log(`LEXICAL: ${passed}/${cases.length} passed`);
process.exit(passed === cases.length ? 0 : 1);
