# Models and benchmarks

All models are on Hugging Face under [olaverse](https://huggingface.co/olaverse), Apache-2.0.

| Model | Repo | Languages | Size |
|---|---|---|---|
| Encoder (to fine-tune) | `YellowMIST-Encoder-15M-<REGION>` | 12 regions | 15M parameters |
| Punctuation and capitals | `YellowMIST-Punct-1.0` (a folder per region) | 475 | about 16 MB int8 |
| Language of every word | `YellowMIST-Switch-1.0` (a folder per region) | 475 | about 16 MB int8 |
| Word boundaries | `YellowMIST-Segment-1.0-SEA` | 4 | about 16 MB int8 |
| Next-word suggestions | `YellowMIST-Glide-1.1` (a folder per region); `YellowMIST-Glide-1.0` for 48 languages | 475 | about 21 MB int8 |
| Autocorrect and tone marks | `YellowMIST-Mend-1.1` (a folder per language group: AFRICA, SCRIPTS, LATIN); `YellowMIST-Mend-1.0` for 54 languages | 307 | about 40 MB int8 (1.1) or 12 MB (1.0), plus a word list per language |
| Translation | `YellowMIST-Translate-OPUS-MT` (Helsinki-NLP OPUS-MT, converted; a folder per pair and size) | English ↔ 58 (157 opt-in), 139 direct pairs | about 36 MB (mini) to 170 MB int8 |

Regions: WA (West Africa), ESA (Central, East and Southern Africa), AMR (Americas), AP (Asia-Pacific, Latin script),
EU (Europe), AR (Arabic script), INN (North Indic), INS (South Indic), CY (Cyrillic), ET (Ethiopic), OA (Greek, Hebrew,
Georgian, Armenian, Thaana and more) and SEA (Thai, Lao, Khmer, Burmese, Tibetan).

## Choosing a region

Many languages are in more than one regional model. English, for example, is in five: West Africa, Central, East
and Southern Africa, the Americas, Asia-Pacific and Europe. The library serves each language from the region where it
does best on our benchmarks (English suggestions come from the Americas model). You can choose another, for example
the region your users write in, so the model also knows the languages they mix with English:

```python
ym.suggest("I go see you for ", "eng_Latn", region="WA")     # one call
ym.prefer("eng_Latn", "WA")                                  # from now on, for every task whose WA model has English
ym.prefer("eng_Latn", "WA", task="glide")                    # ... or for one task
ym.prefer("eng_Latn", None)                                  # back to the default
```

```js
await ym.suggest("I go see you for ", "eng_Latn", { region: "WA" });
ym.prefer("eng_Latn", "WA");
ym.prefer("eng_Latn", "WA", { task: "glide" });
ym.prefer("eng_Latn", null);
```

Task names for `task`: `punct`, `switch`, `segment`, `glide` (suggestions) and `mend` (autocorrect).
`ym.languages(task)` lists each task's languages, and a region that does not cover a language gives an error naming
its default. A language served from another region uses that model's calibrated settings for it where there are
some, and the model's defaults otherwise, so check the results on your own text. `model=` (your own model) wins
over both.

## How the models are built

- **Encoders:** a 15M-parameter character model per region (the Dew hybrid: Gated DeltaNet and attention layers),
  trained on up to 8 billion characters of the YellowMIST corpus with masked-character prediction.
- **Task models** fine-tune an encoder with a small head per character. Reading characters, not tokens, means
  unusual spellings, missing tone marks and typos never break a tokenizer.
- **Exports:** fixed-length ONNX (256 characters) with a padding mask, in fp32 and int8. Each export is checked
  against PyTorch on held-out text: fp32 matches exactly, and int8 is used only where it agrees on at least 99% of
  characters. The 8-bit files are weight-only (weights in 8 bits, maths in full precision), so every ONNX Runtime
  build, in Python, the browser or on a phone, gives the same numbers.

## Benchmarks

The task pages have the details:

- [Punctuation](punctuation.md): ahead of an XLM-RoBERTa model 18 times larger in 8 of 10 regions it covers.
- [Language of every word](code-switching.md): 95.2% on LinCE Spanish–English and 94.1% on Hindi–English.
- [Word boundaries](segmentation.md): level with the standard open tools for Thai, Lao and Burmese.
- [Suggestions](suggestions.md): stable; per-language results in the model cards.
- [Autocorrect](autocorrect.md): per-language modes and results in the model card.
- [Translation](translation.md): chrF on FLORES-200 for every pair in the model card; pairs below 35 are opt-in.

All scores are on held-out text the models never saw in training.
