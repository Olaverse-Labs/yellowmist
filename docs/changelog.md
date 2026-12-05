# Changelog

## 0.1.0 (unreleased)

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
