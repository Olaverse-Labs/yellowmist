# Changelog

Every change to the main branch is released as `0.1.N` on PyPI, npm and crates.io.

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
