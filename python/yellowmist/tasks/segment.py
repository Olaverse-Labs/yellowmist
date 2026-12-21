"""Word boundaries for scripts written without spaces: Thai, Lao, Khmer and Burmese."""
from __future__ import annotations

import unicodedata

from .. import manifest as M
from ..runtime import load
from ..text import nfc, pieces_at_spaces

# The segmented script's code points; the model only decides breaks between them (and next to punctuation).
_SCRIPT = {
    "tha_Thai": ((0x0E00, 0x0E7F),),
    "lao_Laoo": ((0x0E80, 0x0EFF),),
    "khm_Khmr": ((0x1780, 0x17FF), (0x19E0, 0x19FF)),
    "mya_Mymr": ((0x1000, 0x109F), (0xA9E0, 0xA9FF), (0xAA60, 0xAA7F)),
}
# Thai sentence-final particles split off the word before them (a query's "...หน่อย"); longest first. Kept to
# forms that do not end ordinary words.
_PARTICLES = {"tha_Thai": ("นะครับ", "นะคะ", "หน่อย", "ครับ", "ค่ะ")}


def _kind(c: str, lang: str) -> str:
    """'s' the segmented script, 'm' a combining mark, 'w' another letter or digit, 'p' anything else."""
    o = ord(c)
    if any(a <= o <= b for a, b in _SCRIPT.get(lang, ())):
        return "s"
    cat = unicodedata.category(c)
    return "m" if cat[0] == "M" else "w" if cat[0] in "LN" else "p"


def _break(prev: str, c: str, model_says: bool, lang: str) -> bool:
    """The model's break, overruled where the scripts decide: a run of other letters and digits stays whole
    (`Ürümqi`, `1800`), the segmented script and another script always part, and a mark stays on its base."""
    a, b = _kind(prev, lang), _kind(c, lang)
    if b == "m" or a == b == "w":
        return False
    if {a, b} == {"s", "w"}:
        return True
    return model_says


def _drop_spaces(text: str, lang: str) -> str:
    """Lao, Khmer and Burmese: the spaces between two letters of the script go, as in training; a space next to
    anything else (another script, digits, punctuation) stays a break."""
    out = []
    for k, c in enumerate(text):
        if c == " " and 0 < k < len(text) - 1 and _kind(text[k - 1], lang) == _kind(text[k + 1], lang) == "s":
            continue
        out.append(c)
    return "".join(out)


def _split_particles(words: list[str], lang: str) -> list[str]:
    parts = _PARTICLES.get(lang)
    if not parts:
        return words
    out: list[str] = []
    for w in words:
        for pt in parts:
            if w.endswith(pt) and len(w) - len(pt) >= 2:
                out += [w[: -len(pt)], pt]
                break
        else:
            out.append(w)
    return out


def segment(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main", *, region: str | None = None) -> list[str]:
    """Split text into words.

    Thai keeps its spaces as word breaks; for the other scripts the spaces between two letters of the script are
    removed first, as in training. A run of letters or digits in another script (`Ürümqi`, `1800`) stays one word,
    and Thai sentence-final particles (`หน่อย`, `ครับ`, `ค่ะ`, `นะคะ`, `นะครับ`) are split off the word before them.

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
        text = _drop_spaces(text, lang)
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
            if cur and _break(cur[-1], c, starts[k] == 1, lang):
                words.append(cur)
                cur = ""
            cur += c
        if cur:
            words.append(cur)
    return _split_particles(words, lang)
