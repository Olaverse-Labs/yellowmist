// Box check of the built playground (dist/): serve it, open it in headless Chromium, load the English example,
// translate it into French with the Translate button, and check a suggestion still appears. Needs playwright.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { chromium } from "playwright";

const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".md": "text/plain" };
const server = createServer(async (req, res) => {
  const f = join("dist", decodeURIComponent(new URL(req.url, "http://x").pathname).replace(/\/$/, "/index.html"));
  try { res.writeHead(200, { "content-type": types[extname(f)] ?? "application/octet-stream" }); res.end(await readFile(f)); }
  catch { res.writeHead(404); res.end(); }
}).listen(4180, "127.0.0.1");

const browser = await chromium.launch({ args: process.getuid?.() === 0 ? ["--no-sandbox"] : [] });
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("page error:", e.message));
let code = 0;
const until = async (f, ms, what) => { const t0 = Date.now(); while (!(await page.evaluate(f))) { if (Date.now() - t0 > ms) throw new Error("timed out: " + what); await page.waitForTimeout(500); } };
try {
  await page.goto("http://127.0.0.1:4180/");
  await until(() => document.getElementById("status").textContent.startsWith("Ready"), 120000, "page ready");
  await until(() => document.getElementById("target").options.length > 1, 30000, "translation targets for Yoruba (opt-in)");
  console.log("OK page ready; Yoruba targets:", await page.evaluate(() => [...document.getElementById("target").options].slice(0, 3).map((o) => o.textContent).join(" | ")));
  await page.selectOption("#lang", "eng_Latn");
  await until(() => document.getElementById("target").options.length > 1, 30000, "translation targets for English");
  console.log("OK", await page.evaluate(() => document.getElementById("target").options.length), "targets for English");
  await page.click("#example");                                   // the English translation sample
  const before = await page.evaluate(() => document.querySelector(".ProseMirror").innerText.trim());
  await page.selectOption("#target", "fra_Latn");
  await page.click("#translate");
  await until(() => !/Good morning/.test(document.querySelector(".ProseMirror").innerText), 600000, "translation");
  const after = await page.evaluate(() => document.querySelector(".ProseMirror").innerText.trim());
  console.log("OK translated:", before, "->", after);
  if (!/bonjour|matin|marché/i.test(after)) throw new Error("does not look French: " + after);
  console.log("OK status:", await page.evaluate(() => document.getElementById("status").textContent));
  // a suggestion still works after translating: type English at the end of a new paragraph
  await page.selectOption("#lang", "eng_Latn");
  await page.click(".ProseMirror"); await page.keyboard.press("Control+End"); await page.keyboard.press("Enter");
  await page.keyboard.type("Thank you very", { delay: 30 });
  await until(() => !!document.querySelector(".ym-ghost")?.textContent.trim(), 300000, "ghost text");
  console.log("OK ghost text:", await page.evaluate(() => document.querySelector(".ym-ghost").textContent));
  console.log("PLAYGROUND: ok");
} catch (e) { console.log("FAIL", e.message); console.log("status:", await page.evaluate(() => document.getElementById("status")?.textContent)); code = 1; }
await browser.close(); server.close(); process.exit(code);
