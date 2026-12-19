// End-to-end test of yellowmist-quill in headless Chromium (Playwright).
//
// The page (test/page.js) is bundled with esbuild and served by a small node:http server. Most cases use a fake
// deterministic client; the last two use the real yellowmist package (onnxruntime-web in the browser, models from
// Hugging Face), so they need network access and take a few minutes the first time.
//
// Needs: ../../js built (cd ../../js && npm install && npm run build), then here: npm install,
// npx playwright install --with-deps chromium. Run: npm run test:e2e (builds dist/ first).
// QUILL_E2E_REAL=0 skips the real-model cases. HF_TOKEN is passed to yellowmist if set.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const REAL = process.env.QUILL_E2E_REAL !== "0";

// ---- bundle the page and serve it ------------------------------------------------------------------------------
const bundle = await build({
  entryPoints: [join(root, "test/page.js")], absWorkingDir: root, bundle: true, format: "esm", platform: "browser",
  write: false, logLevel: "warning", nodePaths: [join(root, "node_modules")],
});
const pageJs = bundle.outputFiles[0].contents;
const html = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/quill.snow.css"><link rel="stylesheet" href="/style.css">
<style>body { font: 16px/1.5 sans-serif; margin: 20px; } #host { width: 600px; }</style></head>
<body><div id="host"></div><script type="module" src="/page.js"></script></body></html>`;
const ortDir = join(root, "node_modules/onnxruntime-web/dist");
const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".wasm": "application/wasm", ".css": "text/css", ".map": "application/json" };

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  const send = (body, type) => { res.writeHead(200, { "content-type": type }); res.end(body); };
  try {
    if (path === "/") return send(html, "text/html");
    if (path === "/page.js") return send(pageJs, "text/javascript");
    if (path === "/style.css") return send(await readFile(join(root, "style.css")), "text/css");
    if (path === "/quill.snow.css") return send(await readFile(join(root, "node_modules/quill/dist/quill.snow.css")), "text/css");
    if (path.startsWith("/ort/")) {
      const file = normalize(join(ortDir, path.slice(5)));
      if (!file.startsWith(ortDir + sep)) throw new Error("outside");
      return send(await readFile(file), types[extname(file)] ?? "application/octet-stream");
    }
  } catch { /* fall through to 404 */ }
  res.writeHead(404); res.end();
});
await new Promise(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ headless: true, args: process.getuid?.() === 0 ? ["--no-sandbox"] : [] });
const page = await browser.newPage();
page.on("pageerror", e => console.log(`  [page error] ${e.message}`));
if (process.env.DEBUG) page.on("console", m => console.log(`  [console.${m.type()}] ${m.text()}`));
await page.goto(base + "/");
await page.waitForFunction(() => window.__ready === true);

// ---- helpers ---------------------------------------------------------------------------------------------------
const ev = (fn, arg) => page.evaluate(fn, arg);
const until = (fn, arg, timeout = 5000) => page.waitForFunction(fn, arg, { timeout, polling: 30 });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const make = o => ev(o => window.T.make(o), o);
const text = () => ev(() => window.T.text());
const ghost = () => ev(() => window.T.ghost());
const underlines = () => ev(() => window.T.underlines());
const typeInEditor = async s => { await page.click("#host .ql-editor"); await page.keyboard.press("End"); await page.keyboard.type(s); };

const cases = [];
const test = (name, fn, timeout = 20000) => cases.push({ name, fn, timeout });

// ---- fake client -----------------------------------------------------------------------------------------------
test("ghost text appears at the end of the line", async () => {
  await make({ autocorrect: false });
  await typeInEditor("hello");
  await until(() => window.T.ghost()?.text === " world");
  const [g, c] = await ev(() => [window.T.ghost(), window.T.caret()]);
  assert.ok(Math.abs(g.left - c.left) < 3, `ghost at x=${g.left}, caret at x=${c.left}`);
  assert.ok(Math.abs(g.top - c.top) < 4, `ghost at y=${g.top}, caret at y=${c.top}`);
  const call = await ev(() => window.T.calls.find(c => c[0] === "suggest" && c[1] === "hello"));
  assert.deepEqual(call, ["suggest", "hello", "eng_Latn", { eagerness: 0.5 }]);
});

test("no ghost text in the middle of a line", async () => {
  await make({ autocorrect: false, text: "hello there" });
  await ev(() => { window.T.quill.setSelection(2, 0, "user"); window.T.calls.length = 0; });
  await sleep(400);
  assert.equal(await ghost(), null);
  assert.equal(await ev(() => window.T.calls.filter(c => c[0] === "suggest").length), 0);
});

test("Tab inserts the ghost text", async () => {
  await make({ autocorrect: false });
  await typeInEditor("hello");
  await until(() => window.T.ghost()?.text === " world");
  await page.keyboard.press("Tab");
  assert.equal(await text(), "hello world\n");
  assert.equal((await ev(() => window.T.quill.getSelection())).index, 11);
});

test("Escape dismisses the ghost text; Tab then works as usual", async () => {
  await make({ autocorrect: false });
  await typeInEditor("hello");
  await until(() => window.T.ghost()?.text === " world");
  await page.keyboard.press("Escape");
  assert.equal(await ghost(), null);
  await sleep(300);
  assert.equal(await ghost(), null);
  assert.equal(await text(), "hello\n");
  await page.keyboard.press("Tab");
  assert.equal(await text(), "hello\t\n");
});

test("typing clears the ghost text", async () => {
  await make({ autocorrect: false, suggestDelay: 1000 });
  await typeInEditor("hello");
  await until(() => window.T.ghost()?.text === " world", null, 5000);
  await page.keyboard.type("x");
  assert.equal(await ghost(), null);
  assert.equal(await text(), "hellox\n");
});

test("a stale suggestion is dropped", async () => {
  await make({ client: "slowSuggest", autocorrect: false });
  await typeInEditor("hello");
  await until(() => window.T.calls.some(c => c[0] === "suggest"));
  await ev(() => window.T.quill.setSelection(1, 0, "user"));       // the caret moves while the model runs
  await sleep(700);
  assert.equal(await ghost(), null);
  await ev(() => window.T.quill.setSelection(5, 0, "user"));
  await until(() => window.T.ghost()?.text === " world");
});

test("getContents / getSemanticHTML never hold ghost text or underlines", async () => {
  await make({ text: "I recieve teh book" });
  await until(() => window.T.ghost()?.text === " world" && window.T.underlines().length === 2);
  const [contents, semantic, inner, plain] = await ev(() => [window.T.contents(), window.T.html(), window.T.rootHTML(), window.T.text()]);
  assert.equal(contents, JSON.stringify({ ops: [{ insert: "I recieve teh book\n" }] }));
  for (const s of [contents, semantic, inner, plain]) {
    assert.ok(!s.includes("world"), `ghost text leaked: ${s}`);
    assert.ok(!/ym-|wavy/.test(s), `underline markup leaked: ${s}`);
  }
  assert.equal(await ev(() => window.T.quill.root.querySelectorAll(".ym-ghost, .ym-mend, .ym-layer").length), 0);
});

test("an underline appears under each fix", async () => {
  await make({ ghostText: false, text: "I recieve teh book" });
  await until(() => window.T.underlines().length === 2);
  const u = await underlines();
  assert.deepEqual(u.map(x => x.cls), ["ym-mend ym-spelling", "ym-mend ym-spelling"]);
  assert.deepEqual(u.map(x => x.title).sort(), ["spelling: receive", "spelling: the"]);
  const w = await ev(() => window.T.wordRect("teh"));
  const t = u.find(x => x.title === "spelling: the");
  assert.ok(Math.abs(t.left - w.left) < 2 && Math.abs(t.right - w.right) < 2, `underline ${t.left}-${t.right}, word ${w.left}-${w.right}`);
  assert.ok(Math.abs(t.bottom - w.bottom) < 3, `underline bottom ${t.bottom}, word bottom ${w.bottom}`);
  const fixes = await ev(() => window.T.ym.getFixes());
  assert.deepEqual(fixes, [
    { from: 2, to: 9, before: "recieve", after: "receive", kind: "spelling" },
    { from: 10, to: 13, before: "teh", after: "the", kind: "spelling" },
  ]);
});

test("acceptFix makes one fix (keeping bold), applyCorrections the rest", async () => {
  await make({ ghostText: false, text: "I recieve teh book" });
  await ev(() => window.T.quill.formatText(10, 3, "bold", true, "user"));
  await until(() => window.T.underlines().length === 2);
  const [ok, state] = await ev(() => {
    const T = window.T, fixes = T.ym.getFixes(), fix = fixes.find(f => f.before === "teh");
    const state = { fixes, fix, at: fix && JSON.stringify(T.quill.getContents(fix.from, fix.to - fix.from)), contents: T.contents() };
    return [T.ym.acceptFix(fix), state];
  });
  assert.equal(ok, true, `acceptFix returned ${ok}: ${JSON.stringify(state)}`);
  assert.equal(await text(), "I recieve the book\n");
  const [bold, delta] = await ev(() => [window.T.quill.getFormat(10, 3).bold === true, JSON.stringify(window.T.quill.getContents())]);
  assert.ok(bold, `"the" should still be bold: ${delta}`);
  assert.equal((await underlines()).length, 1);
  assert.equal(await ev(() => window.T.ym.applyCorrections()), 1);
  assert.equal(await text(), "I receive the book\n");
  assert.equal((await underlines()).length, 0);
});

test("underlines follow edits before them", async () => {
  await make({ ghostText: false, text: "I recieve teh book" });
  await until(() => window.T.underlines().length === 2);
  const before = await underlines();
  const [fixes, after] = await ev(() => {
    window.T.quill.insertText(0, "Well, ", "user");
    return [window.T.ym.getFixes(), window.T.underlines()];
  });
  assert.deepEqual(fixes.map(f => [f.from, f.to]), [[8, 15], [16, 19]]);
  assert.ok(after[1].left > before[1].left + 10, "the underline moved with its word");
});

test("ignoreFix removes the word's underlines", async () => {
  await make({ ghostText: false, text: "teh cat and teh dog" });
  await until(() => window.T.underlines().length === 2);
  await ev(() => window.T.ym.ignoreFix(window.T.ym.getFixes()[0]));
  assert.equal((await underlines()).length, 0);
  assert.ok(await ev(() => window.T.calls.some(c => c[0] === "ignore" && c[1] === "teh" && c[2] === "eng_Latn")));
  await sleep(300);
  assert.equal((await underlines()).length, 0);
});

test("hover shows the fix; a click calls onFixClick", async () => {
  await make({ ghostText: false, text: "I recieve teh book" });
  await until(() => window.T.underlines().length === 2);
  const u = (await underlines()).find(x => x.title === "spelling: the");
  await page.mouse.move(u.x, u.y);
  await until(() => window.T.tip() === "spelling: the");
  await page.mouse.click(u.x, u.y);
  const clicks = await ev(() => window.T.clicks);
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].fix.before, "teh");
  assert.ok(Math.abs(clicks[0].rect.left - u.left) < 1);
});

test("restorePunctuation replaces the current line and keeps its format", async () => {
  await make({ ghostText: false, autocorrect: false, text: "hello there\nsecond line" });
  await ev(() => { window.T.quill.formatLine(0, 1, "header", 1, "user"); window.T.quill.setSelection(3, 0, "user"); });
  assert.equal(await ev(() => window.T.ym.restorePunctuation()), true);
  assert.equal(await text(), "Hello there.\nsecond line\n");
  const ops = JSON.parse(await ev(() => window.T.contents())).ops;
  assert.deepEqual(ops[1], { insert: "\n", attributes: { header: 1 } });
  // a selection over two lines: each line on its own
  await make({ ghostText: false, autocorrect: false, text: "one\ntwo" });
  await ev(() => window.T.quill.setSelection(0, window.T.quill.getLength() - 1, "user"));
  assert.equal(await ev(() => window.T.ym.restorePunctuation()), true);
  assert.equal(await text(), "One.\nTwo.\n");
});

test("translateSelection replaces the line, each line on its own", async () => {
  await make({ ghostText: false, autocorrect: false, text: "good morning\nstays" });
  await ev(() => window.T.quill.setSelection(2, 0, "user"));
  assert.equal(await ev(() => window.T.ym.translateSelection({ to: "fra_Latn" })), true);
  assert.equal(await text(), "[fra_Latn] good morning\nstays\n");
  assert.deepEqual(await ev(() => window.T.calls.find(c => c[0] === "translate")),
    ["translate", "good morning", { to: "fra_Latn", from: "eng_Latn" }]);
  await ev(() => window.T.quill.setSelection(0, window.T.quill.getLength() - 1, "user"));
  assert.equal(await ev(() => window.T.ym.translateSelection({ to: "deu_Latn", from: "fra_Latn", size: "mini" })), true);
  assert.equal(await text(), "[deu_Latn] [fra_Latn] good morning\n[deu_Latn] stays\n");
  const last = await ev(() => window.T.calls.filter(c => c[0] === "translate").pop());
  assert.deepEqual(last[2], { to: "deu_Latn", from: "fra_Latn", size: "mini" });
});

test("an edit during a slow translation prevents the overwrite", async () => {
  await make({ client: "slow", ghostText: false, autocorrect: false, text: "Hello there." });
  await ev(() => {
    window.T.quill.setSelection(2, 0, "user");
    window.T.done = undefined;
    window.T.ym.translateSelection({ to: "fra_Latn" }).then(r => { window.T.done = r; });
  });
  await until(() => window.T.pending.length === 1);
  await ev(() => window.T.quill.insertText(12, " Edited.", "user"));
  await ev(() => window.T.release());
  await until(() => window.T.done !== undefined);
  assert.equal(await ev(() => window.T.done), false);
  assert.equal(await text(), "Hello there. Edited.\n");
});

test("a client without translate() reports to onError", async () => {
  await make({ client: "noTranslate", ghostText: false, autocorrect: false, text: "Hello there." });
  await ev(() => window.T.quill.setSelection(2, 0, "user"));
  assert.equal(await ev(() => window.T.ym.translateSelection({ to: "fra_Latn" })), false);
  const errors = await ev(() => window.T.errors);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /translate/);
  assert.equal(await text(), "Hello there.\n");
});

test("destroy removes the overlay and the key bindings", async () => {
  await make({ autocorrect: false });
  const [n0, n1, layers] = await ev(() => {
    const n0 = window.T.quill.keyboard.bindings.Tab.length;
    window.T.ym.destroy();
    return [n0, window.T.quill.keyboard.bindings.Tab.length, document.querySelectorAll("#host .ym-layer").length];
  });
  assert.equal(n1, n0 - 1);
  assert.equal(layers, 0);
  await typeInEditor("hello");
  await sleep(300);
  assert.equal(await ghost(), null);
});

// ---- the real yellowmist package -------------------------------------------------------------------------------
if (REAL) {
  test("real yellowmist: translateSelection eng_Latn -> fra_Latn", async () => {
    await ev(t => window.T.setupReal(t), process.env.HF_TOKEN ?? "");
    const src = "Good morning, how are you?";
    await make({ client: "real", ghostText: false, autocorrect: false, text: src + "\nThis stays." });
    await ev(() => window.T.quill.setSelection(3, 0, "user"));
    const want = await ev(s => window.T.ymTranslate(s, "eng_Latn", "fra_Latn"), src);
    assert.ok(want && want !== src, `translation: ${want}`);
    assert.equal(await ev(() => window.T.ym.translateSelection({ to: "fra_Latn" })), true, `errors: ${await ev(() => window.T.errors)}`);
    assert.equal(await text(), `${want}\nThis stays.\n`);
    console.log(`  ${src} -> ${want}`);
  }, 15 * 60 * 1000);

  test("real yellowmist: suggest and ghost text", async () => {
    await ev(t => window.T.setupReal(t), process.env.HF_TOKEN ?? "");
    const prompt = "Thank you very";
    const s = await ev(p => window.T.ymSuggest(p, "eng_Latn", { eagerness: 0.5 }), prompt);
    assert.equal(typeof s.text, "string");
    console.log(`  suggest(${JSON.stringify(prompt)}) -> ${JSON.stringify(s)}`);
    await make({ client: "real", autocorrect: false });
    await typeInEditor(prompt);
    assert.ok(s.text, `no suggestion for ${JSON.stringify(prompt)}: the ghost-text path would not be exercised`);
    await until(t => window.T.ghost()?.text === t, s.text, 120000);
    assert.deepEqual(await ev(() => window.T.errors), []);
    assert.equal(await text(), prompt + "\n");
  }, 15 * 60 * 1000);
}

// ---- run -------------------------------------------------------------------------------------------------------
let passed = 0;
for (const c of cases) {
  let timer;
  try {
    await Promise.race([c.fn(), new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timeout after ${c.timeout} ms`)), c.timeout); })]);
    passed++;
    console.log(`OK ${c.name}`);
  } catch (e) {
    console.log(`FAIL ${c.name}: ${e?.message ?? e}`);
  } finally { clearTimeout(timer); }
}
await ev(() => window.T.destroy()).catch(() => {});
await browser.close();
server.close();
console.log(`QUILL: ${passed}/${cases.length} passed`);
process.exit(passed === cases.length ? 0 : 1);
