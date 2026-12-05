"""Code-switching: the language of every word in mixed-language text."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .. import manifest as M
from ..runtime import load
from ..text import nfc, word_groups

EOT = 3


@dataclass(frozen=True)
class Word:
    text: str
    lang: str           # FLORES-style label, or "other" for numbers, punctuation and symbols
    score: float        # the model's probability for that label


def _classes(m) -> list:
    """Output classes: the head has one more output than the language list, "other" (numbers, symbols)."""
    labels = list(m.labels)
    if "other" not in labels:
        labels.append("other")
    return labels


def switch(text: str, langs: list[str] | None = None, region: str | None = None,
           precision: str = "auto", model: str | None = None, revision: str = "main") -> list[Word]:
    """The language of every whitespace-separated word.

    langs:  the languages this user writes, e.g. ["hin_Latn", "eng_Latn"]. Answers are limited to those (plus
            "other"). Much more accurate than choosing among every language of a region, and required for Latin
            script unless `region` is given.
    region: a region code (WA, ESA, AMR, AP, EU, AR, INN, INS, CY, ET, OA, SEA) when langs is not known.
    model:  use your own model for this call (a Hub repo id or a local folder, e.g. made with yellowmist.train)."""
    words = nfc(text).split()
    if not words:
        return []
    if model:                                       # your own model for this call (Hub repo id or local folder)
        ref = M.custom_ref("switch", model, revision)
    elif langs:
        ref = M.for_languages("switch", list(langs))
    elif region:
        ref = M.ref("switch", region)
    else:
        ref = M.for_text("switch", text)
    m = load(ref, precision)
    labels = _classes(m)
    allow = None
    if langs:
        allow = np.full(len(labels), -np.inf, np.float32)
        for i, l in enumerate(labels):
            if l in langs or l == "other":
                allow[i] = 0.0
    groups = word_groups(words, m.length - 1)
    seqs, spans = [], []
    for g in groups:
        ids, idx = [EOT], [-1]
        for k, w in enumerate(g):
            if k:
                ids.append(m.ids.get(" ", 1))
                idx.append(-1)
            ids += m.chars(w)
            idx += [k] * len(w)
        seqs.append(ids)
        spans.append(np.array(idx))
    out = []
    for g, idx, (lg,) in zip(groups, spans, m.run(seqs)):
        for k, w in enumerate(g):
            score = lg[idx == k].mean(0)
            if allow is not None:
                score = score + allow
            p = np.exp(score - score.max())
            p = p / p.sum()
            j = int(p.argmax())
            out.append(Word(w, labels[j], float(p[j])))
    return out
