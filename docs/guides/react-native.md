# React Native

The `yellowmist` npm package runs in React Native with
[`onnxruntime-react-native`](https://www.npmjs.com/package/onnxruntime-react-native) in place of
`onnxruntime-web`, and a file store so models stay on the phone between launches.

!!! note
    React Native support is new. Read [Known gaps](#known-gaps) before you start, and test on a real device.

## Install

```bash
npm install yellowmist onnxruntime-react-native
```

`onnxruntime-react-native` has native code, so it does not run in Expo Go: use a development build
(`npx expo prebuild`, or `npx expo run:android` / `run:ios`), or a bare React Native app. With Expo, add its config
plugin to `app.json`:

```json
{ "expo": { "plugins": ["onnxruntime-react-native"] } }
```

## Configure once at start-up

```js title="yellowmist-setup.js"
import * as ort from "onnxruntime-react-native";
import * as ym from "yellowmist";
import { fileStore } from "./file-store";

ym.configure({ ort, store: fileStore });
ym.setMemoryLimit(150);              // MB; phones have far less memory than desktops (see below)
```

Import this file once, before the first call (for example at the top of `App.js`). Then call the package as
anywhere else:

```js
import * as ym from "yellowmist";

await ym.punct("e kaaro bawo ni", "yor_Latn");
const fixes = await ym.check("Mo fe lo si oja", "yor_Latn");
```

## A file store

Without a `store`, React Native keeps downloaded files in memory only, so every launch downloads the models again.
A store is any object with two methods:

```ts
interface Store {
  get(key: string): Promise<Uint8Array | null>;   // the bytes saved under key, or null
  put(key: string, data: Uint8Array): Promise<void>;
}
```

`key` is the file's full download URL, for example
`https://huggingface.co/olaverse/YellowMIST-Punct-1.0/resolve/<revision>/WA/onnx.json`. The revision is a fixed
commit, so a key's bytes never change and need no expiry. Return `null` when you have nothing for a key; the
package then downloads the file and calls `put`.

With `expo-file-system` (the `File` / `Paths` API of Expo SDK 54 and later):

```js title="file-store.js"
import { Directory, File, Paths } from "expo-file-system";

const dir = new Directory(Paths.document, "yellowmist");
if (!dir.exists) dir.create();

// One flat folder; the URL becomes a safe file name.
const fileFor = (key) => new File(dir, key.replace(/^https?:\/\//, "").replace(/[^A-Za-z0-9._-]/g, "_"));

export const fileStore = {
  async get(key) {
    const f = fileFor(key);
    return f.exists ? await f.bytes() : null;
  },
  async put(key, data) {
    const f = fileFor(key);
    if (!f.exists) f.create();
    f.write(data);
  },
};
```

`Paths.document` is kept until the app is removed. `Paths.cache` also works, but the system may clear it when
storage is low; the models then download again.

Any other storage works the same way, as long as it reads and writes bytes. Avoid going through base64 strings
for large files (a translation model is up to 170 MB): it takes a lot of time and memory.

## Memory

Phones have little memory, and the operating system closes apps that use too much. The memory limit counts the
size of the model files; the app's real memory use is several times higher ([Phones and small devices](low-memory.md)).

- Set a low limit: `ym.setMemoryLimit(150)` keeps about one translation model, or several of the 16 MB models.
- Load only what the current screen needs, and free the rest: `await ym.unload({ task: "translate" })`.
- Prefer `size: "mini"` for translation where a pair has one (`ym.translateSizes(from, to)`).
- `ym.loaded()` lists what is in memory.

`YELLOWMIST_MAX_MEMORY_MB` is read from `process.env` in Node only; in React Native set the limit in code.

## Off the main thread

React Native runs your JavaScript on one thread. ONNX Runtime's own work runs on native threads, but YellowMIST's
JavaScript around it (tokenising, decoding) does not. For live typing, wait for a pause in typing (300–800 ms)
before calling `check` or `suggest`, and keep only the answer for the latest text
([Web Worker guide](web-worker.md#only-the-latest-answer)).

## Known gaps

These have not been checked on every React Native version. Test them on your target devices.

- **Word lists.** Autocorrect (`mend`, `check`) and the word-list fallback of `suggest` read gzip files with
  `DecompressionStream` and `Blob.stream()`. Where the runtime lacks them, those files are skipped without an error:
  autocorrect then works without its word list (fewer, worse fixes) and `suggest` without its fallback. Add a
  `DecompressionStream` polyfill if your runtime has none.
- **TextDecoder.** Model settings are JSON files decoded with `TextDecoder`. Recent Hermes versions have it; add a
  polyfill on older ones.
- **Metro and `onnxruntime-web`.** `yellowmist` depends on `onnxruntime-web` and imports it only when no `ort` is
  configured. If Metro fails while bundling `onnxruntime-web`, point that name at the React Native build in
  `metro.config.js`:

    ```js
    const { getDefaultConfig } = require("expo/metro-config");
    const config = getDefaultConfig(__dirname);
    const resolve = config.resolver.resolveRequest;
    config.resolver.resolveRequest = (ctx, name, platform) =>
      (resolve ?? ctx.resolveRequest)(ctx, name === "onnxruntime-web" ? "onnxruntime-react-native" : name, platform);
    module.exports = config;
    ```
