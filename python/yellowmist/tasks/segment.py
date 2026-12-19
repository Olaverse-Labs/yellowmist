"""Word boundaries for scripts written without spaces: Thai, Lao, Khmer and Burmese."""
from __future__ import annotations

from .. import manifest as M
from ..runtime import load
from ..text import nfc, pieces_at_spaces


def segment(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main", *, region: str | None = None) -> list[str]:
    """Split text into words.

    Thai keeps its spaces as word breaks; for the other scripts spaces are removed first, as in training.

    Args:
        text: Text written without spaces between words.
        lang: `"tha_Thai"`, `"lao_Laoo"`, `"khm_Khmr"` or `"mya_Mymr"`.
        precision: `"auto"`, `"int8"` or `"fp32"`.
        model: Your own model for this call: a Hub repo id or a local folder.
        revision: Hub revision of `model`.
        region: A region code whose model should serve this call (see `prefer`).

    Returns:
        The words, in order. `[]` for empty or blank text.

    Raises:
        YellowMistError: `lang` is not supported, or the `region` model does not cover it.
        ValueError: `precision` is not `"auto"`, `"int8"` or `"fp32"`.

    Example:
        ```python
        ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")
        ```
    """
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
