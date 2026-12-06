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


def _model(lang: str, precision: str, model: str | None = None, revision: str = "main", region: str | None = None) -> MendModel:
    return _load(M.pick("mend", lang, model, revision, region), precision)


def _over(mode, threshold, margin, restore_confidence, eagerness=None) -> dict:
    if mode not in (None, "auto", "suggest", "off"):
        raise ValueError('mode must be "auto", "suggest" or "off"')
    return {"mode": mode, "tau": threshold, "margin": margin, "min_conf": restore_confidence, "eagerness": eagerness}


def mend(text: str, lang: str, restore: bool = True, precision: str = "auto", model: str | None = None, revision: str = "main",
         *, mode: str | None = None, threshold: float | None = None, margin: float | None = None,
         restore_confidence: float | None = None, eagerness: float | None = None, region: str | None = None) -> MendResult:
    """Fix typos and real-word errors, and put back missing tone marks and accents.

    Returns MendResult(text, suggestion, mode). `suggestion` is the corrected text. `text` is what to show:
    the correction when the language's calibrated mode is "auto", otherwise the input unchanged ("suggest":
    offer it, e.g. underline; "off": not reliable enough for this language). restore=False skips the
    tone-mark pass.

    The language's calibrated settings apply unless you pass your own:
      eagerness           one knob, 0-1: 0.5 = calibrated, higher = more corrections, lower = fewer
      mode                "auto", "suggest" or "off" (what `text` shows)
      threshold           how sure the model must be that a word is wrong before trying to fix it, 0-1
      margin              how much better a fix must score than the typed word (higher: fewer, safer changes)
      restore_confidence  how sure the model must be before adding a tone mark or accent, 0-1"""
    m = _model(lang, precision, model, revision, region)
    over = _over(mode, threshold, margin, restore_confidence, eagerness)
    mode = m.settings(lang, over)["mode"]
    pieces = pieces_at_spaces(" ".join(nfc(text).split(" ")), m.L - 6)
    sugg = " ".join(m.fix(p, lang, restore=restore, over=over) for p in pieces) if pieces else text
    return MendResult(sugg if mode == "auto" else text, sugg, mode)


def flag(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main", *,
         threshold: float | None = None, eagerness: float | None = None, region: str | None = None) -> list[tuple[str, bool]]:
    """Spell-check view: every whitespace word with True where the model thinks it is wrong (`threshold`: how sure
    it must be, 0-1; default calibrated)."""
    m = _model(lang, precision, model, revision, region)
    out = []
    for p in pieces_at_spaces(" ".join(nfc(text).split(" ")), m.L - 6):
        out += list(zip(p.split(" "), m.flag(p, lang, {"tau": threshold, "eagerness": eagerness})))
    return out
