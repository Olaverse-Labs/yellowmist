// @ts-check
// A small HTTP server that translates chat messages on this machine with YellowMIST (no translation API).
//
//   POST /translate  {"from": "eng_Latn", "to": "fra_Latn", "messages": ["hi", "how are you"]}
//                 -> {"from": "eng_Latn", "to": "fra_Latn", "translations": ["...", "..."], "ms": 85}
//                    ("text": "..." instead of "messages" gives {"translation": "..."})
//   GET  /health     {"ready": true, "loaded": [...]}
//   GET  /pairs      the built-in pairs
//
// Settings (environment):
//   PORT                   default 8787
//   PAIRS                  pairs to load at start-up, default "eng_Latn>fra_Latn,fra_Latn>eng_Latn"
//   SIZE                   "auto" (default), "standard" or "mini"
//   MEMORY_MB              most memory the loaded models may take together, default 1024
//   YELLOWMIST_CACHE       where model files are kept (default ~/.cache/yellowmist)
//   YELLOWMIST_ALLOW_OPT_IN=1  also allow opt-in pairs
import http from "node:http";
import * as ort from "onnxruntime-node";
import * as ym from "yellowmist";

const PORT = Number(process.env.PORT ?? 8787);
const PAIRS = (process.env.PAIRS ?? "eng_Latn>fra_Latn,fra_Latn>eng_Latn").split(",").map((p) => p.trim()).filter(Boolean);
const SIZE = /** @type {"auto" | "standard" | "mini"} */ (process.env.SIZE ?? "auto");
const MEMORY_MB = Number(process.env.MEMORY_MB ?? 1024);
const MAX_BODY = 64 * 1024;          // bytes
const MAX_MESSAGES = 50;
const MAX_CHARS = 2000;              // per message

ym.configure({ ort });               // onnxruntime-node: faster than the default onnxruntime-web
ym.setMemoryLimit(MEMORY_MB);        // the models used longest ago are freed when a new one would go over

let ready = false;

/** A request the client got wrong: answered with 400. */
class BadRequest extends Error {}

/** Load every pair now, so the first real request does not wait for a download. */
async function preload() {
  for (const pair of PAIRS) {
    const [from, to] = pair.split(">");
    const t0 = Date.now();
    await ym.translate("Hello.", { from, to, size: SIZE });   // loads the pair's model (or both models via English)
    try {
      await ym.preload("punct", { lang: from });              // text with no punctuation gets it back first
    } catch (e) {
      if (!(e instanceof ym.YellowMistError)) throw e;        // no punctuation model for this language: skipped
    }
    console.log(`loaded ${pair} in ${Date.now() - t0} ms`);
  }
  const mb = ym.loaded().reduce((s, m) => s + m.mb, 0);
  console.log(`models in memory: ${mb.toFixed(0)} MB (limit ${ym.memoryLimit() ?? "none"})`);
  if (ym.loaded().length && mb > MEMORY_MB * 0.9) console.warn("the preloaded models nearly fill MEMORY_MB: raise it, or they will be freed and loaded again");
}

/** @param {http.IncomingMessage} req */
async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new BadRequest(`body over ${MAX_BODY} bytes`);
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new BadRequest("body is not JSON"); }
}

/** @param {any} body */
async function translateRequest(body) {
  const { from, to, text, messages, size = SIZE } = body ?? {};
  if (typeof from !== "string" || typeof to !== "string") throw new BadRequest('"from" and "to" are required, e.g. "eng_Latn"');
  if (!["auto", "standard", "mini"].includes(size)) throw new BadRequest('"size" must be "auto", "standard" or "mini"');
  const list = typeof text === "string" ? [text] : messages;
  if (!Array.isArray(list) || !list.every((m) => typeof m === "string")) throw new BadRequest('send "text" (a string) or "messages" (an array of strings)');
  if (list.length > MAX_MESSAGES) throw new BadRequest(`at most ${MAX_MESSAGES} messages per request`);
  if (list.some((m) => m.length > MAX_CHARS)) throw new BadRequest(`at most ${MAX_CHARS} characters per message`);
  const t0 = Date.now();
  const out = [];
  for (const m of list) out.push(await ym.translate(m, { from, to, size }));   // a wrong label or pair throws YellowMistError
  const ms = Date.now() - t0;
  return typeof text === "string" ? { from, to, translation: out[0], ms } : { from, to, translations: out, ms };
}

/** @param {http.ServerResponse} res @param {number} status @param {unknown} body */
function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

const server = http.createServer(async (req, res) => {
  try {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (req.method === "GET" && path === "/health") return send(res, ready ? 200 : 503, { ready, loaded: ym.loaded() });
    if (req.method === "GET" && path === "/pairs") return send(res, 200, { pairs: ym.translatePairs() });
    if (req.method === "POST" && path === "/translate") return send(res, 200, await translateRequest(await readJson(req)));
    send(res, 404, { error: "not found" });
  } catch (e) {
    // YellowMistError: a wrong language label, an opt-in pair, no model for the pair. The message says what to do.
    if (e instanceof ym.YellowMistError || e instanceof BadRequest) return send(res, 400, { error: e.message });
    console.error(e);
    send(res, 500, { error: "translation failed" });
  }
});

server.listen(PORT, () => console.log(`listening on http://localhost:${PORT} (loading ${PAIRS.join(", ")})`));
preload().then(
  () => { ready = true; console.log("ready"); },
  (e) => { console.error("preload failed:", e); process.exit(1); },
);

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(0));
