# Next-word suggestions

Suggests the next word or phrase for the text typed so far, as a keyboard does, in 475 languages.

```python
r = ym.suggest("Thank you very much for your", "eng_Latn")
print(r.text, r.source, r.score)    # text is "" when nothing is confident enough to show
```

```js
const r = await ym.suggest("Nitakupigia simu bada", "swh_Latn");
```

- Each language has calibrated settings, tuned on held-out text to save the most keystrokes while at least half of
  the suggestions shown are right. When the model has nothing confident to say, a word-list fallback may.
- `source` says which made the suggestion: `"glide"` (the model) or `"bigram"` (the word list).
- A half-typed word is finished first ("tomor" → "row"), then the next words follow while the model stays confident.

## More or fewer suggestions

`eagerness` is one knob from 0 to 1. At 0.5 each language uses its calibrated settings; higher shows more
suggestions (and shorter ones), lower shows fewer, safer ones.

```python
ym.suggest(text, "hau_Latn", eagerness=0.8)
```

```js
await ym.suggest(text, "hau_Latn", { eagerness: 0.8 });
```

## Your own settings

Every calibrated setting can also be overridden per call (these win over `eagerness`):

```python
ym.suggest(text, "eng_Latn", cutoff=0.4, bigram_cutoff=None, min_chars=3)
ym.suggest_settings("eng_Latn")      # the calibrated values
```

```js
await ym.suggest(text, "eng_Latn", { cutoff: 0.4, bigramCutoff: null, minChars: 3 });
await ym.suggestSettings("eng_Latn");
```

| Setting | What it does |
|---|---|
| `cutoff` | the model's confidence cutoff, 0–1: higher shows fewer, safer suggestions |
| `bigram_cutoff` / `bigramCutoff` | the word-list fallback's cutoff, 0–1; `None` / `null` turns the fallback off |
| `fallback` | `False` / `false`: only the model's own suggestions, never the word-list fallback (default on) |

To show only the model's own suggestions, with no word-list fallback:

```python
ym.suggest(text, "eng_Latn", fallback=False)
```

```js
await ym.suggest(text, "eng_Latn", { fallback: false });
```

```rust
yellowmist::suggest_with(text, "eng_Latn", &SuggestOptions { fallback: Some(false), ..Default::default() })?;
```
| `min_chars` / `minChars` | the shortest suggestion worth showing, in characters |

## How good is it

Share of keystrokes saved on held-out typed text varies a lot by language: about 40% for English, 17% for Hausa,
and a few percent for languages with little web text. Most languages use Glide 1.1
([`olaverse/YellowMIST-Glide-1.1`](https://huggingface.co/olaverse/YellowMIST-Glide-1.1), a folder per region);
the 48 where Glide 1.0 still does clearly better use it
([`olaverse/YellowMIST-Glide-1.0`](https://huggingface.co/olaverse/YellowMIST-Glide-1.0)). The model cards list the
languages and their results.

!!! tip "In the browser"
    Each suggestion runs the model several times (about 30 ms per keystroke on one CPU core), so in a browser call
    it from a Web Worker to keep typing smooth.
