"""Next-word and phrase suggestions (YellowMIST Glide), with each language's calibrated settings.

Glide suggests while its confidence (the product of token probabilities) stays above the language's cutoff; when it
has nothing confident to say, a word-list bigram fallback may. Settings come from calibration.json in each model
repo, tuned on held-out text to save the most keystrokes while at least half of the suggestions are right.
"""
from __future__ import annotations

import gzip
import json
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache

import numpy as np

from .. import manifest as M
from ..runtime import fetch


@dataclass(frozen=True)
class Suggestion:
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
        self.sess = ort.InferenceSession(str(fetch(ref, name)), providers=["CPUExecutionProvider"])
        V = self.tok.get_vocab_size()
        self.strs = [self.tok.decode([i]) for i in range(V)]
        eot = self.tok.token_to_id(self.cfg.get("eot_token", "<|endoftext|>"))
        self.special = {eot} | {i for i in range(V) if self.strs[i] == ""}
        self.ctx = int(self.cfg.get("ctx", 512))
        self._bigrams: dict = {}

    def settings(self, lang: str) -> dict:
        return {**self.cal.get("default", {}), **self.cal.get("per_lang", {}).get(lang, {})}

    def logits(self, ids: list[int]) -> np.ndarray:
        return self.sess.run(None, {"ids": np.array([ids], dtype=np.int64)})[0][0, -1]

    def glide(self, context: str, lang: str, th: float, min_chars: int, max_tokens: int = 8) -> tuple[str, float]:
        ctx = context[-1500:]
        head, sep, word = ctx.rpartition(" ")
        if not sep:
            head, word = "", ctx
        base, partial = head, sep + word              # back off the partial word (byte-level tokens carry the space)
        lt = self.tok.token_to_id(self.cfg["language_token"].format(label=lang))
        ids = ([lt] + self.tok.encode(base).ids)[-(self.ctx - max_tokens):]
        remaining, out, p_total, clean_end = partial, "", 1.0, False
        for _ in range(max_tokens):
            lg = self.logits(ids).astype(np.float64)
            probs = np.exp(lg - lg.max())
            probs /= probs.sum()
            if remaining:
                allowed = [i for i, s in enumerate(self.strs) if i not in self.special and s and
                           (s.startswith(remaining) or remaining.startswith(s))]
                if not allowed:
                    return "", 0.0
                sub = probs[allowed]
                j = int(sub.argmax())
                nxt, p = allowed[j], float(sub[j] / sub.sum())
            else:
                nxt = int(probs.argmax())
                p = float(probs[nxt])
                if nxt in self.special or "\n" in self.strs[nxt]:
                    clean_end = True
                    break
            if p_total * p < th:
                break
            p_total *= p
            s_ = self.strs[nxt]
            remaining = remaining[len(s_):] if remaining.startswith(s_) else ""
            ids.append(nxt)
            out += s_
        if remaining or not out.startswith(partial):
            return "", 0.0
        sugg = out[len(partial):]
        if " " in sugg.strip() and not clean_end:
            sugg = sugg[:sugg.rstrip().rfind(" ")]      # whole words only
        sugg = sugg.rstrip()
        return (sugg, p_total) if len(sugg.strip()) >= min_chars else ("", 0.0)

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


@lru_cache(maxsize=8)
def _load(ref, precision: str) -> _Glide:
    return _Glide(ref, precision)


def suggest(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main") -> Suggestion:
    """What to suggest after `text` (the text typed so far, cursor at the end), in language `lang`.
    Returns Suggestion("", "", 0.0) when nothing is confident enough to show."""
    g = _load(M.pick("glide", lang, model, revision), precision)
    s = g.settings(lang)
    mc = int(s.get("min_chars", 4))
    if s.get("glide_cutoff") is not None:
        t, p = g.glide(text, lang, float(s["glide_cutoff"]), mc)
        if t:
            return Suggestion(t, "glide", p)
    if s.get("bigram_cutoff") is not None:
        t, p = g.bigram(text, lang, float(s["bigram_cutoff"]), mc)
        if t:
            return Suggestion(t, "bigram", p)
    return Suggestion("", "", 0.0)
