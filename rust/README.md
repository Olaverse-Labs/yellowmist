# yellowmist (Rust)

Tiny on-device text models for hundreds of languages, from [Olaverse](https://huggingface.co/olaverse): next-word and
phrase suggestions (Glide), punctuation and capitals (Punct), the language of every word in mixed text (Switch) and
word boundaries for Thai, Lao, Khmer and Burmese (Segment). The same models, settings and results as the Python and
JavaScript packages (`pip install yellowmist`, `npm install yellowmist`).

```toml
[dependencies]
yellowmist = "0.1"
```

```rust
fn main() -> yellowmist::Result<()> {
    let s = yellowmist::suggest("I will see you at the", "eng_Latn")?;
    println!("{} ({}, {:.2})", s.text, s.source, s.score);
    println!("{}", yellowmist::punct("how are you doing today i hope all is well", "eng_Latn")?);
    for w in yellowmist::switch_langs("I dey come, abeg wait small", &["pcm_Latn", "eng_Latn"])? {
        println!("{} {} {:.2}", w.text, w.lang, w.score);
    }
    println!("{:?}", yellowmist::segment("สวัสดีครับวันนี้อากาศดี", "tha_Thai")?);
    Ok(())
}
```

- Models download once from the Hugging Face Hub at the revision this crate version pins, into `YELLOWMIST_CACHE`
  (default: your platform's cache folder), and run offline afterwards.
- Languages use FLORES-style labels (`yor_Latn`, `hin_Deva`); `yellowmist::languages("glide")` lists them.
- `yellowmist::prefer("eng_Latn", Some("EU"), None)` serves a language from another region's model.
- `suggest_with`, `switch_with`, `punct_with` and `segment_with` take options: precision, region, your own model
  (a Hub repo id or a local folder), and for suggestions `eagerness`, `cutoff`, `bigram_cutoff` and `min_chars`.
- ONNX Runtime comes from the [`ort`](https://crates.io/crates/ort) crate, which downloads its native library when you
  build (on Linux it needs `pkg-config` and OpenSSL headers, e.g. `apt install pkg-config libssl-dev`).
  `YELLOWMIST_THREADS` sets its threads.

Autocorrect with tone marks and accents: `mend`, `flag`, and `check` + `apply` for editors.

Licence: Apache-2.0. The models' licences are on their model cards.
