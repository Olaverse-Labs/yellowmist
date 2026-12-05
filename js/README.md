# yellowmist (JavaScript)

Tiny on-device text models for every language your users type, in the browser and Node. Punctuation and capitals,
the language of every word in mixed text, and word boundaries for scripts without spaces, in 100+ languages.
Models run locally with ONNX Runtime: no API key, no server, and no text leaves the device.

```bash
npm install yellowmist
```

```js
import * as ym from "yellowmist";

await ym.punct("e kaaro bawo ni ṣe wa", "yor_Latn");
// punctuation and capitals, in the language's own marks (। for Hindi, ። for Amharic, ، and ؟ for Arabic script)

await ym.switch("Yaar aaj office mein bahut meetings thi", { langs: ["hin_Latn", "eng_Latn"] });
// [{ text: "Yaar", lang: "hin_Latn", score: … }, …, { text: "office", lang: "eng_Latn", … }, …]

await ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai");
// ["ภาษาไทย", "ไม่", "มี", "ช่องว่าง", "ระหว่าง", "คำ"]
```

`switch` is a reserved word in JavaScript, so with named imports use `switchLangs`:
`import { switchLangs } from "yellowmist"`.

## In the browser

- **Run it in a Web Worker** so typing never waits on the model. Call `ym.preload("punct", { lang: "yor_Latn" })`
  in the worker at start-up so the first call is fast.
- Files are cached with the Cache API after the first download (about 15 MB per model).
- Punctuation, Switch and Segment suit "on pause" or "on paste" use; they are not built for every keystroke.

## In Node

Works with the default `onnxruntime-web` (WebAssembly). For more speed, install `onnxruntime-node` and pass it:

```js
import * as ort from "onnxruntime-node";
ym.configure({ ort });
```

Files are cached in `~/.cache/yellowmist` (or `YELLOWMIST_CACHE`). The CLI works too:

```bash
npx yellowmist punct "sannu da zuwa yaya aiki" --lang hau_Latn
npx yellowmist switch "Niko busy sana leo" --langs swh_Latn,eng_Latn
```

## Options

`ym.configure({ ... })` once at start-up:

| option | what it does |
|---|---|
| `ort` | an ONNX Runtime build to use (onnxruntime-node, onnxruntime-react-native, a configured onnxruntime-web) |
| `host` | where model files come from (default Hugging Face); a mirror or your own CDN with the same paths |
| `store` | your own file cache (`{ get(key), put(key, bytes) }`), e.g. IndexedDB or a React Native file system |
| `fetch` | a custom fetch |

## Languages

FLORES-style labels: a three-letter language code plus the script, such as `swh_Latn`, `arb_Arab`, `hin_Deva` or
`hin_Latn`. `ym.languages("punct")` lists every label a task supports. Switch is far more accurate when you name the
user's languages with `langs`, and Latin-script text needs `langs` or `region`.

## Your own models

Use a fine-tuned or alternative model per call with `model` (a Hub repo id, or a base URL where you host the model's
files), or register it once for its languages:

```js
await ym.punct("e kaaro bawo ni", "yor_Latn", { model: "you/yellowmist-punct-yor" });
await ym.register("switch", "https://cdn.example.com/my-switch");   // languages read from the model's files
await ym.switch("Mo fẹ́ go to the market", { langs: ["yor_Latn", "eng_Latn"] });
```

## Versions

Each release pins exact model versions, so results do not change under you. Upgrading brings the newest models.

## Licence

Apache-2.0, for the code and the models.
