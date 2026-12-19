"""Autocorrect and tone-mark / accent restoration (YellowMIST Mend), one model for all its languages."""
from __future__ import annotations

from .. import manifest as M
from .. import pool
import unicodedata as ud
from typing import Sequence

from ..mend.system import KINDS, Fix, MendModel, MendResult, split_core
from ..runtime import fetch
from ..text import nfc, pieces_at_spaces, pieces_with_tokens


def _load(ref, precision: str) -> MendModel:
    return pool.get("mend", ref, precision, lambda: MendModel(lambda f: fetch(ref, f), precision))


def _model(lang: str, precision: str, model: str | None = None, revision: str = "main", region: str | None = None) -> MendModel:
    return _load(M.pick("mend", lang, model, revision, region), precision)


def _over(mode, threshold, margin, restore_confidence, eagerness=None) -> dict:
    if mode not in (None, "auto", "suggest", "off"):
        raise ValueError('mode must be "auto", "suggest" or "off"')
    return {"mode": mode, "tau": threshold, "margin": margin, "min_conf": restore_confidence, "eagerness": eagerness}


# --- words never changed ---------------------------------------------------------------------------------------
_IGNORE: dict[str | None, set[str]] = {}          # lang (None = every language) -> lowercased NFC words


def _key(w: str) -> str:
    return ud.normalize("NFC", w.strip().lower())


def ignore(*words: str, lang: str | None = None) -> None:
    """Never change these words (names, slang, brand names...): no correction, no tone marks or accents added.

    Applies to `mend`, `check` and `flag` in this process. Case does not matter. Blank words are skipped.

    Args:
        *words: The words to keep as typed.
        lang: Only for this language. Default: every language.

    Example:
        ```python
        ym.ignore("Olaverse", "abeg")
        ym.ignore("oja", lang="yor_Latn")
        ```
    """
    _IGNORE.setdefault(lang, set()).update(_key(w) for w in words if w.strip())


def unignore(*words: str, lang: str | None = None) -> None:
    """Undo `ignore` for these words.

    Args:
        *words: The words to take off the list. Words not on it are skipped.
        lang: The language list to take them off. Default: the every-language list (a word added with a `lang`
            stays on that language's list).
    """
    _IGNORE.get(lang, set()).difference_update(_key(w) for w in words)


def ignored(lang: str | None = None) -> list[str]:
    """The words `ignore` keeps unchanged.

    Args:
        lang: A language label. Default: only the every-language list.

    Returns:
        The words, lowercased and sorted: the every-language list, plus `lang`'s own list when `lang` is given.
    """
    return sorted(_IGNORE.get(None, set()) | (_IGNORE.get(lang, set()) if lang else set()))


def _ignored_set(lang: str) -> frozenset:
    return frozenset(_IGNORE.get(None, set()) | _IGNORE.get(lang, set()))


def _kinds(kinds) -> tuple:
    if kinds is None:
        return KINDS
    kinds = (kinds,) if isinstance(kinds, str) else tuple(kinds)
    bad = [k for k in kinds if k not in KINDS]
    if bad:
        raise ValueError(f"kinds must be among {list(KINDS)}; got {bad}")
    return kinds


