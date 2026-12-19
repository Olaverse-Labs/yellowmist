<p align="center"><img src=".github/assets/yellowmist-banner.png" alt="YellowMIST: tiny on-device text models for every language" width="100%"></p>

<p align="center">
  <a href="https://pypi.org/project/yellowmist/"><img alt="PyPI" src="https://img.shields.io/pypi/v/yellowmist?label=pypi&color=F2A900"></a>
  <a href="https://www.npmjs.com/package/yellowmist"><img alt="npm" src="https://img.shields.io/npm/v/yellowmist?label=npm&color=F2A900"></a>
  <a href="https://www.npmjs.com/package/yellowmist-tiptap"><img alt="TipTap plugin" src="https://img.shields.io/npm/v/yellowmist-tiptap?label=tiptap%20plugin&color=F2A900"></a>
  <a href="https://crates.io/crates/yellowmist"><img alt="crates.io" src="https://img.shields.io/crates/v/yellowmist?label=crates.io&color=F2A900"></a>
  <a href="https://pypi.org/project/yellowmist/"><img alt="Python" src="https://img.shields.io/pypi/pyversions/yellowmist?color=3b3b3b"></a>
  <a href="LICENSE"><img alt="Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-3b3b3b"></a>
  <a href="https://github.com/Olaverse-Labs/yellowmist/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/Olaverse-Labs/yellowmist/actions/workflows/ci.yml/badge.svg"></a>
  <br>
  <a href="https://olaverse-labs.github.io/yellowmist/"><img alt="Docs" src="https://img.shields.io/badge/docs-olaverse--labs.github.io-FFD60A?logo=materialformkdocs&logoColor=black"></a>
  <a href="https://huggingface.co/olaverse"><img alt="Models on Hugging Face" src="https://img.shields.io/badge/models-Hugging%20Face-FFD60A?logo=huggingface&logoColor=black"></a>
  <a href="https://huggingface.co/spaces/olaverse/yellowmist-playground"><img alt="Playground" src="https://img.shields.io/badge/try%20it-playground-FFD60A"></a>
  <img alt="Languages" src="https://img.shields.io/badge/languages-475-3b3b3b">
  <img alt="Model size" src="https://img.shields.io/badge/models-~16%20MB%20each-3b3b3b">
  <img alt="On-device" src="https://img.shields.io/badge/runs-on--device-3b3b3b">
</p>

# YellowMIST

Tiny text models for every language your users type. They run inside your app with ONNX Runtime, in Python, the
browser, Node, Rust or an editor: no server, no API key, and the text never leaves the device.

```bash
pip install yellowmist        # Python
npm install yellowmist        # JavaScript: browser and Node
cargo add yellowmist          # Rust
```

## What it does

| Feature | What it does | Languages | Status |
|---|---|---|---|
| **Punctuation and capitals** | Puts back punctuation and capitals in text that has none, in each language's own marks (`।` for Hindi, `።` for Amharic, `؟` for Arabic script) | 475 | stable |
| **Language of every word** | Tags each word of mixed text with its language: Hinglish, Taglish, Sheng, Spanglish, Yoruba–English and more | 475 | stable |
| **Word boundaries** | Finds the words in Thai, Lao, Khmer and Burmese, which are written without spaces | 4 | stable |
| **Next-word suggestions** | Finishes the word being typed and suggests the next words, as a keyboard does | 475 | stable |
| **Autocorrect and tone marks** | Fixes typos and puts back missing tone marks and accents (`Mo fe lo si oja` → `Mo fẹ lọ sí ọjà`) | 307 | stable |
| **Translation** | Translates on the device with Helsinki-NLP's OPUS-MT models, converted and checked; other pairs go through English. Convert your own Marian model with `yellowmist export-translate` | English ↔ 58 (157 opt-in), 139 direct pairs | stable |

Every model is about 16 MB (8-bit), downloads the first time it is used, and gives the same results in Python, the
browser, Node and Rust. Translation models are larger: about 36 MB (mini) to 170 MB.

## Use cases

- **Speech-to-text clean-up:** punctuate and capitalise raw transcripts before they reach a reader or a downstream
  model, then translate them if needed (translation restores punctuation first on its own).
- **Keyboards, chat and messaging apps:** next-word suggestions, autocorrect and tone marks for languages the big
  keyboards serve badly, all on the device.
- **Writing tools and editors:** ghost text, autocorrect underlines, "restore punctuation" and "translate selection"
  in TipTap or ProseMirror with one plugin.
- **Offline translation:** translate messages, forms, help text or transcripts on the device, between English and
  124 languages by default (and through English between them), in apps with no server or no connection.
- **Code-switched text:** route support tickets, moderate posts or analyse social media written in two languages at once.
- **Search and indexing for Thai, Lao, Khmer and Burmese:** split text into words before indexing or tokenising.
- **Data pipelines:** clean, punctuate and language-tag multilingual corpora at scale on ordinary CPUs.
- **Private or offline settings:** health, legal or field apps where text must not leave the device or there is no
  connection.

## Quick start

**Python**

