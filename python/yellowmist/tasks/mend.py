"""Autocorrect and tone-mark / accent restoration (YellowMIST Mend), one model for all its languages."""
from __future__ import annotations

from functools import lru_cache

from .. import manifest as M
from ..mend.system import MendModel, MendResult
from ..runtime import fetch
from ..text import nfc, pieces_at_spaces


@lru_cache(maxsize=2)
def _load(ref, precision: str) -> MendModel:
    return MendModel(lambda f: fetch(ref, f), precision)


def _model(lang: str, precision: str, model: str | None = None, revision: str = "main") -> MendModel:
    return _load(M.pick("mend", lang, model, revision), precision)


def mend(text: str, lang: str, restore: bool = True, precision: str = "auto", model: str | None = None, revision: str = "main") -> MendResult:
    """Fix typos and real-word errors, and put back missing tone marks and accents.

    Returns MendResult(text, suggestion, mode). `suggestion` is the corrected text. `text` is what to show:
    the correction when the language's calibrated mode is "auto", otherwise the input unchanged ("suggest":
    offer it, e.g. underline; "off": not reliable enough for this language). restore=False skips the
    tone-mark pass."""
    m = _model(lang, precision, model, revision)
    mode = m.settings(lang)["mode"]
    pieces = pieces_at_spaces(" ".join(nfc(text).split(" ")), m.L - 6)
    sugg = " ".join(m.fix(p, lang, restore=restore) for p in pieces) if pieces else text
    return MendResult(sugg if mode == "auto" else text, sugg, mode)


def flag(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main") -> list[tuple[str, bool]]:
    """Spell-check view: every whitespace word with True where the model thinks it is wrong."""
    m = _model(lang, precision, model, revision)
    out = []
    for p in pieces_at_spaces(" ".join(nfc(text).split(" ")), m.L - 6):
        out += list(zip(p.split(" "), m.flag(p, lang)))
    return out
