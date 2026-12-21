# Changelog

Every change to the main branch is released as `0.3.N` on PyPI, npm and crates.io (`0.2.N` before 0.3.0, `0.1.N` before 0.2.0).

## Unreleased

- **Word boundaries (`segment`):**
  - a run of letters or digits in another script stays one word and always breaks from the Thai, Lao, Khmer or
    Burmese text around it: `ระบบใน Ürümqi เริ่มปี 1800` → `… ใน | Ürümqi | เริ่ม | ปี | 1800`;
  - Thai particles `หน่อย`, `ครับ`, `ค่ะ`, `นะคะ` and `นะครับ` are split off the word before them;
  - Lao, Khmer and Burmese now drop only the spaces between two letters of the script; a space next to Latin
    text, digits or punctuation stays a word break (`ខ្ញុំទៅ Phnom Penh` keeps `Phnom` and `Penh` apart).
  - Word F1 is level or slightly up on every test set (Lao 74.6 → 74.7, Burmese myPOS 84.3 → 84.6), and a Thai
    word now gets the same split alone, in a question and in a sentence more often (112 of 140 test queries, was
    107), which keyword search needs.

## 0.3.42

- **Translation: 55 more languages.** English to and from 124 languages by default (was 58) and 212 with opt-in
  pairs (was 157): 535 pairs in all, 297 by default (was 402 and 187). New ones include Amharic, Somali, Zulu, Wolof,
  Gujarati, Kannada, Tamil, Telugu, Nepali, Khmer, Lao, Burmese, Sinhala, Persian, Scottish Gaelic, Luxembourgish,
  Occitan and Māori.
- **Pairs FLORES-200 can't score are now opt-in** (no test text for the language, so their quality is unchecked).
  This turns off Caucasian, Tahitian and Walloon → English by default; `allow_opt_in` / `allowOptIn` still uses them.

## 0.3.40

- **Editor plugin:** `translateSelection({ to })` in `yellowmist-tiptap` (TipTap command and ProseMirror function)
  replaces the selection or the current paragraph with its translation.
- **New editor plugins:** `yellowmist-lexical` (Lexical and `@lexical/react`), `yellowmist-quill` (Quill 2),
  `yellowmist-ckeditor5` (CKEditor 5) and `yellowmist-tinymce` (TinyMCE 7), with the same features and settings as
  the TipTap plugin: ghost text, autocorrect underlines, punctuation restore and translation
  ([Editor plugins](editor-plugins.md)).
- `yellowmist-tiptap`: `acceptFix` and `ignoreFix` no longer fail when autocorrect is off; `ignoreFix` errors go to
  `onError`.
- **Docs:** a full API reference for Python, JavaScript, Rust and every editor plugin, generated from the code;
  guides (Web Worker, bundlers, React Native, offline deployment, phones and small devices); tutorials (autocorrect
  in a React app, a translation server in Node); a troubleshooting page; JavaScript and Rust examples on every task
  page; translation and the memory limit in the Rust and JavaScript pages.
- [CONTRIBUTING.md](https://github.com/Olaverse-Labs/yellowmist/blob/main/CONTRIBUTING.md), issue forms (including
  language feedback) and a pull request template.

## 0.3.0

