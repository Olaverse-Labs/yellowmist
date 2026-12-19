# Rust API

The full reference for the `yellowmist` crate is on docs.rs:
[docs.rs/yellowmist](https://docs.rs/yellowmist/latest/yellowmist/). It is built from the crate's doc comments and
lists every argument, return value and error. For a guide with examples, see [Rust](../rust.md).

Every call that runs a model returns `yellowmist::Result<T>`. Each task has a short form with the defaults
(`punct(text, lang)`) and a `_with` form that takes an options struct (`punct_with(text, lang, &Options { .. })`).
Options structs implement `Default`, so set only the fields you need:

```rust
use yellowmist::{MendOptions, Precision};

let o = MendOptions { eagerness: Some(0.7), precision: Precision::Int8, ..Default::default() };
let r = yellowmist::mend_with("Mo fe lo si oja", "yor_Latn", &o)?;
println!("{}", r.suggestion);
```

## Main items

### Tasks

| Item | What it does |
|---|---|
| [`punct`](https://docs.rs/yellowmist/latest/yellowmist/fn.punct.html), `punct_with` | puts back punctuation and capitals; returns `String` |
| [`switch`](https://docs.rs/yellowmist/latest/yellowmist/fn.switch.html), `switch_langs`, `switch_with` | the language of every word; returns `Vec<Word>` |
| [`segment`](https://docs.rs/yellowmist/latest/yellowmist/fn.segment.html), `segment_with` | splits Thai, Lao, Khmer or Burmese into words; returns `Vec<String>` |
| [`suggest`](https://docs.rs/yellowmist/latest/yellowmist/fn.suggest.html), `suggest_with` | next-word or phrase suggestion; returns `Suggestion` |
| [`suggest_settings`](https://docs.rs/yellowmist/latest/yellowmist/fn.suggest_settings.html) | the calibrated suggestion settings for a language |
| [`mend`](https://docs.rs/yellowmist/latest/yellowmist/fn.mend.html), `mend_with` | autocorrect and tone marks; returns `MendResult` |
| [`check`](https://docs.rs/yellowmist/latest/yellowmist/fn.check.html), `check_with` | the fixes Mend would make; returns `Vec<Fix>` (byte offsets) |
| [`apply`](https://docs.rs/yellowmist/latest/yellowmist/fn.apply.html) | makes the fixes you pass; returns `String` |
| [`flag`](https://docs.rs/yellowmist/latest/yellowmist/fn.flag.html), `flag_with` | every word with `true` where it looks wrong |
| [`ignore`](https://docs.rs/yellowmist/latest/yellowmist/fn.ignore.html), `unignore`, `ignored` | words autocorrect never changes |
| [`translate`](https://docs.rs/yellowmist/latest/yellowmist/fn.translate.html), `translate_with` | translates text; returns `String` |
| [`translate_pairs`](https://docs.rs/yellowmist/latest/yellowmist/fn.translate_pairs.html), `translate_sizes`, `opt_in_default` | the built-in translation pairs and sizes |

### Memory, models and languages

| Item | What it does |
|---|---|
| [`loaded`](https://docs.rs/yellowmist/latest/yellowmist/fn.loaded.html) | the models in memory, as `Vec<LoadedModel>` |
| [`unload`](https://docs.rs/yellowmist/latest/yellowmist/fn.unload.html), `unload_where` | frees every model, or one task's or one language's; returns how many |
| [`set_memory_limit`](https://docs.rs/yellowmist/latest/yellowmist/fn.set_memory_limit.html), `memory_limit` | the most memory the loaded models may take together |
| [`languages`](https://docs.rs/yellowmist/latest/yellowmist/fn.languages.html) | every language label a task supports |
| [`prefer`](https://docs.rs/yellowmist/latest/yellowmist/fn.prefer.html), `preferences` | serve a language from another region's model |

### Types

| Item | What it is |
|---|---|
| [`Options`](https://docs.rs/yellowmist/latest/yellowmist/struct.Options.html) | options for `punct_with` and `segment_with` |
| [`SwitchOptions`](https://docs.rs/yellowmist/latest/yellowmist/struct.SwitchOptions.html), [`Word`](https://docs.rs/yellowmist/latest/yellowmist/struct.Word.html) | options and result of `switch_with` |
| [`SuggestOptions`](https://docs.rs/yellowmist/latest/yellowmist/struct.SuggestOptions.html), [`Suggestion`](https://docs.rs/yellowmist/latest/yellowmist/struct.Suggestion.html) | options and result of `suggest_with` |
| [`MendOptions`](https://docs.rs/yellowmist/latest/yellowmist/struct.MendOptions.html), [`MendResult`](https://docs.rs/yellowmist/latest/yellowmist/struct.MendResult.html), [`Fix`](https://docs.rs/yellowmist/latest/yellowmist/struct.Fix.html), [`Kind`](https://docs.rs/yellowmist/latest/yellowmist/enum.Kind.html) | options and results of `mend_with`, `check_with` and `flag_with` |
| [`TranslateOptions`](https://docs.rs/yellowmist/latest/yellowmist/struct.TranslateOptions.html), [`Size`](https://docs.rs/yellowmist/latest/yellowmist/enum.Size.html) | options of `translate_with` |
| [`Precision`](https://docs.rs/yellowmist/latest/yellowmist/enum.Precision.html) | `Auto`, `Int8` or `Fp32` |
| [`LoadedModel`](https://docs.rs/yellowmist/latest/yellowmist/struct.LoadedModel.html) | one entry of `loaded()` |
| [`Error`](https://docs.rs/yellowmist/latest/yellowmist/enum.Error.html), [`Result`](https://docs.rs/yellowmist/latest/yellowmist/type.Result.html) | the error type and `Result` alias |

## Errors

| Variant | When |
|---|---|
| `Error::YellowMist(msg)` | a wrong language, region, task or translation pair, or an option out of range (`eagerness`, `sensitivity`, `mode`). The message says what is available. |
| `Error::Download(file, reason)` | a model file could not be downloaded |
| `Error::Onnx(e)` | ONNX Runtime could not load or run a model |
| `Error::Tokenizer(msg)` | the suggestion model's tokenizer failed |
| `Error::Io(e)` | a file could not be read, e.g. in a local model folder |
| `Error::Json(e)` | a model's JSON file could not be parsed |

## From Python to Rust

Python keyword arguments become fields of the options struct. Unset fields keep the defaults, as in Python.

| Python | Rust |
|---|---|
| `precision="auto"`, `"int8"`, `"fp32"` | `precision: Precision::Auto`, `Precision::Int8`, `Precision::Fp32` |
| `model="you/repo"`, `revision="v1"` | `model: Some("you/repo".into())`, `revision: Some("v1".into())` |
| `region="WA"` | `region: Some("WA".into())` |
| `switch(text, langs=[...])` | `switch_langs(text, &[...])`, or `SwitchOptions { langs: Some(vec![...]), .. }` |
| `sensitivity=0.7`, `eagerness=0.7`, `threshold=...` | `Some(0.7)` in the matching field |
| `suggest(..., bigram_cutoff=None)` (fallback off) | `bigram_cutoff: Some(None)` |
| `suggest(..., fallback=False)` | `fallback: Some(false)` |
| `mend(..., kinds=["spelling"])` | `kinds: Some(vec![Kind::Spelling])` |
| `check(..., range=(a, b))` | `check_with(text, lang, &o, Some((a, b)))`; offsets are **bytes**, not characters |
| `translate(text, src, tgt, size="mini")` | `TranslateOptions { size: Size::Mini, .. }` |
| `translate(..., punct="auto")`, `True`, `False` | `punct: None`, `Some(true)`, `Some(false)` |
| `translate(..., pivot=False, allow_opt_in=True)` | `pivot: false`, `allow_opt_in: true` |
| `translate_pairs(include_opt_in=None)` | `translate_pairs(opt_in_default())` |
| `unload(task="translate", lang=None)` | `unload_where(Some("translate"), None)`; `unload()` frees all |
| `set_memory_limit(None)` | `set_memory_limit(None)` |
| `prefer(lang, region, task=None)` | `prefer(lang, Some(region), None)`; `None` for the region undoes it |
| `ignore("a", "b", lang=None)` | `ignore(&["a", "b"], None)` |
| `YellowMistError` | `Error::YellowMist` |

Not in the crate: `register`, `preload`, `tasks()` and training. Use `model:` in the options struct for your own
model, and the Python package to train one.
