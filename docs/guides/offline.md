# Offline deployment

YellowMIST models download from the Hugging Face Hub the first time they are used, then run from a local copy.
For a machine with no internet access, a locked-down network or an app that must work on a plane, download the
models ahead of time and ship them with the app.

Each package version pins the exact model revisions it uses (a commit, not a branch). A cache filled with one version
works offline with that version. After upgrading the package, fill the cache again.

## What to download

Download every model your app will call, for every language:

| You call | Download |
|---|---|
| `punct`, `switch`, `segment` | that task for each language (or `region` for `switch`) |
| `suggest` | the `glide` task for each language |
| `mend`, `check`, `flag` | the `mend` task for each language |
| `translate` | each pair; a pair with no model of its own needs both halves through English (`fra_Latn` → `eng_Latn` → `deu_Latn`) |

`translate` also puts back punctuation first when the text has no sentence marks and three or more words (chat,
speech transcripts). Offline, that needs the source language's `punct` model too. Download it, or pass
`punct=False` (JavaScript `punct: false`). Without it, a call with such text fails on the missing file.

## Python

Files go to the Hugging Face cache, or to `YELLOWMIST_CACHE` when it is set.

Download ahead with the command line:

```bash
export YELLOWMIST_CACHE=/opt/yellowmist
yellowmist download punct --lang yor_Latn
yellowmist download mend --lang yor_Latn
yellowmist download glide --lang yor_Latn
yellowmist download switch --region WA
```

or from code, with `preload` (it also loads the model into memory):

```python
import yellowmist as ym

ym.preload("punct", lang="yor_Latn")
ym.preload("mend", lang="yor_Latn")
```

`download` and `preload` take the tasks `punct`, `switch`, `segment`, `glide` and `mend`. For translation, translate
a short text once per pair:

```bash
yellowmist translate "Hello." --from eng_Latn --to fra_Latn
yellowmist download punct --lang eng_Latn       # for source text with no punctuation
```

Then turn off network access for the Hub:

```bash
export HF_HUB_OFFLINE=1
```

With `HF_HUB_OFFLINE=1`, `huggingface_hub` reads only the cache and never tries the network. A file that is not in
the cache raises `huggingface_hub`'s `LocalEntryNotFoundError` (not `YellowMistError`); see
[Troubleshooting](../troubleshooting.md#offline-with-nothing-cached).

### Docker

Download the models while building the image, into a folder inside the image:

```dockerfile title="Dockerfile"
FROM python:3.12-slim
RUN pip install --no-cache-dir yellowmist==0.3.*
ENV YELLOWMIST_CACHE=/opt/yellowmist
RUN yellowmist download punct --lang yor_Latn \
 && yellowmist download mend --lang yor_Latn \
 && yellowmist download punct --lang eng_Latn \
 && yellowmist translate "Hello." --from eng_Latn --to fra_Latn
ENV HF_HUB_OFFLINE=1
COPY app.py /app/app.py
CMD ["python", "/app/app.py"]
```

Install and download in the same build, so the cache matches the installed version.

To build an image with no network access at all, fill a cache on another machine with the **same** `yellowmist`
version, and copy the folder in:

```bash
pip install yellowmist==0.3.38          # the version the image will use
YELLOWMIST_CACHE=./yellowmist-cache yellowmist download punct --lang yor_Latn
```

```dockerfile
RUN pip install --no-cache-dir yellowmist==0.3.38
COPY yellowmist-cache /opt/yellowmist
ENV YELLOWMIST_CACHE=/opt/yellowmist HF_HUB_OFFLINE=1
```

The cache uses the Hugging Face layout (`models--olaverse--YellowMIST-Punct-1.0/snapshots/<revision>/...`). Copy
the whole folder; do not rename anything inside it.

## Node

Files go to `~/.cache/yellowmist`, or to `YELLOWMIST_CACHE` when it is set. There is no `download` command in the
npm CLI; run a short script with the same `yellowmist` version as your app:

```js title="warm-cache.mjs"
import * as ym from "yellowmist";

await ym.preload("punct", { lang: "yor_Latn" });
await ym.preload("mend", { lang: "yor_Latn" });
await ym.preload("punct", { lang: "eng_Latn" });
await ym.translate("Hello.", { from: "eng_Latn", to: "fra_Latn" });
console.log("cached in", process.env.YELLOWMIST_CACHE ?? "~/.cache/yellowmist");
```

```bash
YELLOWMIST_CACHE=./yellowmist-cache node warm-cache.mjs
```

Copy `yellowmist-cache/` to the target machine and set `YELLOWMIST_CACHE` to it. Files are stored under their
download URL, for example `huggingface.co/olaverse/YellowMIST-Punct-1.0/resolve/<revision>/WA/onnx.json`.

A cached file is read without any network request. Node has no offline switch to set. The package also makes one
small request per model repo to count downloads; offline, it fails without an error.

In Docker:

```dockerfile
FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
ENV YELLOWMIST_CACHE=/app/yellowmist-cache
RUN node warm-cache.mjs
CMD ["node", "server.mjs"]
```

## Browser

After the first download, files are kept with the Cache API, so a returning visitor works offline. For an app that
must never reach the Hub (an intranet, a kiosk, a strict content security policy), serve the model files yourself
and point `host` at them.

### The paths `host` expects

With `ym.configure({ host })`, a built-in model file is fetched from:

```
{host}/{repo}/resolve/{revision}/{folder}/{file}
```

the same paths as on huggingface.co. For example, with `host: "https://app.example.com/models"`:

```
https://app.example.com/models/olaverse/YellowMIST-Punct-1.0/resolve/d49c20c2628f06402cb159155e7ccb19d5642af0/WA/onnx.json
```

So mirror each model folder under `{repo}/resolve/{revision}/`. The revision is the full commit id from the package's
manifest; a branch name such as `main` will not match.

### Fetching the files

This script reads the manifest of the `yellowmist` package installed in your project, so it always fetches the
revisions your version uses, and copies each model folder from the Hub:

```js title="fetch-models.mjs"
// node fetch-models.mjs public/models punct:yor_Latn mend:yor_Latn glide:yor_Latn "translate:eng_Latn>fra_Latn"
// translate:<pair>:mini fetches the mini model of a pair.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const HUB = "https://huggingface.co";
const manifest = (await import(pathToFileURL("node_modules/yellowmist/dist/manifest_data.js").href)).default;
const [out, ...wanted] = process.argv.slice(2);

function folderOf(spec) {
  const [task, lang, size = "auto"] = spec.split(":");
  if (task === "translate") {
    const e = manifest.translate[lang];
    if (!e) throw new Error(`no built-in translation pair ${lang}`);
    const sizes = e.sizes ?? { standard: e.subfolder ?? "" };
    const z = size === "auto" ? ("standard" in sizes ? "standard" : "mini") : size;
    if (!(z in sizes)) throw new Error(`${lang} has no ${z} model`);
    return { repo: e.repo, revision: e.revision, folder: sizes[z] };
  }
  const t = manifest.tasks[task];
  const region = t?.home[lang];
  if (!region) throw new Error(`${task} has no model for ${lang}`);
  const m = t.models[region];
  return { repo: m.repo, revision: m.revision, folder: m.subfolder ?? "" };
}

async function list({ repo, revision, folder }) {
  const files = [];
  let url = `${HUB}/api/models/${repo}/tree/${revision}${folder ? "/" + folder : ""}?recursive=true`;
  while (url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${r.status} listing ${url}`);
    for (const x of await r.json()) if (x.type === "file") files.push(x.path);
    url = /<([^>]+)>;\s*rel="next"/.exec(r.headers.get("link") ?? "")?.[1];
  }
  return files;
}

