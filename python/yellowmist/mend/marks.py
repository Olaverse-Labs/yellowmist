"""Optional marks, for every script at once (vendored from ymkit.marks; keep in sync).

A *grapheme* here is one base code point followed by its combining marks (NFD for Latin,
Greek, Cyrillic; as-written for Arabic-type scripts, whose marks are separate code points).

fold(g)    the grapheme as a user without the right keyboard types it: optional marks
           removed, substitutable letters mapped to ASCII (ẹ́→e, ɛ→e, ɓ→b, ł→l, ǎ→a).
           Spelling marks are kept (Cyrillic й, Arabic hamza/madda).
label(g)   what has to be put back on fold(g) to get g: "<letter>|<marks>", where <letter>
           is empty unless the letter itself changes (e→ɛ) and <marks> is the canonical
           NFD mark sequence. "|" means "leave as is".
apply(b, l) inverse: apply(fold(g), label(g)) == g  (NFC)

The label set and, per language, which labels each folded base may take ("legal") are
learned from the corpus, so no language needs a hand-written spec.
"""
from __future__ import annotations

import unicodedata as ud
from collections import Counter, defaultdict

NONE = "|"

# Letter -> what people type instead (no NFD decomposition exists for these).
SUBSTITUTE = {
    "ɓ": "b", "Ɓ": "B", "ɗ": "d", "Ɗ": "D", "ƙ": "k", "Ƙ": "K", "ƴ": "y", "Ƴ": "Y",
    "ɛ": "e", "Ɛ": "E", "ɔ": "o", "Ɔ": "O", "ŋ": "n", "Ŋ": "N", "ɖ": "d", "Ɖ": "D",
    "ƒ": "f", "Ƒ": "F", "ɣ": "g", "Ɣ": "G", "ʋ": "v", "Ʋ": "V", "ɲ": "n", "Ɲ": "N",
    "ł": "l", "Ł": "L", "ı": "i", "ø": "o", "Ø": "O", "đ": "d", "Đ": "D", "ŧ": "t", "ŀ": "l",
}
# Marks that are spelling, never optional, per script.
SPELLING_MARKS = {
    "Cyrl": {"̆"},                     # й ў
    "Arab": {"ٔ", "ٕ", "ٓ"},  # hamza above/below, madda
}
# Scripts whose optional marks are separate code points even in NFC.
SEPARATE_MARK_SCRIPTS = {"Arab", "Hebr", "Syrc", "Thaa"}
# Scripts where restoration applies at all; others pass through unchanged.
RESTORE_SCRIPTS = {"Latn", "Cyrl", "Grek"} | SEPARATE_MARK_SCRIPTS


def graphemes(text: str, script: str) -> list[str]:
    """Split into base + following combining marks."""
    t = ud.normalize("NFC", text) if script in SEPARATE_MARK_SCRIPTS else ud.normalize("NFD", text)
    out: list[str] = []
    for ch in t:
        if out and ud.combining(ch) and out[-1] and not ud.combining(out[-1][0]):
            out[-1] += ch
        else:
            out.append(ch)
    return out


def split(g: str, script: str) -> tuple[str, str, str]:
    """-> (folded base, letter substitution or "", optional marks)."""
    base, marks = g[0], g[1:]
    keep = SPELLING_MARKS.get(script, set())
    spelling = "".join(m for m in marks if m in keep)
    optional = "".join(m for m in marks if m not in keep)
    sub = ""
    if base in SUBSTITUTE:
        sub, base = base, SUBSTITUTE[base]
    folded = ud.normalize("NFC", base + spelling)
    return folded, sub, optional


def fold(g: str, script: str) -> str:
    return split(g, script)[0]


def label(g: str, script: str) -> str:
    _, sub, optional = split(g, script)
    return f"{sub}|{optional}"


def apply(folded: str, lab: str) -> str:
    if lab == NONE:
        return folded
    sub, _, marks = lab.partition("|")
    if sub:
        # substitution replaces the base letter; spelling marks of the folded form are kept
        nfd = ud.normalize("NFD", folded)
        folded = sub + nfd[1:]
    return ud.normalize("NFC", ud.normalize("NFD", folded) + marks)


def fold_text(text: str, script: str) -> str:
    if script not in RESTORE_SCRIPTS:
        return ud.normalize("NFC", text)
    return "".join(fold(g, script) for g in graphemes(text, script))


def pairs(text: str, script: str) -> tuple[list[str], list[str]]:
    """-> (folded graphemes, labels), aligned 1:1."""
    gs = graphemes(text, script) if script in RESTORE_SCRIPTS else list(ud.normalize("NFC", text))
    if script not in RESTORE_SCRIPTS:
        return gs, [NONE] * len(gs)
    f, l = [], []
    for g in gs:
        a, sub, opt = split(g, script)
        f.append(a)
        l.append(f"{sub}|{opt}")
    return f, l
