# Rust

The `yellowmist` crate runs the same models as the Python and JavaScript packages, with the same results: next-word
suggestions, punctuation and capitals, the language of every word, and word boundaries for Thai, Lao, Khmer and
Burmese, autocorrect with tone marks and accents, and translation.

```toml
[dependencies]
yellowmist = "0.3"
```

```rust
use yellowmist::{Size, SuggestOptions, SwitchOptions, TranslateOptions};

fn main() -> yellowmist::Result<()> {
    // next word
    let s = yellowmist::suggest("I will see you tomor", "eng_Latn")?;
    println!("{} ({}, {:.2})", s.text, s.source, s.score);

    // punctuation and capitals
    println!("{}", yellowmist::punct("how are you doing today i hope all is well", "eng_Latn")?);

    // the language of every word, among the languages this user writes
    for w in yellowmist::switch_langs("I dey come, abeg wait small", &["pcm_Latn", "eng_Latn"])? {
        println!("{} {} {:.2}", w.text, w.lang, w.score);
    }

    // word boundaries
    println!("{:?}", yellowmist::segment("สวัสดีครับวันนี้อากาศดี", "tha_Thai")?);

    // autocorrect and tone marks: the whole text, or fixes one by one
    println!("{}", yellowmist::mend("Mo fe lo si oja lola", "yor_Latn")?.suggestion);
    let text = "I recieve teh letter yesterday";
    let fixes = yellowmist::check(text, "eng_Latn")?;           // byte offsets, kind, before, after
    println!("{}", yellowmist::apply(text, &fixes));

    // translation (no direct model: it goes through English)
    println!("{}", yellowmist::translate("Good morning, how are you?", "eng_Latn", "fra_Latn")?);
    let o = TranslateOptions { size: Size::Mini, ..Default::default() };
    println!("{}", yellowmist::translate_with("Good morning", "eng_Latn", "deu_Latn", &o)?);
    println!("{:?}", yellowmist::translate_pairs(false));   // the built-in pairs (true: with opt-in ones)
    Ok(())
}
```

## Options

| Call | Options |
|---|---|
| `suggest_with(text, lang, &SuggestOptions {..})` | `eagerness`, `cutoff`, `bigram_cutoff`, `min_chars`, `fallback`, `precision`, `region`, `model`, `revision` |
| `switch_with(text, &SwitchOptions {..})` | `langs`, `region`, `sensitivity`, `precision`, `model`, `revision` |
| `punct_with(text, lang, &Options {..})`, `segment_with(..)` | `precision`, `region`, `model`, `revision` |
| `mend_with(text, lang, &MendOptions {..})`, `flag_with(..)` | `restore`, `kinds`, `eagerness`, `mode`, `threshold`, `margin`, `restore_confidence`, `precision`, `region`, `model`, `revision` |
| `check_with(text, lang, &MendOptions {..}, range)` | as `mend_with`, plus `range`: `Some((start, end))` in bytes |
| `translate_with(text, from, to, &TranslateOptions {..})` | `size` (`Size::Auto`, `Standard`, `Mini`), `pivot`, `allow_opt_in`, `punct`, `precision`, `model`, `revision` ([Translation](translation.md)) |

`ignore(&[..], lang)`, `unignore` and `ignored` work as in the other packages
([Autocorrect](autocorrect.md#words-never-changed)).

## Memory

Loaded models stay under one memory limit, 512 MB by default (`YELLOWMIST_MAX_MEMORY_MB`); the ones used longest ago
are freed first, never one a call is still running on ([Memory](getting-started.md#memory)).

```rust
yellowmist::set_memory_limit(Some(256.0));          // MB; None or 0.0: no limit
for m in yellowmist::loaded() {                     // task, model, precision, mb, last_used (seconds)
    println!("{} {} {:.0} MB", m.task, m.model, m.mb);
}
yellowmist::unload_where(Some("translate"), None);  // one task's models; (None, Some("hau_Latn")): a language's
yellowmist::unload();                               // all of them
```

`yellowmist::languages("glide")` lists the languages of a task, and `yellowmist::prefer("eng_Latn", Some("EU"), None)`
serves a language from another region's model, as in the other packages ([Choosing a region](models.md#choosing-a-region)).

## Models and the cache

Models download once from the Hugging Face Hub, at the revision the crate version pins, into `YELLOWMIST_CACHE`
(default: your platform's cache folder), and run offline afterwards. `HF_ENDPOINT` points at another host.
`YELLOWMIST_THREADS` sets ONNX Runtime's threads.

ONNX Runtime comes from the [`ort`](https://crates.io/crates/ort) crate, which downloads its native library when you
build. On Linux that needs `pkg-config` and OpenSSL headers (`apt install pkg-config libssl-dev`).