def mend(text: str, lang: str, restore: bool = True, precision: str = "auto", model: str | None = None, revision: str = "main",
         *, mode: str | None = None, threshold: float | None = None, margin: float | None = None,
         restore_confidence: float | None = None, eagerness: float | None = None, region: str | None = None,
         kinds: str | Sequence[str] | None = None) -> MendResult:
    """Fix typos and real-word errors, and put back missing tone marks and accents.

    The language's calibrated settings apply unless you pass your own; explicit settings win over `eagerness`.
    Words given to `ignore` are never changed.

    Args:
        text: The text to correct.
        lang: A FLORES-style label such as `"yor_Latn"`. See `languages("mend")`.
        restore: `False` skips the tone-mark and accent pass.
        precision: `"auto"`, `"int8"` or `"fp32"`.
        model: Your own model for this call: a Hub repo id or a local folder.
        revision: Hub revision of `model`.
        mode: `"auto"`, `"suggest"` or `"off"`: what `MendResult.text` shows. Default: the language's
            calibrated mode.
        threshold: How sure the model must be that a word is wrong before trying to fix it, 0-1.
        margin: How much better a fix must score than the typed word. Higher gives fewer, safer changes.
        restore_confidence: How sure the model must be before adding a tone mark or accent, 0-1.
        eagerness: One knob, 0-1. 0.5 = calibrated, higher = more corrections, lower = fewer.
        region: A region code whose model should serve this call (see `prefer`).
        kinds: Which fixes to make: one of, or a list of, `"spelling"`, `"context"`, `"accents"`. Default all.

    Returns:
        A `MendResult(text, suggestion, mode)`. `suggestion` is the corrected text. `text` is what to show: the
        correction when the mode is `"auto"`, otherwise the input unchanged (`"suggest"`: offer it, e.g.
        underline; `"off"`: not reliable enough for this language).

    Raises:
        YellowMistError: `lang` is not supported, or the `region` model does not cover it.
        ValueError: `mode`, `kinds` or `eagerness` has a value it cannot take.
        KeyError: `precision` is not `"auto"`, `"int8"` or `"fp32"`.

    Example:
        ```python
        r = ym.mend("Mo fe lo si oja", "yor_Latn")
        print(r.suggestion, r.mode)
        ```
    """
    m = _model(lang, precision, model, revision, region)
    over = _over(mode, threshold, margin, restore_confidence, eagerness)
    mode = m.settings(lang, over)["mode"]
    ks, ign = _kinds(kinds), _ignored_set(lang)
    pieces = pieces_at_spaces(" ".join(nfc(text).split(" ")), m.L - 6)
    sugg = " ".join(" ".join(m.fix_detail(p, lang, restore=restore, over=over, kinds=ks, ignore=ign)[0])
                    for p in pieces) if pieces else text
    return MendResult(sugg if mode == "auto" else text, sugg, mode)


def check(text: str, lang: str, *, kinds: str | Sequence[str] | None = None, range: tuple[int, int] | None = None, precision: str = "auto",
          model: str | None = None, revision: str = "main", region: str | None = None, threshold: float | None = None,
          margin: float | None = None, restore_confidence: float | None = None, eagerness: float | None = None) -> list[Fix]:
    """The fixes Mend would make, as edits, in order and never overlapping.

    Show them (e.g. underline), then make the ones the person accepts with `apply(text, fixes)`. Tone marks and
    accents are always considered (filter them with `kinds`). The language's calibrated mode does not apply here.
    Words given to `ignore` are never changed.

    Args:
        text: The text to check. Words are split on single spaces.
        lang: A FLORES-style label such as `"eng_Latn"`.
        kinds: Which fixes to return: one of, or a list of, `"spelling"` (not a word), `"context"` (a real word
            used wrongly) and `"accents"` (tone marks or accents put back). Default all.
        range: `(start, end)` character offsets. Only words overlapping it are fixed; the rest of the text is still
            read as context (parts of a long text far outside it are skipped, which is faster). With
            `start == end`, the word touching that position. Default: the whole text.
        precision: `"auto"`, `"int8"` or `"fp32"`.
        model: Your own model for this call: a Hub repo id or a local folder.
        revision: Hub revision of `model`.
        region: A region code whose model should serve this call (see `prefer`).
        threshold: As in `mend`.
        margin: As in `mend`.
        restore_confidence: As in `mend`.
        eagerness: As in `mend`.

    Returns:
        A list of `Fix(start, end, before, after, kind)`. Offsets are character positions in `text`. When only
        the word changes, the fix covers the word without its surrounding punctuation.

    Raises:
        YellowMistError: `lang` is not supported, or the `region` model does not cover it.
        ValueError: `kinds` or `eagerness` has a value it cannot take.
        KeyError: `precision` is not `"auto"`, `"int8"` or `"fp32"`.

    Example:
        ```python
        text = "I recieve teh letter yesterday"
        fixes = ym.check(text, "eng_Latn")
        ym.apply(text, [f for f in fixes if f.kind == "spelling"])
        ```
    """
    m = _model(lang, precision, model, revision, region)
    over = _over(None, threshold, margin, restore_confidence, eagerness)
    ks, ign = _kinds(kinds), _ignored_set(lang)
    toks = text.split(" ")
    starts, pos = [], 0
    for t in toks:
        starts.append(pos)
        pos += len(t) + 1
    ntoks = nfc(text).split(" ")
    if len(ntoks) != len(toks):                       # cannot happen: NFC never touches spaces
        return []

    def inside(i: int) -> bool:
        if range is None:
            return True
        a, b = range
        s0, e0 = starts[i], starts[i] + len(toks[i])
        return (s0 < b and e0 > a) or (a == b and s0 <= a <= e0)
    fixes = []
    for piece, idx in pieces_with_tokens(ntoks, m.L - 6):
        active = [i >= 0 and inside(i) for i in idx]
        if not any(active):
            continue
        out, tags = m.fix_detail(piece, lang, restore=True, over=over, kinds=ks, ignore=ign, active=active)
        for i, new, tag in zip(idx, out, tags):
            if i < 0 or tag is None or nfc(toks[i]) == new:
                continue
            a, core, b = split_core(toks[i])
            na, ncore, nb = split_core(new)
            if (nfc(a), nfc(b)) == (na, nb):          # only the word changed: the edit covers the word, not its punctuation
                fixes.append(Fix(starts[i] + len(a), starts[i] + len(a) + len(core), core, ncore, tag))
            else:
                fixes.append(Fix(starts[i], starts[i] + len(toks[i]), toks[i], new, tag))
    return fixes


