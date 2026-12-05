# Your own models

Use a model you fine-tuned, or a different published one, for any task.

## For one call

Pass `model=` with a Hub repo id or a local folder (Python), or a Hub repo id or a base URL (JavaScript):

```python
ym.punct("e kaaro bawo ni", "yor_Latn", model="you/yellowmist-punct-yor")
ym.switch("Mo fẹ́ go to the market", model="./my-switch", langs=["yor_Latn", "eng_Latn"])
```

```js
await ym.punct("e kaaro bawo ni", "yor_Latn", { model: "you/yellowmist-punct-yor" });
await ym.switch("Mo fẹ́ go to the market", { model: "https://cdn.example.com/my-switch", langs: ["yor_Latn", "eng_Latn"] });
```

`revision=` pins a branch, tag or commit of a Hub repo.

## For a set of languages

`register` makes a model serve its languages from then on, ahead of the built-in models. The languages are read from
the model's own files:

```python
ym.register("switch", "./my-switch")
ym.switch("Mo fẹ́ go to the market", langs=["yor_Latn", "eng_Latn"])   # uses ./my-switch
```

```js
await ym.register("switch", "you/yellowmist-switch-yor-eng");
```

## Fine-tune on your text

```bash
pip install "yellowmist[train]"
```

```python
from yellowmist import train as T

enc = T.Encoder.load("WA")                                  # a region's encoder
enc.add_languages({"xyz_Latn": my_texts})                   # only for a language it has not seen
T.continue_pretraining(enc, {"yor_Latn": yo, "eng_Latn": en}, steps=2000)
sw = T.finetune_switch(enc, {"yor_Latn": yo, "eng_Latn": en}, steps=3000)
sw.save("my-switch")                                        # weights + ONNX export, ready for ym.register
T.push_to_hub("my-switch", "you/yellowmist-switch-yor-eng")
```

`T.finetune_punct(enc, {"yor_Latn": texts})` trains punctuation and capitals the same way. Texts are
`{language label: [paragraphs]}`.

The [fine-tuning notebook](notebook.ipynb) ([open in Colab](https://colab.research.google.com/github/Olaverse-Labs/yellowmist/blob/main/notebooks/finetune_yellowmist.ipynb))
walks through the whole thing on a free Colab GPU in about 20 minutes.

!!! tip "More text helps most"
    Going from 2M to 20M characters per language lifted one of our punctuation models by 7 points on average, and up
    to 15 for some languages.
