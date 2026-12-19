# Translation

Translates text on the device with the [Helsinki-NLP OPUS-MT](https://huggingface.co/Helsinki-NLP) models, converted
to ONNX for the `yellowmist` packages. **The models are the work of the Helsinki-NLP / OPUS-MT team**; YellowMIST
converts them, checks each conversion against the original, and scores it. The converted models are in
[`olaverse/YellowMIST-Translate-OPUS-MT`](https://huggingface.co/olaverse/YellowMIST-Translate-OPUS-MT), each folder
under its original licence (Apache-2.0 or CC-BY-4.0).

```python
import yellowmist as ym

ym.translate("Good morning, how are you?", "eng_Latn", "fra_Latn")
ym.translate("Bonjour, comment allez-vous ?", "fra_Latn", "deu_Latn")    # no direct model: goes through English
ym.translate("...", "eng_Latn", "fra_Latn", size="mini")                 # smaller, faster model where there is one
ym.translate_pairs()                                                      # the built-in pairs
```

```js
await ym.translate("Good morning, how are you?", { from: "eng_Latn", to: "fra_Latn" });
await ym.translate("Bonjour, comment allez-vous ?", { from: "fra_Latn", to: "deu_Latn" });   // through English
await ym.translate("...", { from: "eng_Latn", to: "fra_Latn", size: "mini" });
ym.translatePairs();
ym.translateSizes("eng_Latn", "fra_Latn");    // ["standard", "mini"]
```

```rust
use yellowmist::{Size, TranslateOptions};

let s = yellowmist::translate("Good morning, how are you?", "eng_Latn", "fra_Latn")?;
let o = TranslateOptions { size: Size::Mini, ..Default::default() };
let s = yellowmist::translate_with("Good morning, how are you?", "eng_Latn", "fra_Latn", &o)?;
let pairs = yellowmist::translate_pairs(false);      // true: with opt-in pairs
```

```bash
yellowmist translate "Good morning, how are you?" --from eng_Latn --to fra_Latn
yellowmist translate-pairs
```

## Pairs and sizes

- English to and from 124 languages by default (203 pairs), and 212 languages with opt-in pairs (396 pairs).
- 139 direct pairs between other languages (94 by default), kept only where they beat the route through English
  (for example Romanian → Ukrainian, Danish → Norwegian Bokmål). 535 pairs in all, 297 by default.
- `size`: `"auto"` (the standard model, or mini when that is the only one), `"standard"` or `"mini"`. Standard
  models are about 60–170 MB (int8); mini models (Helsinki's tiny models, 23 pairs) about 36 MB.
- With no model for a pair, the text goes through English (`fra_Latn` → `eng_Latn` → `deu_Latn`). `pivot=False`
  (JavaScript `pivot: false`) turns that off.
- Text with no sentence marks (speech transcripts, chat) gets its punctuation back first, so it can be split into
  sentences; `punct=False` skips that.

## Opt-in pairs

Some pairs are listed but used only when you ask:

- **Low quality:** the pair scores below chrF 35 on FLORES-200 (for example English → Yoruba, 25.9).
- **Unclear training-data licence:** the original model's card mentions JW300 (Jehovah's Witness publications,
  withdrawn over copyright). Most African-language models are in this group.
- **Not scored:** FLORES-200 has no test text for the language, so the quality is unchecked (for example
  Walloon → English).

```python
ym.translate("...", "eng_Latn", "twi_Latn", allow_opt_in=True)
ym.translate_pairs(include_opt_in=True)
```

```js
await ym.translate("...", { from: "eng_Latn", to: "twi_Latn", allowOptIn: true });
ym.translatePairs(true);
```

```rust
let o = yellowmist::TranslateOptions { allow_opt_in: true, ..Default::default() };
yellowmist::translate_with("...", "eng_Latn", "twi_Latn", &o)?;
```

`YELLOWMIST_ALLOW_OPT_IN=1` in the environment makes opt-in pairs usable by default (Python, Node and Rust); an
explicit `allow_opt_in` (JavaScript `allowOptIn`) still wins. Without it, an opt-in pair raises an error that says
why it is opt-in.

## Your own model

Any Marian translation model (an OPUS-MT model, or one you trained or fine-tuned) can be converted the same way:

```bash
pip install "yellowmist[export]"
yellowmist export-translate Helsinki-NLP/opus-mt-en-ha --out ./en-ha
yellowmist export-translate ./my-marian-model --out ./mine --from eng_Latn --to yor_Latn
```

```python
ym.translate("Good morning", "eng_Latn", "hau_Latn", model="./en-ha")
```

```js
// a Hub repo id, or the base URL of a folder with translate.json
await ym.translate("Good morning", { from: "eng_Latn", to: "hau_Latn", model: "me/my-mt" });
```

```rust
let o = yellowmist::TranslateOptions { model: Some("./en-ha".into()), ..Default::default() };
yellowmist::translate_with("Good morning", "eng_Latn", "twi_Latn", &o)?;
```

The export checks the ONNX model against the original before it saves (decoder scores within 1e-3, the same tokens
and the same greedy output on sample sentences), and writes int8 and fp32 copies. For a model with several target
languages, pass `--targets '{"fra_Latn": ">>fra<<", "spa_Latn": ">>spa<<"}'`. `--push me/my-mt` uploads it.

## How good is it

chrF on FLORES-200 devtest (1,012 sentences), int8 greedy decoding:

| Pair | standard | mini |
|---|---|---|
| English → French | 69.1 | 67.6 |
| French → English | 66.6 | 65.9 |
| English → German | 62.7 | 61.1 |
| English → Swahili | 56.8 | |
| English → Russian | 54.0 | 53.7 |
| English → Croatian | 58.1 | |
| English → Arabic | 54.4 | |
| Chinese → English | 52.7 | 51.0 |
| Japanese → English | 47.9 | |
| Hindi → English | 45.2 | |

The int8 models score the same as fp32 (median difference 0.0 chrF on 200 sentences per pair). Every pair's score is
in the [model card](https://huggingface.co/olaverse/YellowMIST-Translate-OPUS-MT).

## Limits

- Each version pins the models it uses; a new version can add pairs or replace a model with a better one.
- Each sentence is translated on its own with greedy decoding, so context across sentences is not used.
- Long sentences are cut into pieces of about 100 words.
- Quality varies a lot by pair; check the score for yours.
