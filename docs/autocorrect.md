# Autocorrect and tone marks

Fixes typos and real-word errors, and puts back missing tone marks and accents, in 307 languages. Mend 1.1 (three
models, one per language group) serves 253 of them; the other 54 stay on Mend 1.0, which breaks fewer correct words there.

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

## Fixes one by one, for editors

`check` returns the fixes as edits, in order and never overlapping, so an editor can underline each one and let the
person accept or reject it. `apply` makes the accepted ones.

```python
fixes = ym.check("I recieve teh letter yesterday", "eng_Latn")
# [Fix(start=2, end=9, before='recieve', after='receive', kind='spelling'), ...]
ym.apply("I recieve teh letter yesterday", fixes)          # make them all, or pass only the accepted ones
```

```js
const fixes = await ym.check(text, "eng_Latn");
const fixed = ym.apply(text, fixes.filter(f => accepted(f)));
```

```rust
let fixes = yellowmist::check(text, "eng_Latn")?;
let fixed = yellowmist::apply(text, &fixes);
```

Each fix has `start` and `end` (where it is in your text), `before`, `after` and `kind`:

| `kind` | What changed |
|---|---|
| `"spelling"` | a word that is not a word (a typo) |
| `"context"` | a real word used wrongly |
| `"accents"` | tone marks or accents put back |

Offsets are each language's own string positions: characters (code points) in Python, string indices in
JavaScript (what editors such as ProseMirror use), byte offsets in Rust. `apply` skips a fix whose `before` no longer
matches the text at its place, so fixes from an older version of the text are never applied in the wrong spot.

### Only part of the text

`range` checks only the words overlapping it (for example the sentence being typed), while the model still reads
the rest of the text as context. Parts of a long document far from the range are skipped, which is faster.

```python
ym.check(text, "yor_Latn", range=(120, 180))
```

```js
await ym.check(text, "yor_Latn", { range: [120, 180] });
```

### Only some kinds of fix

`kinds` limits the fixes to some kinds, in `check` and in `mend`. For example, only put back tone marks, never
change spellings:

```python
ym.check(text, "yor_Latn", kinds=["accents"])
ym.mend(text, "yor_Latn", kinds=["spelling", "context"])     # corrections only, no tone marks
```

```js
await ym.check(text, "yor_Latn", { kinds: ["accents"] });
```

### Words never changed

Names, slang and brand names can be corrected again and again. `ignore` keeps them as typed in `check`, `mend` and
`flag`: no correction, no tone marks added. Case does not matter.

```python
ym.ignore("Olumide", "Naija")                    # every language
ym.ignore("oja", lang="yor_Latn")                # one language
ym.unignore("Naija")
ym.ignored("yor_Latn")                           # the list: every-language words plus this language's
```

```js
ym.ignore(["Olumide", "Naija"]);
ym.ignore("oja", "yor_Latn");
```

```rust
yellowmist::ignore(&["Olumide", "Naija"], None);
yellowmist::ignore(&["oja"], Some("yor_Latn"));
```

The list lives in memory: save `ignored()` and pass it to `ignore` when your app starts.

## Freeing memory

`unload()` frees every loaded model (they load again on the next call); `unload(task="mend")` frees only
autocorrect's. It is useful in the browser and on phones when autocorrect or suggestions are switched off. Loaded
models also stay under a memory limit (512 MB by default; see [Memory](getting-started.md#memory)).

```python
ym.unload()
```

```js
await ym.unload();
```

## Modes

Each language has a calibrated mode:

- **auto:** reliable enough to apply automatically.
- **suggest:** offer the change (for example, underline the word) and let the user accept it.
- **off:** not reliable enough for this language yet; `suggestion` is still returned for reference.

## More or fewer corrections

`eagerness` is one knob from 0 to 1. At 0.5 each language uses its calibrated settings; higher fixes and restores
more, lower changes less. Above 0.75 it also stops protecting words that are common as typed, so tone marks go back
on common unmarked words ("Mo fe lo si oja" → "Mo fẹ lọ sí ọjà"), at the cost of more mistakes.

```python
ym.mend("Mo fe lo si oja lati ra eja", "yor_Latn", eagerness=0.9)
```

```js
await ym.mend("Toi muon di cho mua ca", "vie_Latn", { eagerness: 0.9 });
```

## Your own settings

Every calibrated setting can also be overridden per call (these win over `eagerness`):

```python
ym.mend(text, "yor_Latn", mode="auto", threshold=0.4, margin=0.5, restore_confidence=0.6)
ym.flag(text, "deu_Latn", threshold=0.4)
```

```js
await ym.mend(text, "yor_Latn", { mode: "auto", threshold: 0.4, margin: 0.5, restoreConfidence: 0.6 });
```

| Setting | What it does |
|---|---|
| `mode` | `"auto"`, `"suggest"` or `"off"`: whether `text` shows the correction |
| `threshold` | how sure the model must be that a word is wrong before trying to fix it, 0–1 |
| `margin` | how much better a fix must score than the typed word: higher means fewer, safer changes |
| `restore_confidence` / `restoreConfidence` | how sure the model must be before adding a tone mark or accent, 0–1 |

## How it works

The model flags words that look wrong, scores nearby words from the language's word list (edit distance up to 2),
and changes a word only when the best candidate clearly beats what was typed. Words that are a common spelling as
typed are protected. A second pass puts back tone marks and accents where the model is confident, keeping any marks
the person typed.

The model judges words by their letters, so a typo that still looks like a word ("reprot", "Firday", "recieve")
can slip past it. In most languages (131 of 161 calibrated) a word-list check catches these: a word that is not in
the word list, has 4 or more letters, and is one edit away from a common word goes on to be fixed, with a stricter
margin. How common the nearby word must be, and how much stricter the margin is, are calibrated per language on
held-out text. In English this fixes 47% of typos instead of 33%, at 0.3 more correct words broken per 1,000.

!!! note "Careful by design"
    Mend is calibrated to break very few correct words, so it fixes fewer than a heavier spell checker would. Results
    per language, and which model each language uses, are in the model card: `olaverse/YellowMIST-Mend-1.1`.
    `ym.prefer(lang, "ALL", "mend")` switches a language back to Mend 1.0.

The first call downloads about 40 MB for a Mend 1.1 language (8-bit model and candidate scorer), or about 12 MB for a
Mend 1.0 language, plus that language's word list, about 1 MB.