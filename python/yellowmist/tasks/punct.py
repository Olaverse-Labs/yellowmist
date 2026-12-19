"""Punctuation and capitals for lowercased, unpunctuated text, written in each language's own marks."""
from __future__ import annotations

import json

from .. import manifest as M
from ..runtime import fetch, load
from ..text import DROP, P_DEFAULT, nfc, pieces_at_spaces, punct_map

CLASSES = ["none", "period", "comma", "question", "exclaim"]


def _glyphs(model, lang: str) -> dict:
    if not hasattr(model, "_punct"):
        meta = json.load(open(fetch(model.ref, "punct.json"), encoding="utf-8"))
        model._punct = meta
        model._cased = set(meta.get("cased", []))
    g = model._punct.get("glyphs", {}).get(lang, {})
    return {**P_DEFAULT, **{CLASSES.index(k) if not str(k).isdigit() else int(k): v for k, v in g.items()}}


def _word_case(p: str, up: list[bool]) -> list[bool]:
    """Each word comes out lowercase, Capitalised or ALL CAPS, never "HELLo": per-character predictions can
    disagree inside a word. ALL CAPS needs every letter predicted upper; otherwise the first letter decides."""
    out, i, n = list(up), 0, len(p)
    while i < n:
        if p[i] in " -":
            i += 1
            continue
        j = i
        while j < n and p[j] not in " -":
            j += 1
        letters = [k for k in range(i, j) if p[k].isalpha()]
        if letters:
            allup = len(letters) > 1 and all(up[k] for k in letters)
            for k in letters:
                out[k] = allup or (k == letters[0] and up[k])
        i = j
    return out


def punct(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main", *, region: str | None = None) -> str:
    """Put back punctuation and capitals. `lang` is a FLORES-style label such as "yor_Latn" or "hin_Deva".
    Existing punctuation is removed first, so the output is the model's own.
    model: use your own model for this call (a Hub repo id or a local folder, e.g. one made with yellowmist.train).
    region: a region code (e.g. "WA") to use instead of the language's default region (see yellowmist.prefer)."""
    m = load(M.pick("punct", lang, model, revision, region), precision, "punct")
    pm = punct_map(lang)
    s = "".join(c for c in nfc(text) if c not in pm and c not in DROP).lower()
    s = " ".join(s.split())
    if not s:
        return ""
    glyph = _glyphs(m, lang)
    cased = lang in m._cased
    pieces = pieces_at_spaces(s, m.length - 1)
    tag = m.token(f"<|lang:{lang}|>")
    outs = m.run([[tag] + m.chars(p) for p in pieces])
    done = []
    for p, (pp, pc) in zip(pieces, outs):
        pp, pc = pp[1:].argmax(-1), pc[1:].argmax(-1)
        up = _word_case(p, [bool(pc[k] == 1) for k in range(len(p))]) if cased else [False] * len(p)
        buf = []
        for k, ch in enumerate(p):
            buf.append(ch.upper() if up[k] else ch)
            if pp[k]:
                buf.append(glyph[int(pp[k])])
        done.append("".join(buf))
    return " ".join(done)
