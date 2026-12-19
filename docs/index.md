<div class="ov-hero ov-hero--banner">
  <img class="ov-hero-banner" src="assets/yellowmist-banner.png" alt="YellowMIST: tiny text models for every language your users type. They run inside your app: no server, and the text never leaves the device.">
  <h1 class="ov-hero-title ov-sr">YellowMIST</h1>
  <div class="ov-hero-install">
    <span class="ov-hero-install-label">pip install yellowmist</span>
  </div>
  <div class="ov-hero-install">
    <span class="ov-hero-install-label">npm install yellowmist</span>
  </div>
  <div class="ov-hero-install">
    <span class="ov-hero-install-label">cargo add yellowmist</span>
  </div>
  <div class="ov-hero-links">
    <a href="https://huggingface.co/spaces/olaverse/yellowmist-playground" class="md-button md-button--primary" target="_blank">Open the live playground</a>
    <a href="getting-started/" class="md-button md-button--primary">Get started</a>
    <a href="models/" class="md-button">Models and benchmarks</a>
    <a href="https://github.com/Olaverse-Labs/yellowmist" class="md-button" target="_blank">GitHub</a>
  </div>
</div>

---

## What you can do

| Task | What it does | Status | Guide |
|---|---|---|---|
| Punctuation and capitals | Puts back punctuation and capitals in text that has none (speech-to-text, chat), in each language's own marks: । for Hindi, ። for Amharic, ، and ؟ for Arabic script. | stable | [Punctuation](punctuation.md) |
| Language of every word | Tells you the language of every word in mixed text: Hinglish, Taglish, Sheng, Spanglish, Yoruba–English and more. | stable | [Code-switching](code-switching.md) |
| Word boundaries | Finds the words in Thai, Lao, Khmer and Burmese, which are written without spaces. | stable | [Segmentation](segmentation.md) |
| Next-word suggestions | Suggests the next word or phrase as someone types, in 475 languages. | stable | [Suggestions](suggestions.md) |
| Autocorrect and tone marks | Fixes typos and real-word errors, and puts back missing tone marks and accents, in 307 languages. | stable | [Autocorrect](autocorrect.md) |
| Translation | Translates on the device with Helsinki-NLP's OPUS-MT models (English ↔ 124 languages, 212 with opt-in pairs, plus 139 direct pairs; other pairs through English), or your own Marian model. | stable | [Translation](translation.md) |

Each model is about 16 MB, downloads the first time you use it, and runs on an ordinary CPU.

---

## Try it

Nothing to install: the [live playground](https://huggingface.co/spaces/olaverse/yellowmist-playground) runs every
model in your browser, on your device. Or call them from code:

=== "Python"

    ```python
    import yellowmist as ym

    ym.punct("e kaaro bawo ni ise ati ebi re", "yor_Latn")
    ym.switch("Yaar aaj office mein bahut meetings thi", langs=["hin_Latn", "eng_Latn"])
    ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")
    # ['ภาษาไทย', 'ไม่', 'มี', 'ช่องว่าง', 'ระหว่าง', 'คำ']
    ```

=== "JavaScript"

    ```js
    import * as ym from "yellowmist";

    await ym.punct("e kaaro bawo ni ise ati ebi re", "yor_Latn");
    await ym.switch("Yaar aaj office mein bahut meetings thi", { langs: ["hin_Latn", "eng_Latn"] });
    await ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai");
    ```

=== "Rust"

    ```rust
    yellowmist::punct("e kaaro bawo ni ise ati ebi re", "yor_Latn")?;
    yellowmist::switch_langs("Yaar aaj office mein bahut meetings thi", &["hin_Latn", "eng_Latn"])?;
    yellowmist::segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")?;
    ```

=== "Command line"

    ```bash
    yellowmist punct "sannu da zuwa yaya aiki" --lang hau_Latn
    yellowmist switch "Niko busy sana leo" --langs swh_Latn,eng_Latn
    ```

---

## Why YellowMIST

- **Every language, not just the big ones.** Hundreds of languages across Africa, Asia, the Americas, Europe and the
  Pacific, grouped into 12 regions so an app downloads only what its users need.
- **On the device.** ONNX models of about 16 MB (int8). Private by design, free at runtime, and they work offline.
- **Everywhere you write code.** The same models and results in Python, JavaScript (browser and Node) and Rust,
  plus an editor plugin for TipTap and ProseMirror.
- **Honest numbers.** Every model card reports its results on held-out text, including where it is weak, and how it
  compares with a much larger model.
- **Make it yours.** Fine-tune the YellowMIST models on your own text with [one notebook](notebook.ipynb), and use the
  result with `model=...`.

YellowMIST is part of the [Olaverse SDK](https://olaverse-labs.github.io/olaverse/) family. Apache-2.0.
