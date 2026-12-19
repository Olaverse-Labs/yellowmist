# Tutorial: a translation server for chat in Node

This tutorial builds a small HTTP server that translates chat messages on your own machine, with no translation
API. It uses Node's built-in `node:http`, `yellowmist` and `onnxruntime-node`, and nothing else.

The server:

- loads the language pairs it serves before answering requests,
- keeps its models under a memory limit,
- answers a wrong language label or an unavailable pair with a 400 and the library's message,
- comes with a smoke test that starts it, sends a request and checks the answer.

The finished project is in
[`examples/node-translation-server`](https://github.com/Olaverse-Labs/yellowmist/tree/main/examples/node-translation-server).

You need Node 18 or later.

## 1. Create the project

```bash
mkdir translation-server && cd translation-server
npm init -y
npm install yellowmist onnxruntime-node
```

`onnxruntime-node` is ONNX Runtime's native build for Node. It is faster than the default `onnxruntime-web`, and
installing it downloads a native library for your platform.

```json title="package.json"
{
  "name": "yellowmist-translation-server",
  "private": true,
  "version": "0.0.0",
  "type": "module",
  "scripts": {
    "start": "node server.mjs",
    "smoke": "node smoke.mjs",
    "typecheck": "tsc --noEmit"
  },
  "engines": {
    "node": ">=18"
  },
  "dependencies": {
    "onnxruntime-node": "^1.20.0",
    "yellowmist": "^0.3.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "typescript": "^5.6.0"
  }
}
```

`"type": "module"` lets the files use `import`. `typescript` and `@types/node` are only for `npm run typecheck`, which
checks the server's code against the `yellowmist` types; leave them out if you like.

## 2. The server

```js title="server.mjs"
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
```

How it works:

- `ym.configure({ ort })` makes every task use `onnxruntime-node`.
- `ym.setMemoryLimit(MEMORY_MB)`: the loaded models may take this much together, counted as the size of their files.
  The process uses several times more ([Phones and small devices](../guides/low-memory.md)). Keep the limit large
  enough for every pair you preload, or they are freed and loaded again under load. The server warns at start-up when
  the preloaded models nearly fill it.
- `preload()` translates `"Hello."` once per pair. That downloads the pair's model (or both models of a pair that
  goes through English) and loads it. It also preloads the source language's punctuation model: chat messages often
  have no punctuation, and `translate` puts it back first so it can split the text into sentences.
- The server listens at once, but `/health` answers 503 until the models are loaded. Point your load balancer's
  health check at it.
- `ym.translate` throws `YellowMistError` for a wrong label (`"eng"` instead of `"eng_Latn"`), an opt-in pair, or a
  pair with no model. Its message says what to do, so the server sends it back with a 400. Anything else is a fault
  of the server (a download or runtime failure): logged, and a 500.
- Messages are translated one after another. Each sentence of a message is translated on its own.

## 3. Run it

```bash
npm start
```

```
listening on http://localhost:8787 (loading eng_Latn>fra_Latn, fra_Latn>eng_Latn)
loaded eng_Latn>fra_Latn in 9120 ms
loaded fra_Latn>eng_Latn in 6480 ms
models in memory: ... MB (limit 1024)
ready
```

The first start downloads the models into `~/.cache/yellowmist` (or `YELLOWMIST_CACHE`). Later starts only load them.

Translate a chat:

```bash
curl -s localhost:8787/translate \
  -H 'content-type: application/json' \
  -d '{"from": "eng_Latn", "to": "fra_Latn", "messages": ["Good morning, how are you?", "see you tomorrow at the station"]}'
```

```json
{"from":"eng_Latn","to":"fra_Latn","translations":["...","..."],"ms":412}
```

One message:

```bash
curl -s localhost:8787/translate -H 'content-type: application/json' \
  -d '{"from": "fra_Latn", "to": "eng_Latn", "text": "On se voit demain ?"}'
```

A wrong label gets a 400 with the library's message:

```bash
curl -s localhost:8787/translate -H 'content-type: application/json' \
  -d '{"from": "eng", "to": "fra_Latn", "text": "hello"}'
```

```json
{"error":"no translation model for eng>fra_Latn; see translatePairs()"}
```

`GET /pairs` lists every built-in pair, and `GET /health` lists the loaded models.

## 4. Choose the pairs

```bash
PAIRS="eng_Latn>spa_Latn,spa_Latn>eng_Latn,eng_Latn>deu_Latn" SIZE=mini MEMORY_MB=512 npm start
```

- `PAIRS`: the pairs to load at start-up. Requests for other pairs still work; their models load on first use.
- `SIZE=mini`: the smaller models (about 36 MB). Only 23 pairs have one; a pair without it fails with
  `no 'mini' model for <pair>; sizes: standard`. `ym.translateSizes(from, to)` tells you which. (A pair through
  English uses mini for each half that has one.)
- An opt-in pair (for example `eng_Latn>hau_Latn`) stops the server at start-up with the reason. Start it with
  `YELLOWMIST_ALLOW_OPT_IN=1` to allow opt-in pairs ([Translation](../translation.md#opt-in-pairs)).

## 5. Check it automatically

`smoke.mjs` starts the server, waits for `/health`, sends two messages and a request with a bad label, prints the
answers and stops the server. It exits with code 1 if a translation is missing, empty or unchanged, or if the bad
label does not get a 400:

```js title="smoke.mjs"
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
```

```bash
npm run smoke
```

## 6. Deploy

- Download the models while building the image, so the server starts without internet access:
  [Offline deployment](../guides/offline.md#node).
- Give the container memory for the models: several times `MEMORY_MB`
  ([Phones and small devices](../guides/low-memory.md#the-limit-counts-file-sizes-not-process-memory)).
- Run one process per CPU core if you need more throughput; each process loads its own copy of the models.
