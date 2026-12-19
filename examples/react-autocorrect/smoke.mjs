// End-to-end check of the built app: serve dist/ with `vite preview`, open it in headless Chromium, type a sentence
// with typos and wait until a fix is listed, then press "Fix all" and check the text changed.
//
// Needs: `npm install`, `npm run build`, `npx playwright install --with-deps chromium`, and internet access (the
// model downloads from huggingface.co on the first run). Exits non-zero on failure.
//
//   npm run build && npm run smoke
import { spawn } from "node:child_process";
import { chromium } from "playwright";

const PORT = Number(process.env.PORT ?? 4179);
const URL_ = `http://127.0.0.1:${PORT}/`;
const TEXT = process.env.SMOKE_TEXT ?? "I recieve teh letter yesterday";
const LOAD_MS = 10 * 60_000; // first model download

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
  { stdio: ["ignore", "inherit", "inherit"] });
let serverExited = false;
server.on("exit", () => { serverExited = true; });

let browser;
let code = 0;
try {
  for (let i = 0; ; i++) {                       // wait for the preview server
    if (serverExited) throw new Error("vite preview exited (did you run npm run build?)");
    try { if ((await fetch(URL_)).ok) break; } catch { /* not up yet */ }
    if (i > 60) throw new Error("vite preview did not start");
    await sleep(500);
  }

  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on("console", (m) => console.log(`[page ${m.type()}] ${m.text()}`));
  page.on("pageerror", (e) => console.log(`[page error] ${e.message}`));
  await page.goto(URL_);

  const status = page.locator(".status");
  await page.waitForFunction(() => {
    const s = document.querySelector(".status")?.getAttribute("data-status");
    return s === "ready" || s === "error";
  }, null, { timeout: LOAD_MS });
  if ((await status.getAttribute("data-status")) !== "ready") throw new Error(await status.innerText());
  console.log("model loaded");

  await page.locator("textarea").fill(TEXT);
  await page.locator("li.fix").first().waitFor({ timeout: 120_000 });
  const fixes = await page.locator("li.fix").allInnerTexts();
  console.log("fixes:\n  " + fixes.join("\n  "));
  const marks = await page.locator(".backdrop mark").count();
  if (marks !== fixes.length) throw new Error(`${fixes.length} fixes listed but ${marks} underlined`);

  await page.getByTestId("fix-all").click();
  await page.waitForFunction((t) => document.querySelector("textarea")?.value !== t, TEXT, { timeout: 30_000 });
  const fixed = await page.locator("textarea").inputValue();
  console.log(`before: ${TEXT}\nafter:  ${fixed}`);
  console.log("smoke ok");
} catch (e) {
  console.error("smoke failed:", e?.message ?? e);
  code = 1;
} finally {
  await browser?.close();
  server.kill("SIGTERM");
}
process.exit(code);
