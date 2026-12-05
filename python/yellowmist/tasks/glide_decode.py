"""Glide decoding, shared word for word by the library and the calibration bench (ymkit/glide_decode.py), so the
shipped cutoffs were measured with exactly this code.

The half-typed word is "healed": the prompt stops before it, and a small beam search finds the most likely pieces
that spell it out, scoring each path as a whole (so "tomor" finds " tom"+"orrow", not the likelier first piece " to").
Each healed path is carried greedily to the end of its word and whole words are compared; the confidence is the
word's probability over the probability of all explored paths that spell what was typed.
After the word, decoding is greedy; a candidate is recorded at each word end with the confidence so far.
"""
from __future__ import annotations

import math
from typing import Callable, Sequence

import numpy as np

PUNCTUATION = ".,!?;:"
MAX_WORDS, MAX_CHARS, MAX_STEPS = 6, 48, 16
BEAM, HEAL_STEPS = 4, 6
CONTEXT_CHARS = 1500


def split_word(before: str) -> tuple[str, str]:
    """(stem, need): the text before the half-typed word, and the word with its leading space (pieces carry it)."""
    before = before[-CONTEXT_CHARS:]
    space, newline = before.rfind(" "), before.rfind("\n")
    if space > newline:
        return before[:space], before[space:]
    return before[: newline + 1], before[newline + 1:]


def _log_softmax(lg: np.ndarray) -> np.ndarray:
    lg = lg.astype(np.float64)
    m = lg.max()
    return lg - m - math.log(float(np.exp(lg - m).sum()))


class Decoder:
    def __init__(self, logits: Callable[[list[int]], np.ndarray], texts: Sequence[str], stop: set[int]):
        self.logits, self.texts, self.stop = logits, list(texts), set(stop)
        self._allowed: dict[str, np.ndarray] = {}

    def finishes(self, need: str) -> np.ndarray:
        """Ids of pieces that complete the half-typed word (they start with all of it)."""
        a = self.allowed(need)
        return a[[self.texts[i].startswith(need) for i in a]] if len(a) else a

    def allowed(self, need: str) -> np.ndarray:
        """Ids of pieces consistent with the rest of the half-typed word."""
        a = self._allowed.get(need)
        if a is None:
            a = np.array([i for i, t in enumerate(self.texts) if t and i not in self.stop and
                          (need.startswith(t) or t.startswith(need))], dtype=np.int64)
            if len(self._allowed) > 4096:
                self._allowed.clear()
            self._allowed[need] = a
        return a

    def _finish_word(self, lp: float, ids: list[int], gen: str) -> tuple[float, list[int], str, int]:
        """Carry a healed path greedily to the end of its word, so whole words are compared (a path that stops at
        "mor" has not yet paid for the rest of the word)."""
        ids, n = list(ids), 0
        while n < 4 and len(gen) <= MAX_CHARS:
            if gen.rstrip()[-1:] in PUNCTUATION and gen.strip():
                break
            lsm = _log_softmax(self.logits(ids))
            i = int(lsm.argmax())
            t = self.texts[i]
            if i in self.stop or _word_end(t, gen):
                break
            lp += float(lsm[i])
            gen += t
            ids.append(i)
            n += 1
        return lp, ids, gen, n

    def candidates(self, prompt: list[int], need: str, floor: float) -> list[tuple[str, float]]:
        """[(suggestion, confidence)] ending at word boundaries, most confident first; stops below `floor`."""
        out: list[tuple[str, float]] = []
        steps = 0
        if need:
            beams, done, mass = [(0.0, list(prompt), "", need)], [], 0.0
            for _ in range(HEAL_STEPS):
                nxt = []
                for lp, ids, gen, nd in beams:
                    lsm = _log_softmax(self.logits(ids))
                    ok = self.allowed(nd)
                    if not len(ok):
                        continue
                    fin = self.finishes(nd)                  # pieces that spell out the rest of the word
                    if len(fin):
                        mass += math.exp(lp) * float(np.exp(lsm[fin]).sum())
                    top = ok[np.argsort(-lsm[ok], kind="stable")[:BEAM]]
                    for i in top:
                        t = self.texts[i]
                        c = min(len(nd), len(t))
                        item = (lp + float(lsm[i]), ids + [int(i)], gen + t[c:], nd[c:])
                        (nxt if item[3] else done).append(item)
                steps += 1
                beams = sorted(nxt, key=lambda b: -b[0])[:BEAM]
                if not beams or (done and max(d[0] for d in done) >= beams[0][0]):
                    break
            if not done or not mass:
                return out
            words = []
            for lp, ids, gen, _ in sorted(done, key=lambda d: -d[0])[:BEAM]:
                lp, ids, gen, n = self._finish_word(lp, ids, gen)
                steps = max(steps, n)
                words.append((lp, ids, gen))
            lp, ids, generated = max(words, key=lambda d: d[0])
            conf = min(1.0, math.exp(lp) / mass)
            if generated.rstrip()[-1:] in PUNCTUATION and generated.strip():
                out.append((generated, conf))
        else:
            ids, generated, conf = list(prompt), "", 1.0
        while steps < MAX_STEPS and conf >= floor and len(generated) <= MAX_CHARS and len(generated.split()) <= MAX_WORDS:
            lsm = _log_softmax(self.logits(ids))
            i = int(lsm.argmax())
            t = self.texts[i]
            if i in self.stop or "\n" in t:
                if generated and (not out or out[-1][0] != generated):
                    out.append((generated, conf))
                break
            if t[:1].isspace() and generated and (not out or out[-1][0] != generated):
                out.append((generated, conf))
            conf *= math.exp(float(lsm[i]))
            generated += t
            ids.append(i)
            steps += 1
            if generated.rstrip()[-1:] in PUNCTUATION and generated.strip():
                out.append((generated, conf))
        return out


def _word_end(t: str, generated: str) -> bool:
    return t[:1].isspace() or "\n" in t or (generated.rstrip()[-1:] in PUNCTUATION and bool(generated.strip()))


def at(candidates: list[tuple[str, float]], cutoff: float) -> str:
    """The longest candidate whose confidence is at least `cutoff` (confidence only falls along the path)."""
    best = ""
    for text, c in candidates:
        if c >= cutoff:
            best = text
    return best.rstrip()
