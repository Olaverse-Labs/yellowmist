"""Next-word and phrase suggestions (YellowMIST Glide), with each language's calibrated settings.

Glide finishes the word being typed (a small beam search over the pieces that spell it), then suggests while its
confidence stays above the language's cutoff; when it has nothing confident to say, a word-list bigram fallback may.
Settings come from calibration.json in each model repo, tuned on held-out text to save the most keystrokes while at
least half of the suggestions are right. Every setting can be overridden per call.
"""
from __future__ import annotations

import gzip
import json
from collections import Counter, defaultdict
from dataclasses import dataclass

import numpy as np

from .. import manifest as M
from .. import pool
from ..runtime import fetch
from . import glide_decode as D
from .glide_steps import Steps
from .. import eager as E


@dataclass(frozen=True)
class Suggestion:
    """What `suggest` offers after the cursor.

    Attributes:
        text: What to insert after the cursor. `""` means nothing is worth showing. When the last word is half
            typed, it starts with the rest of that word.
        source: `"glide"` (the model), `"bigram"` (the word-list fallback) or `""` (nothing).
        score: The confidence of the suggestion, 0-1; 0.0 when there is none.
    """

    text: str           # what to insert after the cursor ("" = nothing worth showing)
    source: str         # "glide", "bigram" or ""
    score: float


class _Glide:
    def __init__(self, ref, precision: str):
        import onnxruntime as ort
        from tokenizers import Tokenizer
        self.ref = ref
        self.cfg = json.load(open(fetch(ref, "config.json"), encoding="utf-8"))
        self.cal = json.load(open(fetch(ref, "calibration.json"), encoding="utf-8"))
        self.tok = Tokenizer.from_file(str(fetch(ref, "tokenizer.json")))
        name = "model.onnx" if precision == "fp32" else "model.int8.onnx"
        so = ort.SessionOptions()      # basic: no kernel fusions, so every ONNX Runtime build gives the same numbers
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        self.sess = ort.InferenceSession(str(fetch(ref, name)), so, providers=["CPUExecutionProvider"])
        self.mb = pool.files_mb(fetch(ref, name))
        self.step = Steps(self.sess) if self.cfg.get("runtime") == "step" else None    # Glide 1.1 (Dew): one token per call
        V = self.tok.get_vocab_size()
        self.strs = [self.tok.decode([i]) for i in range(V)]
        eot = self.tok.token_to_id(self.cfg.get("eot_token", "<|endoftext|>"))
        self.special = {eot} | {i for i in range(V) if self.strs[i] == ""}
        self.ctx = int(self.cfg.get("ctx", 512))
        self.decoder = D.Decoder(self.logits, [s if i not in self.special else "" for i, s in enumerate(self.strs)], self.special)
        self._bigrams: dict = {}

    def settings(self, lang: str) -> dict:
        return {**self.cal.get("default", {}), **self.cal.get("per_lang", {}).get(lang, {})}

    def logits(self, ids: list[int]) -> np.ndarray:
        ids = ids[-self.ctx:]
        if self.step is not None:
            return self.step.logits(ids)
        return self.sess.run(None, {"ids": np.array([ids], dtype=np.int64)})[0][0, -1]

    def glide(self, context: str, lang: str, th: float, min_chars: int) -> tuple[str, float]:
        stem, need = D.split_word(context)
        lt = self.tok.token_to_id(self.cfg["language_token"].format(label=lang))
        prompt = [lt] + self.tok.encode(stem).ids
        if self.step is not None:
            self.step.context(prompt[-self.ctx:])
        cands = self.decoder.candidates(prompt, need, th)
        best = ("", 0.0)
        for text, c in cands:
            if c >= th:
                best = (text.rstrip(), c)
        return best if len(best[0]) >= min_chars else ("", 0.0)

    def bigram_table(self, lang: str):
        if lang not in self._bigrams:
            uni, bi = Counter(), defaultdict(Counter)
            try:
                f = fetch(self.ref, f"bigram/{lang}.tsv.gz")
            except Exception:
                self._bigrams[lang] = None
                return None
            for line in gzip.open(f, "rt", encoding="utf-8"):
                p = line.rstrip("\n").split("\t")
                if p[0] == "U" and len(p) == 3:
                    uni[p[1]] = int(p[2])
                elif p[0] == "B" and len(p) == 4:
                    bi[p[1]][p[2]] = int(p[3])
            by_prefix: dict = defaultdict(list)
            for w, n in uni.most_common(200000):
                for k in range(1, min(len(w), 6) + 1):
                    if len(by_prefix[w[:k]]) < 50:
                        by_prefix[w[:k]].append((w, n))
            self._bigrams[lang] = (bi, by_prefix)
        return self._bigrams[lang]

    def bigram(self, context: str, lang: str, th: float, min_chars: int) -> tuple[str, float]:
        t = self.bigram_table(lang)
        if t is None:
            return "", 0.0
        bi, by_prefix = t
        head, _, partial = context.rpartition(" ")
        prev = head.split()[-1] if head.split() else None
        if partial:
            cands = Counter({w: n for w, n in bi.get(prev, {}).items() if w.startswith(partial)}) if prev else Counter()
            if not cands:
                cands = Counter(dict(x for x in by_prefix.get(partial[:6], []) if x[0].startswith(partial)))
            if not cands:
                return "", 0.0
            w, n = cands.most_common(1)[0]
            s = w[len(partial):]
        else:
            if not prev or not bi.get(prev):
                return "", 0.0
            cands = bi[prev]
            w, n = cands.most_common(1)[0]
            s = w
        conf = n / max(sum(cands.values()), 1)
        return (s, conf) if conf >= th and len(s) >= min_chars else ("", 0.0)


