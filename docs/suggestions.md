# Next-word suggestions (beta)

Suggests the next word or phrase for the text typed so far, as a keyboard does, in 475 languages.

```python
r = ym.suggest("Thank you very much for your", "eng_Latn")
print(r.text, r.source, r.score)    # text is "" when nothing is confident enough to show
```

```js
const r = await ym.suggest("Nitakupigia simu bada", "swh_Latn");
```

- Each language has calibrated settings, tuned on held-out text to save the most keystrokes while at least half of
  the suggestions shown are right. When the model has nothing confident to say, a word-list fallback may.
- `source` says which made the suggestion: `"glide"` (the model) or `"bigram"` (the word list).

## How good is it

Share of keystrokes saved on held-out typed text varies a lot by language: about a third for English, a tenth for
Hausa, and a few percent for languages with little web text. Every model card lists its languages:
`olaverse/YellowMIST-Glide-1.0-<REGION>`.

!!! warning "Beta"
    Good on written text, weaker on chat. Each suggestion can run the model up to 8 times, so in a browser call it from
    a Web Worker; speed on phones has not been measured yet.
