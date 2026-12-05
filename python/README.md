# yellowmist

Tiny on-device text models for every language your users type. Punctuation and capitals, the language of every word
in mixed text, and word boundaries for scripts without spaces, in 100+ languages. Everything runs locally with
onnxruntime: no API key, no server, and no text leaves the machine.

```bash
pip install yellowmist
```

```python
import yellowmist as ym

ym.punct("e kaaro bawo ni ṣe wa", "yor_Latn")
# punctuation and capitals, in the language's own marks (। for Hindi, ። for Amharic, ، and ؟ for Arabic script)

ym.switch("Yaar aaj office mein bahut meetings thi", langs=["hin_Latn", "eng_Latn"])
# [Word(text='Yaar', lang='hin_Latn', score=...), Word(text='aaj', ...), Word(text='office', lang='eng_Latn', ...), ...]

ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")
# ['ภาษาไทย', 'ไม่', 'มี', 'ช่องว่าง', 'ระหว่าง', 'คำ']

ym.suggest("Nitakupigia simu bada", "swh_Latn")
# Suggestion(text=..., source='glide' or 'bigram', score=...)   text is "" when nothing is confident enough
```

From the command line:

```bash
yellowmist punct "sannu da zuwa yaya aiki" --lang hau_Latn
yellowmist switch "Niko busy sana leo" --langs swh_Latn,eng_Latn
yellowmist segment "ຂ້ອຍຮັກພາສາລາວ" --lang lao_Laoo
yellowmist languages punct
```

## Languages

Languages are FLORES-style labels: a three-letter language code and the script, such as `swh_Latn`, `arb_Arab`,
`hin_Deva` or `hin_Latn` (romanised Hindi). `ym.languages("punct")` lists every label a task supports. The right
regional model is chosen from the label, downloaded once (about 15 MB) and cached.

| Task | What it does | Status |
|---|---|---|
| `punct` | punctuation and capitals for lowercased, unpunctuated text | stable |
| `switch` | the language of every word | stable |
| `segment` | word boundaries for Thai, Lao, Khmer, Burmese | stable |
| `suggest` | next-word and phrase suggestions for the text typed so far | beta: good on written text, weak on chat |

## Tips

- **Switch: name the user's languages** with `langs=[...]` when your app knows them. It is much more accurate than
  choosing among every language of a region, and Latin-script text needs it (or `region=`), because five regions use
  Latin script.
- **Load early:** `ym.preload("punct", lang="yor_Latn")` at app start makes the first call fast.
- **Offline:** after the first download, set `HF_HUB_OFFLINE=1`. `YELLOWMIST_CACHE` chooses the cache folder.
- **Precision:** models run in int8 by default where it matches the full model; pass `precision="fp32"` to force full
  precision.

## Your own models

Fine-tuned a model (for example with `yellowmist.train`, see the notebook) or want a different one? Pass it per call
with `model=` (a Hub repo id or a local folder), or register it once for its languages:

```python
ym.punct("e kaaro bawo ni", "yor_Latn", model="you/yellowmist-punct-yor")     # this call only
ym.register("switch", "./my-switch")                                           # its languages now use it
ym.switch("Mo fẹ́ go to the market", langs=["yor_Latn", "eng_Latn"])
```

`pip install "yellowmist[train]"` adds `yellowmist.train`: continue pretraining an encoder on your text, fine-tune
Switch or punctuation, and export the result in this library's format.

## Versions

Each release pins exact model versions, so your results do not change under you. Upgrading the package brings the
newest models.

## Licence

Apache-2.0, for the code and the models.