def _load(ref, precision: str) -> _Glide:
    return pool.get("glide", ref, precision, lambda: _Glide(ref, precision))


_UNSET = object()


def suggest(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main", *,
            cutoff: float | None = None, bigram_cutoff: float | None = _UNSET,  # type: ignore[assignment]
            min_chars: int | None = None,
            eagerness: float | None = None, region: str | None = None, fallback: bool = True) -> Suggestion:
    """What to suggest after `text` (the text typed so far, cursor at the end), in language `lang`.

    The model finishes the word being typed, then keeps going while its confidence stays above `cutoff`. When it
    has nothing confident to say, a word-list bigram fallback may answer instead. The language's calibrated
    settings apply unless you pass your own (see `suggest_settings`); explicit settings win over `eagerness`.

    Args:
        text: The text typed so far. The cursor is at the end.
        lang: A FLORES-style label such as `"swh_Latn"`. See `languages("glide")`.
        precision: `"fp32"` runs the fp32 file; anything else runs the int8 file.
        model: Your own model for this call: a Hub repo id or a local folder.
        revision: Hub revision of `model`.
        cutoff: The model's confidence cutoff, 0-1. Higher gives fewer, safer suggestions.
        bigram_cutoff: The word-list fallback's cutoff, 0-1. `None` turns the fallback off. Left out: calibrated.
        min_chars: The shortest suggestion worth showing, in characters.
        eagerness: One knob, 0-1. 0.5 = calibrated, higher = more suggestions, lower = fewer.
        region: A region code (e.g. `"WA"`) to use instead of the language's default (see `prefer`).
        fallback: `False`: only the model's own suggestions, never the word-list fallback.

    Returns:
        A `Suggestion(text, source, score)`. `Suggestion("", "", 0.0)` when nothing is confident enough to show.

    Raises:
        YellowMistError: `lang` is not supported, or the `region` model does not cover it.
        ValueError: `eagerness` is outside 0-1.

    Example:
        ```python
        s = ym.suggest("Nitakupigia simu bada", "swh_Latn")
        if s.text:
            print(s.text, s.source, s.score)
        ```
    """
    g = _load(M.pick("glide", lang, model, revision, region), precision)
    s = g.settings(lang)
    if eagerness is not None:
        s = E.glide_settings(s, eagerness)
    if cutoff is not None:
        s["glide_cutoff"] = cutoff
    if bigram_cutoff is not _UNSET:
        s["bigram_cutoff"] = bigram_cutoff
    if min_chars is not None:
        s["min_chars"] = min_chars
    mc = int(s.get("min_chars", 4))
    if s.get("glide_cutoff") is not None:
        t, p = g.glide(text, lang, float(s["glide_cutoff"]), mc)
        if t:
            return Suggestion(t, "glide", p)
    if fallback and s.get("bigram_cutoff") is not None:
        t, p = g.bigram(text, lang, float(s["bigram_cutoff"]), mc)
        if t:
            return Suggestion(t, "bigram", p)
    return Suggestion("", "", 0.0)


def settings(lang: str, model: str | None = None, revision: str = "main", region: str | None = None) -> dict:
    """The calibrated settings `suggest` uses for `lang` (glide_cutoff, bigram_cutoff, min_chars, ...).

    Loads the model if it is not loaded yet.

    Args:
        lang: A FLORES-style label such as `"eng_Latn"`.
        model: Your own model: a Hub repo id or a local folder.
        revision: Hub revision of `model`.
        region: A region code whose model to read the settings from (see `prefer`).

    Returns:
        The settings as a dict: the model's defaults with the language's own values on top. Keys include
        `glide_cutoff`, `bigram_cutoff` (`None`: no fallback) and `min_chars`.

    Raises:
        YellowMistError: `lang` is not supported, or the `region` model does not cover it.
    """
    g = _load(M.pick("glide", lang, model, revision, region), "auto")
    return g.settings(lang)
