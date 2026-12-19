# API reference

This page is a summary. The full reference, with every argument, return value and error, is in
[Python API](api/python.md), [JavaScript API](api/js/index.md), [Rust API](api/rust.md) and the
[editor plugin API](api/tiptap/index.md).

The Python and JavaScript packages share names and options. In JavaScript every task returns a Promise and options
go in a final object (`{ langs, precision, model }`).

## Tasks

| Python | JavaScript | Returns |
|---|---|---|
| `punct(text, lang)` | `punct(text, lang, opts)` | the text with punctuation and capitals |
| `switch(text, langs=None, region=None)` | `switch(text, { langs, region })` / `switchLangs` | `[Word(text, lang, score)]` |
| `segment(text, lang)` | `segment(text, lang, opts)` | `[word, ...]` |
| `suggest(text, lang)` | `suggest(text, lang, opts)` | `Suggestion(text, source, score)` |
| `mend(text, lang, restore=True, ...)` | `mend(text, lang, { restore, ... })` | `MendResult(text, suggestion, mode)` |
| `flag(text, lang)` | `flag(text, lang, opts)` | `[(word, flagged), ...]` |
| `check(text, lang, kinds=..., range=...)` | `check(text, lang, { kinds, range, ... })` | `[Fix(start, end, before, after, kind), ...]` |
| `apply(text, fixes)` | `apply(text, fixes)` | the text with those fixes made |
| `ignore(*words, lang=None)`, `unignore(...)`, `ignored(lang=None)` | `ignore(words, lang?)`, `unignore(...)`, `ignored(lang?)` | words autocorrect never changes |
| `translate(text, src, tgt, size=, pivot=, allow_opt_in=)` | `translate(text, { from, to, size, pivot, allowOptIn })` | the translated text ([Translation](translation.md)) |
| `translate_pairs(include_opt_in=None)` | `translatePairs(includeOptIn?)` | `["eng_Latn>fra_Latn", ...]` |
| `translate_sizes(src, tgt)` | `translateSizes(from, to)` | `["standard", "mini"]`, `["standard"]` or `["mini"]` |
| `unload(task=None, lang=None)` | `unload({ task, lang })` | frees loaded models (all, one task's, or a language's); returns how many |
| `loaded()` | `loaded()` | the models in memory: task, model, precision, MB, seconds since last use |
| `set_memory_limit(mb)`, `memory_limit()` | `setMemoryLimit(mb)`, `memoryLimit()` | most memory the loaded models may take together ([Memory](getting-started.md#memory)) |

Every task also takes:

| Option | Default | What it does |
|---|---|---|
| `precision` | `"auto"` | `"auto"`, `"int8"` or `"fp32"` |
| `model` | built-in | your own model: Hub repo id, local folder (Python) or base URL (JavaScript) |
| `revision` | `"main"` | Hub revision of `model` |
| `region` | the language's default | a region code (`"WA"`, `"EU"`, ...) whose model should serve this call (not `translate`, which picks its model by pair); see [Choosing a region](models.md#choosing-a-region) |

Task settings (each defaults to the language's calibrated value; see the task pages):

| Task | Python | JavaScript |
|---|---|---|
| `suggest` | `eagerness`, `cutoff`, `bigram_cutoff`, `min_chars`, `fallback` | `eagerness`, `cutoff`, `bigramCutoff`, `minChars`, `fallback` |
| `mend` | `eagerness`, `mode`, `threshold`, `margin`, `restore_confidence`, `restore`, `kinds` | `eagerness`, `mode`, `threshold`, `margin`, `restoreConfidence`, `restore`, `kinds` |
| `check` | `kinds`, `range`, `eagerness`, `threshold`, `margin`, `restore_confidence` | `kinds`, `range`, `eagerness`, `threshold`, `margin`, `restoreConfidence` |
| `flag` | `eagerness`, `threshold` | `eagerness`, `threshold` |
| `switch` | `langs`, `region`, `sensitivity` | `langs`, `region`, `sensitivity` |

`eagerness` (0–1, default 0.5 = calibrated) is one knob for how many suggestions or corrections appear; the other
settings win over it. Punctuation and word boundaries have no thresholds; `switch` returns a score for every word, so you can set your own
bar on it.

## Helpers

| Python | JavaScript | What it does |
|---|---|---|
| `languages(task)` | `languages(task)` | every language label a task supports |
| `tasks()` | `tasks()` | `{task: stability}` for this version |
| `suggest_settings(lang)` | `suggestSettings(lang)` | the calibrated suggestion settings for a language |
| `preload(task, lang=..., region=..., model=...)` | `preload(task, { lang, region, model })` | download and load ahead of time |
| `register(task, source, languages=None)` | `register(task, source, { languages })` | use your own model for its languages |
| `prefer(lang, region, task=None)` | `prefer(lang, region, { task })` | serve a language from another region from now on (`None`/`null` undoes it) |
| `preferences()` | `preferences()` | the choices made with `prefer`: `{task: {lang: region}}` |
| | `configure({ ort, host, store, fetch })` | runtime options |

## Command line

```bash
yellowmist punct "text" --lang yor_Latn
yellowmist switch "text" --langs hin_Latn,eng_Latn [--json]
yellowmist segment "text" --lang tha_Thai
yellowmist suggest "text typed so far" --lang eng_Latn
yellowmist languages punct
yellowmist download punct --lang yor_Latn
yellowmist translate "text" --from eng_Latn --to fra_Latn [--size mini] [--allow-opt-in] [--no-pivot] [--model ./mine]
yellowmist translate-pairs [--include-opt-in]
yellowmist export-translate Helsinki-NLP/opus-mt-en-ha --out ./en-ha [--from ... --to ...] [--targets JSON] [--push me/repo]
```

## Training (`pip install "yellowmist[train]"`)

| Function | What it does |
|---|---|
| `train.Encoder.load(region_or_repo_or_folder)` | load an encoder; `.add_languages({lang: texts})` for new languages |
| `train.continue_pretraining(enc, texts, steps=2000)` | keep pretraining on your text |
| `train.finetune_switch(enc, texts, steps=3000)` | code-switching detector for your languages |
| `train.finetune_punct(enc, texts, steps=6000)` | punctuation and capitals on your text |
| `model.save(folder)` | weights + ONNX export, ready for `register` / `model=` |
| `train.push_to_hub(folder, repo_id)` | upload as a Hub model repo (private by default) |