```python
import yellowmist as ym

ym.punct("e kaaro bawo ni ise ati ebi re mo nireti pe gbogbo nkan n lo daadaa", "yor_Latn")
# 'E kaaro, bawo ni ise ati ebi re? Mo nireti pe gbogbo nkan n lo daadaa'
ym.switch("Yaar aaj office mein bahut meetings thi", langs=["hin_Latn", "eng_Latn"])
ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")              # ['ภาษาไทย', 'ไม่', 'มี', ...]
ym.suggest("Let me know if you have any ques", "eng_Latn").text   # 'tions'
ym.mend("Toi muon di cho mua ca va thit", "vie_Latn").suggestion  # 'Tôi muốn di cho mua ca và thịt'
ym.translate("Good morning, how are you?", "eng_Latn", "fra_Latn")
```

**JavaScript** (browser and Node)

```js
import * as ym from "yellowmist";

await ym.punct("habari yako natumaini uko salama", "swh_Latn");
await ym.switch("Voy al store, ¿necesitas something?", { langs: ["spa_Latn", "eng_Latn"] });
await ym.translate("Good morning, how are you?", { from: "eng_Latn", to: "fra_Latn" });
```

**Rust**

```rust
let s = yellowmist::suggest("Let me know if you have any ques", "eng_Latn")?;      // s.text == "tions"
let p = yellowmist::punct("habari yako natumaini uko salama", "swh_Latn")?;
let fixes = yellowmist::check("I recieve teh letter yesterday", "eng_Latn")?;  // fixes with positions, for editors
let t = yellowmist::translate("Good morning, how are you?", "eng_Latn", "fra_Latn")?;
```

**Command line**

```bash
yellowmist punct "e kaaro bawo ni ise ati ebi re mo nireti pe gbogbo nkan n lo daadaa" --lang yor_Latn
yellowmist switch "Grabe ang traffic kanina" --langs fil_Latn,eng_Latn
```

**TipTap and ProseMirror**

```bash
npm install yellowmist-tiptap
```

```js
import { YellowMist } from "yellowmist-tiptap";
new Editor({ extensions: [StarterKit, YellowMist.configure({ lang: "yor_Latn" })] });
```

## Tune it

- **`eagerness`** (0–1) for suggestions and autocorrect, and **`sensitivity`** (0–1) for the language of every word:
  one dial each for more or fewer suggestions, corrections or switches. 0.5 keeps each language's calibrated setting.
- Every calibrated setting (cutoffs, thresholds, minimum length) can also be set per call.
- **For editors:** `check(text, lang)` returns each autocorrect fix with its position and kind (spelling, a real
  word used wrongly, tone marks); `apply` makes the accepted ones; `ignore(word)` keeps names and slang as typed.
- **Your own models:** `pip install "yellowmist[train]"` to continue pretraining an encoder on your text or fine-tune a
  task, export it, and use it with `model=` or `register(...)`. See the [fine-tuning notebook](notebooks).

## How good is it

- **Punctuation:** ahead of an XLM-RoBERTa punctuation model 18 times larger, on average, in every region the two share,
  by up to 31 points of F1.
- **Language of every word:** 95.2% on LinCE Spanish–English and 94.1% on Hindi–English.
- **Word boundaries:** level with the standard open tools for Thai, Lao and Burmese.
- All scores are on held-out text the models never saw in training; every model card on
  [Hugging Face](https://huggingface.co/olaverse) lists its results per language.

## What is in this repository

| Folder | What it is |
|---|---|
| [`python/`](python) | the `yellowmist` Python package, its command line, and `yellowmist[train]` for fine-tuning |
| [`js/`](js) | the `yellowmist` npm package (browser and Node), same API |
| [`rust/`](rust) | the `yellowmist` crate on crates.io, same models and results |
| [`plugins/`](plugins) | editor plugins (ghost text, autocorrect underlines, punctuation restore, translate selection): `yellowmist-tiptap` (TipTap and ProseMirror), `yellowmist-lexical`, `yellowmist-quill`, `yellowmist-ckeditor5`, `yellowmist-tinymce` |
| [`examples/`](examples) | the tutorial apps: autocorrect in React, a translation server in Node |
| [`playground/`](playground) | the in-browser playground (a static Hugging Face Space) |
| [`notebooks/`](notebooks) | the fine-tuning notebook (continue pretraining, fine-tune a task, export, share) |
| [`docs/`](docs) | the documentation site (MkDocs) |

The YellowMIST models are built on [Dew](https://pypi.org/project/dew-lm/), a Gated DeltaNet + attention architecture. Translation uses
Helsinki-NLP's OPUS-MT (Marian) models, converted to ONNX.

## Contributing

Contributions are welcome, and you don't need to write code: if a model gets something wrong in your language,
[tell us](https://github.com/Olaverse-Labs/yellowmist/issues/new?template=language_feedback.yml) with the text you
typed and what a speaker would expect. For code, docs and editor plugins, see [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
cd python && pip install -e ".[dev]" && pytest          # Python
cd js && npm install && npm test                         # JavaScript
cd rust && cargo test                                    # Rust
```

Releases: every push to main publishes `0.3.N` (N = commits on main) to PyPI, npm and crates.io
([`publish.yml`](.github/workflows/publish.yml)); a `vX.Y.0` tag starts a new line. The changelog is in the
[docs](https://olaverse-labs.github.io/yellowmist/changelog/).

YellowMIST is part of the [Olaverse SDK](https://github.com/Olaverse-Labs/olaverse) family. Apache-2.0.
