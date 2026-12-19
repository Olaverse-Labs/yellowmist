"""Word boundaries for scripts written without spaces: Thai, Lao, Khmer and Burmese."""
from __future__ import annotations

from .. import manifest as M
from ..runtime import load
from ..text import nfc, pieces_at_spaces


def segment(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main", *, region: str | None = None) -> list[str]:
    """Split text into words. lang: "tha_Thai", "lao_Laoo", "khm_Khmr" or "mya_Mymr".
    Thai keeps its spaces as word breaks; for the other scripts spaces are removed first, as in training."""
    m = load(M.pick("segment", lang, model, revision, region), precision, "segment")
    text = nfc(text)
    if lang != "tha_Thai":
        text = text.replace(" ", "")
    if not text.strip():
        return []
    tag = m.token(f"<|lang:{lang}|>")
    words: list[str] = []
    pieces = pieces_at_spaces(text, m.length - 1)
    for p, (lg,) in zip(pieces, m.run([[tag] + m.chars(p) for p in pieces])):
        starts = lg[1:].argmax(-1)
        cur = ""
        for k, c in enumerate(p):
            if c == " ":
                if cur:
                    words.append(cur)
                cur = ""
                continue
            if cur and starts[k] == 1:
                words.append(cur)
                cur = ""
            cur += c
        if cur:
            words.append(cur)
    return words
