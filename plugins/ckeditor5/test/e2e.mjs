// End-to-end test of yellowmist-ckeditor5 in headless Chromium (Playwright): a ClassicEditor with Essentials,
// Paragraph and YellowMist, first with a fake deterministic client, then with the real yellowmist package
// (onnxruntime-web; models download from Hugging Face).
//
// Needs: npm run build in ../../js and here, npm install here, npx playwright install --with-deps chromium.
// Run: npm run test:e2e   (YM_SKIP_REAL=1 skips the real-model case; HF_TOKEN is passed on if set)
import { build } from "esbuild";
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const out = join(here, ".build");
await mkdir(out, { recursive: true });

// 1. bundle the page
await build({
  entryPoints: [join(here, "page.js")], bundle: true, format: "esm", platform: "browser", target: "es2022",
  outfile: join(out, "bundle.js"), logLevel: "warning",
});
await writeFile(join(out, "index.html"), `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/ckeditor5.css"><link rel="stylesheet" href="/style.css"></head>
<body><div id="host"></div><script type="module" src="/bundle.js"></script></body></html>`);

// 2. serve it
const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
                ".wasm": "application/wasm", ".map": "application/json" };
const routes = [
  ["/ort/", join(pkg, "node_modules/onnxruntime-web/dist")],
  ["/ckeditor5.css", join(pkg, "node_modules/ckeditor5/dist/ckeditor5.css")],
  ["/style.css", join(pkg, "style.css")],
  ["/", out],
];
const server = createServer(async (req, res) => {
  const url = decodeURIComponent(new URL(req.url, "http://x").pathname);
  for (const [prefix, base] of routes) {
    if (!url.startsWith(prefix)) continue;
    const rest = url.slice(prefix.length);
    const file = prefix.endsWith("/") ? normalize(join(base, rest || "index.html")) : base;
    if (!file.startsWith(base)) break;
    try {
      const body = await readFile(file);
      res.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" });
      res.end(body);
    } catch { res.writeHead(404); res.end(); }
    return;
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/`;

// 3. the browser
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text()); });
if (process.env.HF_TOKEN) await page.addInitScript((t) => { window.HF_TOKEN = t; }, process.env.HF_TOKEN);
await page.goto(base);
await page.waitForFunction(() => window.ready === true, null, { timeout: 60000 });

const T = (fn, arg) => page.evaluate(fn, arg);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, arg, ms = 5000) {
  const t0 = Date.now();
  for (;;) {
    const v = await page.evaluate(fn, arg);
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error("timed out waiting for " + fn.toString());
    await sleep(50);
  }
}
const clean = async () => {
  const d = await T(() => window.T.data());
  assert.ok(!/ym-|data-ym|world/.test(d), "getData() has YellowMIST markup or ghost text: " + d);
  return d;
};

let passed = 0, total = 0;
async function test(name, fn) {
  total++;
  try { await fn(); passed++; console.log(`OK ${name}`); }
  catch (e) { console.log(`FAIL ${name}: ${e?.stack ?? e}`); if (pageErrors.length) console.log("  page errors:", pageErrors.splice(0)); }
}

// ---- fake client ---------------------------------------------------------------------------------------------

await test("ghost text appears at the end of a block, not in getData()", async () => {
  await T(() => window.T.make("<p>Hello</p>", { autocorrect: false }));
  await T(() => window.T.caret(0, "end"));
  await until(() => window.T.ghostDom()[0] === " world");
  assert.equal(await T(() => window.T.ghost()), " world");
  assert.match(await T(() => window.T.domHtml()), /ym-ghost/);
  assert.equal(await clean(), "<p>Hello</p>");
});

await test("Tab inserts the ghost text", async () => {
  await page.keyboard.press("Tab");
  assert.equal(await T(() => window.T.data()), "<p>Hello world</p>");
  assert.ok(await T(() => document.activeElement?.classList.contains("ck-editor__editable")), "focus left the editor");
});

await test("Escape clears the ghost text", async () => {
  await until(() => window.T.ghostDom().length === 1);
  await page.keyboard.press("Escape");
  assert.deepEqual(await T(() => window.T.ghostDom()), []);
  await sleep(300);
  assert.deepEqual(await T(() => window.T.ghostDom()), []);
  assert.equal(await T(() => window.T.data()), "<p>Hello world</p>");
});

await test("no ghost text when the caret is not at the end of the block", async () => {
  await T(() => window.T.make("<p>Hello there</p>", { autocorrect: false }));
  await T(() => window.T.caret(0, 2));
  await sleep(400);
  assert.deepEqual(await T(() => window.T.ghostDom()), []);
});

await test("typing clears the ghost text", async () => {
  await T(() => window.T.make("<p>Hello</p>", { autocorrect: false, suggestDelay: 500 }));
  await T(() => window.T.caret(0, "end"));
  await until(() => window.T.ghostDom().length === 1);
  await page.keyboard.type("x");
  assert.deepEqual(await T(() => window.T.ghostDom()), []);
  assert.equal(await T(() => window.T.data()), "<p>Hellox</p>");
});

await test("an underline appears for a fix, not in getData()", async () => {
  await T(() => window.T.make("<p>I saw teh cat</p>", { ghostText: false }));
  await T(() => window.T.caret(0, "end"));
  await T(() => window.T.insert("."));
  await until(() => window.T.mendDom().length === 1);
  const [u] = await T(() => window.T.mendDom());
  assert.equal(u.text, "teh");
  assert.match(u.cls, /\bym-mend\b/);
  assert.match(u.cls, /\bym-spelling\b/);
  assert.equal(u.title, "spelling: the");
  assert.equal(await clean(), "<p>I saw teh cat.</p>");
});

await test("clicking an underline calls onFixClick", async () => {
  await page.click("#host .ym-mend");
  const clicks = await T(() => window.T.log.clicks);
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].before, "teh");
  assert.equal(clicks[0].after, "the");
  assert.ok(clicks[0].rect.right > clicks[0].rect.left, "empty rect");
});

await test("acceptFix applies a fix", async () => {
  assert.equal(await T(() => window.T.acceptFirst()), true);
  assert.equal(await T(() => window.T.data()), "<p>I saw the cat.</p>");
  assert.deepEqual(await T(() => window.T.mendDom()), []);
});

await test("yellowmistApplyCorrections applies every fix in one undo step", async () => {
  await T(() => window.T.make("<p>teh cafe and teh dog</p>", { ghostText: false }));
  await T(() => window.T.caret(0, "end"));
  await T(() => window.T.insert("!"));
  await until(() => window.T.fixes().length === 3);
  const kinds = (await T(() => window.T.mendDom())).map((u) => u.cls);
  assert.ok(kinds.some((c) => /ym-accents/.test(c)), "no ym-accents underline");
  assert.equal(await T(() => window.T.exec("yellowmistApplyCorrections")), 3);
  assert.equal(await T(() => window.T.data()), "<p>the café and the dog!</p>");
  assert.deepEqual(await T(() => window.T.mendDom()), []);
  await T(() => window.T.exec("undo"));
  assert.equal(await T(() => window.T.data()), "<p>teh cafe and teh dog!</p>");
});

await test("ignoreFix removes the underlines of that word", async () => {
  await T(() => window.T.make("<p>teh and teh</p>", { ghostText: false }));
  await T(() => window.T.caret(0, "end"));
  await T(() => window.T.insert("."));
  await until(() => window.T.mendDom().length === 2);
  await T(() => window.T.ignoreFirst());
  assert.deepEqual(await T(() => window.T.fixes()), []);
  assert.deepEqual(await T(() => window.T.mendDom()), []);
  assert.deepEqual((await T(() => window.T.log.ignored)).at(-1), ["teh", "eng_Latn"]);
  assert.equal(await T(() => window.T.data()), "<p>teh and teh.</p>");
});

await test("an edit inside an underlined word removes its underline", async () => {
  await T(() => window.T.make("<p>I saw teh cat</p>", { ghostText: false }));
  await T(() => window.T.caret(0, "end"));
  await T(() => window.T.insert("."));
  await until(() => window.T.mendDom().length === 1);
  await T(() => window.editor.model.change((w) => w.insertText("x", window.editor.model.document.getRoot().getChild(0), 7)));
  assert.deepEqual(await T(() => window.T.fixes()), []);
});

await test("yellowmistRestorePunctuation replaces the current block", async () => {
  await T(() => window.T.make("<p>hello there</p><p>keep me</p>", { ghostText: false, autocorrect: false }));
  await T(() => window.T.caret(0, 3));
  assert.equal(await T(() => window.T.exec("yellowmistRestorePunctuation")), true);
  assert.equal(await T(() => window.T.data()), "<p>Hello there.</p><p>keep me</p>");
});

await test("yellowmistTranslate replaces the current block", async () => {
  await T(() => window.T.make("<p>Good morning</p><p>Stay</p>", { ghostText: false, autocorrect: false }));
  await T(() => window.T.caret(0, 2));
  assert.equal(await T(() => window.T.exec("yellowmistTranslate", { to: "fra_Latn" })), true);
  assert.deepEqual(await T(() => window.T.texts()), ["[eng_Latn>fra_Latn] Good morning", "Stay"]);
});

await test("yellowmistTranslate with from", async () => {
  await T(() => window.T.make("<p>Guten Morgen</p>", { ghostText: false, autocorrect: false }));
  await T(() => window.T.caret(0, 2));
  await T(() => window.T.exec("yellowmistTranslate", { from: "deu_Latn", to: "eng_Latn" }));
  assert.deepEqual(await T(() => window.T.texts()), ["[deu_Latn>eng_Latn] Guten Morgen"]);
});

await test("yellowmistTranslate over two blocks, each on its own; one undo reverts it", async () => {
  await T(() => window.T.make("<p>One</p><p>Two <strong>bold</strong></p>", { ghostText: false, autocorrect: false }));
  await T(() => window.T.selectAll());
  assert.equal(await T(() => window.T.exec("yellowmistTranslate", { to: "fra_Latn" })), true);
  assert.deepEqual(await T(() => window.T.texts()), ["[eng_Latn>fra_Latn] One", "[eng_Latn>fra_Latn] Two bold"]);
  await T(() => window.T.exec("undo"));
  assert.equal(await T(() => window.T.data()), "<p>One</p><p>Two <strong>bold</strong></p>");
});

await test("an edit during a slow translation prevents the overwrite", async () => {
  await T(() => window.T.make("<p>Hello there.</p>", { ghostText: false, autocorrect: false }));
  const before = await T(() => window.T.translateStarted());
  await T(() => window.T.holdTranslate());
  await T(() => window.T.caret(0, 2));
  await T(() => window.T.start("yellowmistTranslate", { to: "fra_Latn" }));
  await until((n) => window.T.translateStarted() > n, before);
  await T(() => window.T.insert(" Edited."));
  await T(() => window.T.releaseTranslate());
  assert.equal(await T(() => window.T.finish()), false);
  assert.deepEqual(await T(() => window.T.texts()), ["Hello there. Edited."]);
});

await test("a client without translate() sends the error to onError", async () => {
  await T(() => window.T.make("<p>Hello there.</p>", { ghostText: false, autocorrect: false }, "notranslate"));
  await T(() => window.T.caret(0, 2));
  assert.equal(await T(() => window.T.exec("yellowmistTranslate", { to: "fra_Latn" })), false);
  const errors = await T(() => window.T.log.errors);
  assert.match(errors[0] ?? "", /translate/);
  assert.deepEqual(await T(() => window.T.texts()), ["Hello there."]);
});

// ---- the real yellowmist package -----------------------------------------------------------------------------

if (process.env.YM_SKIP_REAL) console.log("SKIP real yellowmist case (YM_SKIP_REAL)");
else await test("real yellowmist: translate eng_Latn->fra_Latn and suggest", async () => {
  const text = "Good morning, how are you?";
  await T((t) => window.T.make(`<p>${t}</p><p>This stays.</p>`, { ghostText: false, autocorrect: false }, "real"), text);
  const want = await T((t) => window.T.ym.translate(t, { from: "eng_Latn", to: "fra_Latn" }), text);
  assert.ok(want && want !== text, "empty translation");
  await T(() => window.T.caret(0, 3));
  assert.equal(await T(() => window.T.exec("yellowmistTranslate", { to: "fra_Latn" })), true);
  assert.deepEqual(await T(() => window.T.texts()), [want, "This stays."]);
  assert.deepEqual(await T(() => window.T.log.errors), []);
  console.log(`  translation: ${want}`);

  const r = await T(() => window.T.ym.suggest("Thank you very", "eng_Latn"));
  assert.equal(typeof r?.text, "string");
  console.log(`  suggest: ${JSON.stringify(r)}`);
  if (r.text) {
    await T(() => window.T.make("<p>Thank you very</p>", { autocorrect: false }, "real"));
    await T(() => window.T.caret(0, "end"));
    await until((t) => window.T.ghost() === t, r.text, 300000);
    assert.equal(await T(() => window.T.data()), "<p>Thank you very</p>");
    console.log(`  ghost text: ${JSON.stringify(r.text)}`);
  }
});

console.log(`CKEDITOR5: ${passed}/${total} passed`);
await browser.close();
server.close();
process.exit(passed === total ? 0 : 1);
