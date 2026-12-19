// Start the server, wait until its models are loaded, send one translation request and one bad request, print the
// answers and stop. Exits non-zero on failure. Needs internet access the first time (models download from
// huggingface.co into YELLOWMIST_CACHE, default ~/.cache/yellowmist).
//
//   npm install && npm run smoke
import { spawn } from "node:child_process";

const PORT = process.env.PORT ?? "18787";
const BASE = `http://127.0.0.1:${PORT}`;
const LOAD_MS = 15 * 60_000;    // first download of the models
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ["server.mjs"], { env: { ...process.env, PORT }, stdio: ["ignore", "inherit", "inherit"] });
let exited = null;
server.on("exit", (c) => { exited = c ?? -1; });

async function post(body) {
  const r = await fetch(`${BASE}/translate`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json() };
}

let code = 0;
try {
  const deadline = Date.now() + LOAD_MS;
  for (;;) {
    if (exited !== null) throw new Error(`the server exited (code ${exited})`);
    if (Date.now() > deadline) throw new Error("the server was not ready in time");
    try { if ((await fetch(`${BASE}/health`)).ok) break; } catch { /* not listening yet */ }
    await sleep(1000);
  }

  const messages = ["Good morning, how are you?", "see you tomorrow at the station i will bring the tickets"];
  const ok = await post({ from: "eng_Latn", to: "fra_Latn", messages });
  console.log(JSON.stringify(ok, null, 2));
  if (ok.status !== 200) throw new Error(`expected 200, got ${ok.status}`);
  const t = ok.body.translations;
  if (!Array.isArray(t) || t.length !== messages.length || t.some((x, i) => typeof x !== "string" || !x.trim() || x === messages[i])) {
    throw new Error("translations missing, empty or unchanged");
  }

  const bad = await post({ from: "eng", to: "fra_Latn", text: "hello" });
  console.log(JSON.stringify(bad));
  if (bad.status !== 400 || typeof bad.body.error !== "string") throw new Error(`expected 400 with an error for a bad label, got ${bad.status}`);
  console.log("smoke ok");
} catch (e) {
  console.error("smoke failed:", e?.message ?? e);
  code = 1;
} finally {
  server.kill("SIGTERM");
}
process.exit(code);
