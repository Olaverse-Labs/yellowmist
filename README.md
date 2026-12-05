<p align="center"><img src=".github/assets/yellowmist-banner.png" alt="YellowMIST: tiny on-device text models for every language" width="100%"></p>

# YellowMIST

Tiny on-device text models for every language your users type. Punctuation and capitals, the language of every word
in mixed text, word boundaries for scripts without spaces, next-word suggestions and autocorrect with tone marks
(beta), in 100+ languages. Models of about 16 MB run inside your app with ONNX Runtime: no server, no API key, and the text never
leaves the device.

```bash
pip install yellowmist        # Python
npm install yellowmist        # JavaScript: browser and Node
```

```python
import yellowmist as ym

ym.punct("e kaaro bawo ni ise ati ebi re", "yor_Latn")
ym.switch("Yaar aaj office mein bahut meetings thi", langs=["hin_Latn", "eng_Latn"])
ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")
```

**Documentation:** [olaverse-labs.github.io/yellowmist](https://olaverse-labs.github.io/yellowmist/)

## What is in this repository

| Folder | What it is |
|---|---|
| [`python/`](python) | the `yellowmist` Python package, its command line, and `yellowmist[train]` for fine-tuning |
| [`js/`](js) | the `yellowmist` npm package (browser and Node), same API |
| [`plugins/tiptap/`](plugins/tiptap) | `yellowmist-tiptap`: ghost text, autocorrect underlines and punctuation restore for TipTap and ProseMirror |
| [`playground/`](playground) | the in-browser playground (a static Hugging Face Space) |
| [`notebooks/`](notebooks) | the fine-tuning notebook (continue pretraining, fine-tune a task, export, share) |
| [`docs/`](docs) | the documentation site (MkDocs) |

## Models

All models are on Hugging Face under [olaverse](https://huggingface.co/olaverse): `YellowMIST-Punct-1.0-<REGION>`,
`YellowMIST-Switch-1.0-<REGION>`, `YellowMIST-Segment-1.0-SEA`, `YellowMIST-Glide-1.0-<REGION>`,
`YellowMIST-Mend-1.0` and the encoders `YellowMIST-Encoder-15M-<REGION>`. Each card reports results on held-out text.

## Development

```bash
cd python && pip install -e ".[dev]" && pytest          # Python
cd js && npm install && npm test                         # JavaScript
```

YellowMIST is part of the [Olaverse SDK](https://github.com/Olaverse-Labs/olaverse) family. Apache-2.0.