- **Translation:** `translate(text, src, tgt)` in Python, JavaScript and Rust, with Helsinki-NLP's
  OPUS-MT models converted to ONNX ([`olaverse/YellowMIST-Translate-OPUS-MT`](https://huggingface.co/olaverse/YellowMIST-Translate-OPUS-MT)).
  English to and from 58 languages by default (93 pairs), 157 with opt-in pairs, plus 139 direct pairs between other
  languages where they beat the route through English; other pairs go through English.
  `size="mini"` picks Helsinki's tiny model where there is one (23 pairs). Each conversion is checked against the
  original and scored on FLORES-200 ([Translation](translation.md)).
- **Memory limit:** every task's models now share one memory limit (512 MB by default; `set_memory_limit(mb)`,
  `YELLOWMIST_MAX_MEMORY_MB`): when a new model would go over it, the ones used longest ago are freed. A model a call
  is still running on is never freed mid-call. `loaded()` lists the models in memory; `unload()` now also frees
  translation models and can free one task's or one language's (`unload(task=..., lang=...)`; JavaScript
  `unload({ task, lang })`, Rust `unload_where`). `unload()` returns how many it freed.
- Opt-in pairs (chrF below 35 on FLORES-200, or JW300 in the original training data) are used only with
  `allow_opt_in=True`, or by default with `YELLOWMIST_ALLOW_OPT_IN=1`.
- `yellowmist export-translate` converts any Marian model (`pip install "yellowmist[export]"`), and `model=` uses it.
- `translate_pairs()`, `translate_sizes()`; CLI `translate`, `translate-pairs`, `export-translate`.

## 0.2.0

- **Mend 1.1: new autocorrect models for 253 of the 307 languages**, in one repo with a folder per language group
  ([`olaverse/YellowMIST-Mend-1.1`](https://huggingface.co/olaverse/YellowMIST-Mend-1.1): AFRICA, SCRIPTS, LATIN).
  The model now sees the tone marks and accents the writer typed, and how common each word is in the word list, so it
  keeps marks typed on purpose and leaves rare but real words alone. On held-out text, over the languages with
  enough test text, it fixes 38.7% of errors (Mend 1.0: 30.7%), 92.1% of its changes are right (86.5%), and it
  breaks 0.7 correct words per 1,000 (1.5). English typos fixed: 59% (41%).
- A language uses Mend 1.1 unless it breaks more correct words there; the other 54 stay on Mend 1.0.
  `prefer(lang, "ALL", "mend")` switches a language back to Mend 1.0. The model card lists every language.
- Autocorrect is now **stable**, like every other task.
- A Mend 1.1 language downloads about 40 MB the first time (Mend 1.0: about 12 MB), plus its word list.
- The API is unchanged; older versions of the packages keep using Mend 1.0.

## 0.1.34

- **Autocorrect catches typos that look like words.** "reprot", "Firday", "doign" and the like were missed because
  the model judges words by their letters. A word-list check now sends them for correction: not in the word list,
  4+ letters, one edit from a common word. It is calibrated per language and on in 131 languages; in English typos
  fixed go from 33% to 47% on held-out text, at 0.3 more correct words broken per 1,000
  ([Autocorrect](autocorrect.md#how-it-works)). Uses the updated `olaverse/YellowMIST-Mend-1.0` calibration.

## 0.1.28

- Download counts on the Hub: models kept in a region folder of a shared repo (Glide, Punct, Switch) now show up in
  the repo's download count. When a model is loaded from a folder, the package also requests that repo's small root
  `config.json` once per session; nothing else is sent, a failure is ignored, and `HF_HUB_OFFLINE=1` turns it off.

## 0.1.27

- **Playground:** now a writing editor, TipTap with the TipTap plugin, with suggestions, autocorrect (click an
  underlined word to accept or ignore it), punctuation, the language of every word and word breaks
  ([try it](https://huggingface.co/spaces/olaverse/yellowmist-playground)).
- `yellowmist-tiptap`: autocorrect underlines come from `check`, coloured by kind; `onFixClick`, `acceptFix` and
  `ignoreFix` for fixes one by one; `kinds` and `fallback` options ([Editor plugins](editor-plugins.md#fixes-one-by-one)).

## 0.1.24

- Next-word suggestions are now **stable**.
- **Glide 1.1:** next-word suggestions from the YellowMIST Decoder bases, for 427 languages, in one repo
  ([`olaverse/YellowMIST-Glide-1.1`](https://huggingface.co/olaverse/YellowMIST-Glide-1.1)). In our benchmark it
  saves more keystrokes than Glide 1.0 in most languages: 64 of 93 on chat messages, 146 of 269 on typed web text
  (median 4.4% vs 4.0% and 6.2% vs 6.0%). The 48 languages where Glide 1.0 still does clearly better stay on it.
- Faster suggestions: Glide 1.1 reads only the new text at each keystroke instead of the whole text again (about
  28 ms per keystroke on one CPU thread in our test, 2–3 times faster than Glide 1.0). Its 8-bit file is the same
  size as before and gives the same keystrokes saved as full precision.
- `fallback=False` (`{ fallback: false }`) turns off the word-list fallback for suggestions.
- Autocorrect for editors ([Fixes one by one](autocorrect.md#fixes-one-by-one-for-editors)):
    - `check(text, lang)` returns each fix with its position, before and after, and kind (`spelling`, `context`,
      `accents`); `apply(text, fixes)` makes the accepted ones.
    - `range` checks only part of the text, still reading the rest as context.
    - `kinds` limits the fixes to some kinds, in `check` and `mend` (for example tone marks only).
    - `ignore(word)` keeps names, slang and brand names as typed; `unignore` and `ignored` manage the list.
- `unload()` frees every loaded model.
- **Rust crate** (`yellowmist` on crates.io): suggestions, punctuation, language of every word, word boundaries and
  autocorrect with tone marks, with the same models and results as the Python and JavaScript packages ([Rust](rust.md)).
- One repo per model family: Switch, Punct and Glide 1.0 each moved from twelve repos (one per region) into one repo
  with a folder per region, e.g. [`olaverse/YellowMIST-Switch-1.0`](https://huggingface.co/olaverse/YellowMIST-Switch-1.0).
  The files are unchanged; older versions of the packages keep working.
- `yellowmist.train.Encoder.load` accepts a folder inside a repo, e.g. `"olaverse/YellowMIST-Switch-1.0/WA"`.

## 0.1.23

- `region=` on every task, and `prefer(lang, region)` to serve a language from another region from now on
  ([Choosing a region](models.md#choosing-a-region)).

## 0.1.22

- English suggestions come from the Americas model, with settings tuned on it: 38% of keystrokes saved on typed
  English and 12% on chat messages in our benchmark, up from 22% and 3% with the Europe model.

## 0.1.0

First release.

- Tasks: punctuation and capitals, language of every word, word boundaries (stable); next-word suggestions and
  autocorrect with tone marks (beta).
- Python package (`pip install yellowmist`) and JavaScript package (`npm install yellowmist`) with the same API, a
  command line, and pinned model versions.
- `yellowmist-tiptap`: ghost text, autocorrect underlines and punctuation restore for TipTap and ProseMirror.
- `sensitivity` (0–1) for the language of every word: how readily a word is marked as a switch.
- `eagerness` (0–1): one knob for how many suggestions and corrections appear, in both packages, the TipTap plugin
  and the playground.
- 8-bit models are weight-only: the same results in Python, the browser and on phones; autocorrect ships in 8-bit
  (about 12 MB).
- Every calibrated setting can be overridden per call (suggestion cutoffs and minimum length; autocorrect mode,
  thresholds and margin).
- `yellowmist[train]` and a fine-tuning notebook; `model=` and `register` to use your own models.