def apply(text: str, fixes: list[Fix]) -> str:
    """`text` with these fixes made (e.g. the ones the person accepted from `check`).

    Fixes are applied in order of position. Loads no model.

    Args:
        text: The text the fixes were made for.
        fixes: `Fix` objects from `check`, in any order.

    Returns:
        The new text. A fix whose `before` no longer matches the text at its place (the text changed since
        `check`) is skipped, as is one overlapping an earlier fix.
    """
    out, pos = [], 0
    for f in sorted(fixes, key=lambda f: (f.start, f.end)):
        if f.start < pos or text[f.start:f.end] != f.before:
            continue
        out += [text[pos:f.start], f.after]
        pos = f.end
    out.append(text[pos:])
    return "".join(out)


def flag(text: str, lang: str, precision: str = "auto", model: str | None = None, revision: str = "main", *,
         threshold: float | None = None, eagerness: float | None = None, region: str | None = None) -> list[tuple[str, bool]]:
    """Spell-check view: every word with `True` where the model thinks it is wrong.

    Words given to `ignore` are never flagged.

    Args:
        text: The text. Words are split on single spaces.
        lang: A FLORES-style label such as `"eng_Latn"`.
        precision: `"auto"`, `"int8"` or `"fp32"`.
        model: Your own model for this call: a Hub repo id or a local folder.
        revision: Hub revision of `model`.
        threshold: How sure the model must be that a word is wrong, 0-1. Default: calibrated.
        eagerness: One knob, 0-1. 0.5 = calibrated, higher = more words flagged.
        region: A region code whose model should serve this call (see `prefer`).

    Returns:
        `[(word, flagged), ...]`, one pair per word, in order.

    Raises:
        YellowMistError: `lang` is not supported, or the `region` model does not cover it.
        ValueError: `eagerness` is outside 0-1.
        KeyError: `precision` is not `"auto"`, `"int8"` or `"fp32"`.
    """
    m = _model(lang, precision, model, revision, region)
    out, ign = [], _ignored_set(lang)
    for p in pieces_at_spaces(" ".join(nfc(text).split(" ")), m.L - 6):
        out += list(zip(p.split(" "), m.flag(p, lang, {"tau": threshold, "eagerness": eagerness}, ignore=ign)))
    return out
