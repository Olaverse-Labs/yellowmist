"""Per-language word lists for Mend: folded word -> count, the marked forms each word is written as, and a
SymSpell-style delete index for edit-distance neighbours (vendored from ymkit.lexicon; keep in sync)."""
from __future__ import annotations

import gzip
from collections import defaultdict
from pathlib import Path

from . import marks as M


def fold_word(w: str, script: str) -> str:
    return M.fold_text(w.lower(), script)


class Lexicon:
    """Folded word -> count, plus the marked forms each folded word is written as, plus a
    SymSpell-style delete index for edit-distance neighbours."""

    def __init__(self, path: str | Path, script: str, max_distance: int = 2, prefix: int = 7,
                 build_index: bool = True):
        self.script = script
        self.count: dict[str, int] = {}
        self.forms: dict[str, list[tuple[str, int]]] = {}
        with gzip.open(path, "rt", encoding="utf-8") as fh:
            for line in fh:
                f, c, forms = (line.rstrip("\n").split("\t") + ["", ""])[:3]
                self.count[f] = int(c)
                if forms:
                    self.forms[f] = [(x.rsplit(":", 1)[0], int(x.rsplit(":", 1)[1])) for x in forms.split("|")]
        self.total = max(sum(self.count.values()), 1)
        self.max_distance, self.prefix = max_distance, prefix
        self.deletes: dict[str, list[str]] = defaultdict(list)
        for w in (self.count if build_index else ()):
            for d in self._deletes(w[:prefix], max_distance):
                self.deletes[d].append(w)

    @staticmethod
    def _deletes(w: str, k: int) -> set[str]:
        out, frontier = {w}, {w}
        for _ in range(k):
            nxt = set()
            for x in frontier:
                for i in range(len(x)):
                    nxt.add(x[:i] + x[i + 1:])
            out |= nxt
            frontier = nxt
        return out

    def known(self, folded: str) -> bool:
        return folded in self.count

    def best_form(self, folded: str) -> str:
        """Most frequent written form (with marks) of a folded word."""
        f = self.forms.get(folded)
        return f[0][0] if f else folded

    def neighbours(self, folded: str, max_distance: int | None = None, limit: int = 8) -> list[tuple[str, int]]:
        """Words within edit distance (Damerau-Levenshtein), most frequent first, excluding the word."""
        k = self.max_distance if max_distance is None else max_distance
        cands = set()
        for d in self._deletes(folded[:self.prefix], k):
            cands.update(self.deletes.get(d, ()))
        cands.discard(folded)
        scored = []
        for c in cands:
            if abs(len(c) - len(folded)) > k:
                continue
            dist = damerau(folded, c, k)
            if dist <= k:
                scored.append((c, dist))
        scored.sort(key=lambda x: (x[1], -self.count[x[0]], x[0]))   # word breaks ties: deterministic, same as JS
        return scored[:limit]

    def logp(self, folded: str) -> float:
        """Log relative frequency; unknown words get -20 (same constant Mend trains with)."""
        import math
        c = self.count.get(folded, 0)
        return math.log(c / self.total) if c else -20.0


def damerau(a: str, b: str, k: int = 99) -> int:
    """Optimal string alignment distance, with early exit above k."""
    la, lb = len(a), len(b)
    if abs(la - lb) > k:
        return k + 1
    prev2 = None
    prev = list(range(lb + 1))
    for i in range(1, la + 1):
        cur = [i] + [0] * lb
        lo = i
        for j in range(1, lb + 1):
            cost = a[i - 1] != b[j - 1]
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if prev2 is not None and i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
            lo = min(lo, cur[j])
        if lo > k:
            return k + 1
        prev2, prev = prev, cur
    return prev[lb]
