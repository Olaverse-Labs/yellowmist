"""Autocorrect and tone-mark / accent restoration (YellowMIST Mend), one model for all its languages."""
from __future__ import annotations

from .. import manifest as M
from .. import pool
import unicodedata as ud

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
    lang: only for this language; default every language. Case does not matter."""
    _IGNORE.setdefault(lang, set()).update(_key(w) for w in words if w.strip())


def unignore(*words: str, lang: str | None = None) -> None:
    """Undo ignore() for these words (in `lang`, or the every-language list)."""
    _IGNORE.get(lang, set()).difference_update(_key(w) for w in words)


def ignored(lang: str | None = None) -> list[str]:
    """The words ignore() keeps unchanged: for `lang` (its own plus the every-language list), or every-language only."""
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
         kinds=None) -> MendResult:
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
      restore_confidence  how sure the model must be before adding a tone mark or accent, 0-1
      kinds               which fixes to make: any of "spelling", "context", "accents" (default all)
    Words given to ignore() are never changed."""
    m = _model(lang, precision, model, revision, region)
    over = _over(mode, threshold, margin, restore_confidence, eagerness)
    mode = m.settings(lang, over)["mode"]
    ks, ign = _kinds(kinds), _ignored_set(lang)
    pieces = pieces_at_spaces(" ".join(nfc(text).split(" ")), m.L - 6)
    sugg = " ".join(" ".join(m.fix_detail(p, lang, restore=restore, over=over, kinds=ks, ignore=ign)[0])
                    for p in pieces) if pieces else text
    return MendResult(sugg if mode == "auto" else text, sugg, mode)


def check(text: str, lang: str, *, kinds=None, range: tuple[int, int] | None = None, precision: str = "auto",
          model: str | None = None, revision: str = "main", region: str | None = None, threshold: float | None = None,
          margin: float | None = None, restore_confidence: float | None = None, eagerness: float | None = None) -> list[Fix]:
    """The fixes Mend would make, as edits: [Fix(start, end, before, after, kind)], in order, never overlapping.
    Offsets are character positions in `text`. Show them (e.g. underline), then make the ones the person accepts
    with apply(text, fixes).

      kinds   any of "spelling" (not a word), "context" (a real word used wrongly), "accents" (tone marks or
              accents put back); default all
      range   (start, end): only words overlapping it are fixed; the rest of the text is still read as context
              (parts of a long text far outside it are skipped, which is faster)
    Words given to ignore() are never changed. Other settings as in mend()."""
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
    """`text` with these fixes made (e.g. the ones the person accepted from check()). A fix whose `before` no longer
    matches the text at its place (the text changed since check) is skipped, as is one overlapping an earlier fix."""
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
    """Spell-check view: every whitespace word with True where the model thinks it is wrong (`threshold`: how sure
    it must be, 0-1; default calibrated). Words given to ignore() are never flagged."""
    m = _model(lang, precision, model, revision, region)
    out, ign = [], _ignored_set(lang)
    for p in pieces_at_spaces(" ".join(nfc(text).split(" ")), m.L - 6):
        out += list(zip(p.split(" "), m.flag(p, lang, {"tau": threshold, "eagerness": eagerness}, ignore=ign)))
    return out
