# Models and benchmarks

All models are on Hugging Face under [olaverse](https://huggingface.co/olaverse), Apache-2.0.

| Model | Repos | Languages | Size |
|---|---|---|---|
| Encoder (to fine-tune) | `YellowMIST-Encoder-15M-<REGION>` | 12 regions | 15M parameters |
| Punctuation and capitals | `YellowMIST-Punct-1.0-<REGION>` | 356 | about 16 MB int8 |
| Language of every word | `YellowMIST-Switch-1.0-<REGION>` | 475 | about 16 MB int8 |
| Word boundaries | `YellowMIST-Segment-1.0-SEA` | 4 | about 16 MB int8 |
| Next-word suggestions | `YellowMIST-Glide-1.0-<REGION>` | 475 | about 16 MB int8 |
| Autocorrect and tone marks (beta) | `YellowMIST-Mend-1.0` | 307 | about 12 MB int8, plus a word list per language |

Regions: WA (West Africa), ESA (Central, East and Southern Africa), AMR (Americas), AP (Asia-Pacific, Latin script),
EU (Europe), AR (Arabic script), INN (North Indic), INS (South Indic), CY (Cyrillic), ET (Ethiopic), OA (Greek, Hebrew,
Georgian, Armenian, Thaana and more) and SEA (Thai, Lao, Khmer, Burmese, Tibetan).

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
- [Suggestions](suggestions.md): beta; per-language results in the model cards.
- [Autocorrect](autocorrect.md): beta; per-language modes and results in the model card.

All scores are on held-out text the models never saw in training. Speed on phones has not been measured yet.