for (const spec of wanted) {
  const m = folderOf(spec);
  for (const path of await list(m)) {
    const dest = join(out, m.repo, "resolve", m.revision, path);
    const r = await fetch(`${HUB}/${m.repo}/resolve/${m.revision}/${path}`);
    if (!r.ok) throw new Error(`${r.status} for ${m.repo}/${path}`);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, new Uint8Array(await r.arrayBuffer()));
    console.log(dest);
  }
}
```

```bash
node fetch-models.mjs public/models punct:yor_Latn mend:yor_Latn "translate:eng_Latn>fra_Latn" punct:eng_Latn
```

A model folder holds both the int8 and fp32 files, and some folders hold word lists for many languages; delete
what you do not need only if you know the library will not ask for it.

### Pointing the package at them

In the worker (or wherever you call `configure`):

```js
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";

ort.env.wasm.wasmPaths = new URL("/ort/", self.location.origin).href;   // ONNX Runtime's files, self-hosted too
ym.configure({ ort, host: new URL("/models", self.location.origin).href });
```

- Use an absolute URL for `host`.
- Serve ONNX Runtime's `.wasm` files yourself as well ([Bundlers](bundlers.md#from-your-own-server)).
- Serve `.gz` files as they are, without `Content-Encoding: gzip`. Some servers add that header to any `.gz`
  file; the browser then unpacks the file before YellowMIST reads it, and the word lists are skipped.
- Models kept in a folder of a shared repo make one extra request, for `{host}/{repo}/resolve/main/config.json`, to
  count downloads. On your own server it gets a 404, which is ignored. You can put an empty `{}` file there to keep
  logs clean.
- A file missing from your server gives `yellowmist: download failed (404) for <repo>/<folder>/<file>`.

To make the page itself load offline, add a service worker for your app's own files. The model files are already
kept with the Cache API (cache name `yellowmist-v1`).

## Rust

Files go to `YELLOWMIST_CACHE`, or to your platform's cache folder plus `yellowmist` (for example
`~/.cache/yellowmist` on Linux). The layout is:

```
{cache}/olaverse--YellowMIST-Punct-1.0/{revision}/WA/onnx.json
```

A cached file is read without any network request. The crate has no `preload`: fill the cache by calling each
function once, for example in a small program run at build time:

```rust title="examples/warm.rs"
fn main() -> yellowmist::Result<()> {
    yellowmist::punct("hello", "yor_Latn")?;
    yellowmist::mend("hello", "yor_Latn")?;
    yellowmist::punct("hello", "eng_Latn")?;
    yellowmist::translate("Hello.", "eng_Latn", "fra_Latn")?;
    Ok(())
}
```

```bash
YELLOWMIST_CACHE=/opt/yellowmist cargo run --release --example warm
```

Then ship `/opt/yellowmist` with your binary and set `YELLOWMIST_CACHE` to it. `HF_HUB_OFFLINE=1` stops the small
download-count request; it is not needed for cached files.

`HF_ENDPOINT` points the crate at another host with the Hub's paths (`{endpoint}/{repo}/resolve/{revision}/{file}`),
so the folder made with `fetch-models.mjs` above also serves Rust: `HF_ENDPOINT=https://app.example.com/models`.
