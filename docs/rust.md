# Rust

The `yellowmist` crate runs the same models as the Python and JavaScript packages, with the same results: next-word
suggestions, punctuation and capitals, the language of every word, and word boundaries for Thai, Lao, Khmer and
Burmese, and autocorrect with tone marks and accents.

```toml
[dependencies]
yellowmist = "0.1"
```

```rust
use yellowmist::{SuggestOptions, SwitchOptions};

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

`ignore(&[..], lang)`, `unignore`, `ignored` and `unload()` work as in the other packages
([Autocorrect](autocorrect.md#words-never-changed)).

`yellowmist::languages("glide")` lists the languages of a task, and `yellowmist::prefer("eng_Latn", Some("EU"), None)`
serves a language from another region's model, as in the other packages ([Choosing a region](models.md#choosing-a-region)).

## Models and the cache

Models download once from the Hugging Face Hub, at the revision the crate version pins, into `YELLOWMIST_CACHE`
(default: your platform's cache folder), and run offline afterwards. `HF_ENDPOINT` points at another host.
`YELLOWMIST_THREADS` sets ONNX Runtime's threads.

ONNX Runtime comes from the [`ort`](https://crates.io/crates/ort) crate, which downloads its native library when you
build. On Linux that needs `pkg-config` and OpenSSL headers (`apt install pkg-config libssl-dev`).
