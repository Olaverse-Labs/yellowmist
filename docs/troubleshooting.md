# Troubleshooting

Errors you may meet, what they mean, and how to fix them. The messages are quoted as the packages write them.

## YellowMistError

`YellowMistError` means the call asked for something that does not exist: a wrong language label, region or task,
an opt-in translation pair, or a pair with no model. The message always says what to do instead. Fix the call; trying
again will not help.

| Package | Error |
|---|---|
| Python | `yellowmist.YellowMistError`, a subclass of `ValueError` |
| JavaScript | `YellowMistError` (exported by `yellowmist`), a subclass of `Error` with `name === "YellowMistError"` |
| Rust | `yellowmist::Error::YellowMist(String)` |

Other failures are not `YellowMistError`: a download that failed, a missing file offline, ONNX Runtime errors. Treat
those as faults of the environment (network, disk, memory), not of the request.

=== "Python"

    ```python
    try:
        text = ym.punct(text, lang)
    except ym.YellowMistError as e:
        return {"error": str(e)}, 400
    ```

=== "JavaScript"

    ```js
    try {
      text = await ym.punct(text, lang);
    } catch (e) {
      if (e instanceof ym.YellowMistError) return badRequest(e.message);
      throw e;
    }
    ```

    From a Web Worker, the class does not survive the trip to the page: check `e.name === "YellowMistError"`
    ([Web Worker guide](guides/web-worker.md#errors)).

=== "Rust"

    ```rust
    match yellowmist::punct(text, lang) {
        Ok(s) => s,
        Err(yellowmist::Error::YellowMist(msg)) => return bad_request(msg),
        Err(e) => return Err(e.into()),
    }
    ```

The command line prints `yellowmist: <message>` and exits with code 2.

## Wrong language label

Labels are FLORES-style: a three-letter language code and the script, joined by `_`, with the script capitalised
(`yor_Latn`, `hin_Deva`). A wrong label gives the labels it might have meant:

```
punct does not support 'yor'. Languages use FLORES-style labels such as 'yor_Latn' or 'hin_Deva'; see yellowmist.languages('punct'). Did you mean one of: yor_Latn?
```

```
mend does not support 'yor_latn'. Languages use FLORES-style labels such as 'yor_Latn' or 'hin_Deva'; see yellowmist.languages('mend'). Did you mean one of: yor_Latn?
```

JavaScript writes the same with double quotes and `see languages("punct")`. Two-letter codes (`yo`, `en`) get no
suggestion: use the three-letter code.

`ym.languages("punct")` lists every label a task supports. The tasks are `punct`, `switch`, `segment`, `glide`
(next-word suggestions) and `mend` (autocorrect). Some languages are in one task and not another.

## Unknown task "translate" or "suggest" in preload

```
unknown task 'translate'; available: punct, switch, segment, glide, mend
```

`preload` (and the Python `yellowmist download` command) take the model names above. Suggestions are `glide`.
Translation has no preload: translate a short text once, for example
`ym.translate("Hello.", "eng_Latn", "fra_Latn")`, to download and load a pair.

## Switch cannot pick a model

```
cannot pick a switch model from Latin text alone: pass langs=[...] (e.g. ['hin_Latn', 'eng_Latn']) or region=... (AMR, AP, AR, CY, ESA, ET, EU, INN, INS, OA, SEA, WA)
```

Latin script is used across several regions, so `switch` needs the languages the person writes in:
`ym.switch(text, langs=["hin_Latn", "eng_Latn"])` (JavaScript `{ langs: [...] }`).

## Opt-in translation pair refused

Some pairs are used only when you ask, because they score low or their original training data has an unclear
licence ([Translation](translation.md#opt-in-pairs)). Without permission they raise:

```
the eng_Latn>hau_Latn model is opt-in: low quality: chrF 31.7 on FLORES-200 (pass mark 35); trained partly on JW300 (Jehovah's Witness publications, withdrawn over copyright), so its training-data licence is unclear. Pass allow_opt_in=True to use it anyway.
```

A pair through English where one half is opt-in:

```
fra_Latn>hau_Latn goes through English, and eng_Latn>hau_Latn is opt-in (low quality: chrF 31.7 on FLORES-200 (pass mark 35); trained partly on JW300 (...), so its training-data licence is unclear). Pass allow_opt_in=True to use it anyway.
```

JavaScript says `Pass allowOptIn: true to use it anyway.`, Rust `Set allow_opt_in to use it anyway.`

To use it anyway:

- Python: `ym.translate(text, "eng_Latn", "hau_Latn", allow_opt_in=True)`
- JavaScript: `ym.translate(text, { from: "eng_Latn", to: "hau_Latn", allowOptIn: true })`
- Rust: `TranslateOptions { allow_opt_in: true, ..Default::default() }`
- Command line: `--allow-opt-in`
- Every package: `YELLOWMIST_ALLOW_OPT_IN=1` in the environment makes it the default (Node only in JavaScript; not in
  browsers). An explicit `allow_opt_in=False` still wins.

Read the reason first: a low score means the translations are often wrong.

## No model for a pair

```
no translation model for fra_Latn>deu_Latn (pivot through English is off); see yellowmist.translate_pairs()
```

With `pivot=False` (JavaScript `pivot: false`), only pairs with their own model work. Leave `pivot` on to go through
English (`fra_Latn` → `eng_Latn` → `deu_Latn`), or check `translate_pairs()` for the pairs that exist.

Without "(pivot through English is off)", neither the pair nor both halves through English exist:

```
no translation model for eng_Latn>xyz_Latn; see yellowmist.translate_pairs()
```

A size the pair does not have:

```
no 'mini' model for eng_Latn>swh_Latn; sizes: standard
```

Use `size="auto"`, or check `translate_sizes(from, to)` first.

## Offline with nothing cached

The first call for a model downloads it. With no network and no cached copy, the call fails. These are not
`YellowMistError`s.

**Python.** `huggingface_hub` raises `LocalEntryNotFoundError` (a `FileNotFoundError`). With `HF_HUB_OFFLINE=1`, or
when the network is down, the message is similar to:

```
An error happened while trying to locate the file on the Hub and we cannot find the requested files in the local cache. Please check your connection and try again or make sure your Internet connection is on.
```

The exact wording depends on your `huggingface_hub` version.

**Node.** The download's `fetch` fails with `TypeError: fetch failed`. A file the server does not have gives:

```
yellowmist: download failed (404) for olaverse/YellowMIST-Punct-1.0/WA/onnx.json (private model? set configure({ hfToken }) or HF_TOKEN)
```

The "private model?" hint is added for every 401 and 404. With the built-in models, a 404 more often means a
self-hosted `host` with the wrong paths ([Offline](guides/offline.md#the-paths-host-expects)).

**Browser.** `TypeError: Failed to fetch` (Chrome) or `NetworkError when attempting to fetch resource.` (Firefox).

**Rust.** `download failed for olaverse/YellowMIST-Punct-1.0/WA/onnx.json: <reason>`.

Fix: download the models while online, check that `YELLOWMIST_CACHE` points to the same folder at run time, and keep
the same package version ([Offline deployment](guides/offline.md)).

`translate` on text with no punctuation also needs the source language's `punct` model. If only the translation
model is cached, such text fails offline. Cache that `punct` model too, or pass `punct=False`.

## Rust build fails on Linux: OpenSSL or pkg-config

Building the crate on Linux needs `pkg-config` and the OpenSSL development headers. Without them the build stops in
`openssl-sys` with a message such as:

```
Could not find directory of OpenSSL installation, and this `-sys` crate cannot proceed without this knowledge.
```

or a note that `pkg-config` could not be found. Install them and build again:

=== "Debian / Ubuntu"

    ```bash
    sudo apt-get install -y pkg-config libssl-dev
    ```

=== "Fedora / RHEL"

    ```bash
    sudo dnf install -y pkgconf-pkg-config openssl-devel
    ```

=== "Alpine"

    ```bash
    apk add pkgconf openssl-dev
    ```

## ONNX Runtime cannot find its .wasm file

In the browser, ONNX Runtime fetches a separate WebAssembly file (`ort-wasm-simd-threaded.jsep.wasm` in version 1.31).
When it is not where ONNX Runtime looks, the first call fails while creating the session.

Symptoms:

- A 404 for `ort-wasm-simd-threaded...wasm` or `.mjs` in the browser's network tab.
- An error mentioning `no available backend found`, `failed to asynchronously prepare wasm`, or
  `expected magic word 00 61 73 6d`. The last one means the server sent an HTML page (often your app's
  `index.html` as a fallback) instead of the `.wasm` file.

Fix: set `ort.env.wasm.wasmPaths` before the first call, and pass that `ort` to YellowMIST:

```js
import * as ort from "onnxruntime-web";
import * as ym from "yellowmist";

ort.env.wasm.wasmPaths = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ort.env.versions.web}/dist/`;
ym.configure({ ort });
```

The `.wasm` file must be from the same version as the `onnxruntime-web` JavaScript in your bundle. A URL with a fixed
older version (for example `@1.20.0` when npm installed 1.31.1) can fail in the same way. `ort.env.versions.web`
avoids that. To serve the files yourself, see [Bundlers](guides/bundlers.md#from-your-own-server).

Vite: also set `optimizeDeps: { exclude: ["onnxruntime-web"] }` and `worker: { format: "es" }`
([Bundlers](guides/bundlers.md#vite)).

## The first call is slow

The first call for a model downloads it (about 16 MB; autocorrect up to about 40 MB; translation 36–170 MB per
pair) and loads it into ONNX Runtime. Later calls are fast. Files are cached on disk (or with the browser's Cache
API), so the next run only loads.

- Preload at start-up: `ym.preload("mend", lang="yor_Latn")` (JavaScript `ym.preload("mend", { lang: "yor_Latn" })`).
  For translation, translate a short text once per pair.
- In a server, load before accepting requests ([translation server tutorial](tutorials/node-translation-server.md)).
- In a browser, run the models in a Web Worker so the page stays responsive while they load
  ([Web Worker guide](guides/web-worker.md)).
- In Node, `onnxruntime-node` (`ym.configure({ ort })`) runs faster than the default `onnxruntime-web`.

If the first call after a while is slow again, the model was freed by the memory limit and loaded again: see below.

## Memory: the process uses too much, or models keep reloading

The memory limit (default 512 MB) counts model file sizes; the process uses several times more
([Phones and small devices](guides/low-memory.md#the-limit-counts-file-sizes-not-process-memory)).

- **The app is killed, or the tab crashes:** lower the limit (`set_memory_limit(150)`, `setMemoryLimit(150)`,
  `YELLOWMIST_MAX_MEMORY_MB=150`), use `size="mini"` for translation, and free what you no longer need with `unload`.
- **Calls are slow now and then:** the limit is too small for the models you use together, so they are freed and
  loaded again. `loaded()` shows what is in memory; raise the limit or use fewer models at once.
- **A browser with several workers:** each worker loads its own copy of every model. Use one worker for the app.
