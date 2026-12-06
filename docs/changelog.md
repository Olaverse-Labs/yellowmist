# Changelog

Every change to the main branch is released as `0.1.N` on PyPI and npm.

## 0.1.23 and later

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
