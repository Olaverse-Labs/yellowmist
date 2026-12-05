# Autocorrect and tone marks (coming soon)

!!! info "Not in 0.1"
    Autocorrect is being rebuilt as one model per region, like next-word suggestions, and will arrive in a later
    release. Calling `mend` or `flag` in 0.1 raises a clear "coming in a later release" error. The API below is what
    it will look like.

Fixes typos and real-word errors, and puts back missing tone marks and accents, in 307 languages, with one model.

```python
r = ym.mend("Mo fe lo si oja lati ra eja", "yor_Latn")
print(r.suggestion)   # the corrected text
print(r.text)         # what to show: the correction in "auto" languages, the input otherwise
print(r.mode)         # "auto", "suggest" or "off"

ym.flag("Ich freue mich sehr, Sie heute zu sehn", "deu_Latn")   # spell-check view: [(word, flagged), ...]
```

```js
const r = await ym.mend("Toi muon di cho mua ca", "vie_Latn");
```

## Modes

Each language has a calibrated mode:

- **auto:** reliable enough to apply automatically.
- **suggest:** offer the change (for example, underline the word) and let the user accept it.
- **off:** not reliable enough for this language yet; `suggestion` is still returned for reference.

## How it works

The model flags words that look wrong, scores nearby words from the language's word list (edit distance up to 2),
and changes a word only when the best candidate clearly beats what was typed. Words that are a common spelling as
typed are protected. A second pass puts back tone marks and accents where the model is confident, keeping any marks
the person typed.

!!! warning "Beta"
    Mend is calibrated to break very few correct words, so it fixes fewer than a heavier spell checker would. Results
    per language are in the model card: `olaverse/YellowMIST-Mend-1.0`.
