"""Text helpers shared by the tasks: normalisation, script detection and cutting text into model-sized pieces."""
from __future__ import annotations

import unicodedata

# Every mark the Punct models know, per class (1 full stop, 2 comma, 3 question, 4 exclamation). ";" is a question
# mark in Greek (NFC turns U+037E into ";").
P_ALL = {".": 1, "।": 1, "॥": 1, "።": 1, "۔": 1, "։": 1, "။": 1, "។": 1, "៕": 1, "།": 1,
         ",": 2, "،": 2, "፣": 2, "၊": 2, "؛": 2, ";": 2, ":": 2, "፤": 2, "፥": 2,
         "?": 3, "؟": 3, "፧": 3, "!": 4}
P_DEFAULT = {1: ".", 2: ",", 3: "?", 4: "!"}
DROP = set("¿¡")


def nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def punct_map(lang: str) -> dict:
    return {**P_ALL, ";": 3} if lang.endswith("_Grek") else P_ALL


def pieces_at_spaces(text: str, limit: int) -> list[str]:
    """Cut text into pieces of at most `limit` characters, at spaces where possible."""
    out, cur = [], ""
    for w in text.split(" "):
        while len(w) > limit:                        # a single run longer than the limit (unsegmented scripts)
            if cur:
                out.append(cur)
                cur = ""
            out.append(w[:limit])
            w = w[limit:]
        if cur and len(cur) + 1 + len(w) > limit:
            out.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}" if cur else w
    if cur:
        out.append(cur)
    return out


def pieces_with_tokens(tokens: list[str], limit: int) -> list[tuple[str, list[int]]]:
    """Exactly pieces_at_spaces(" ".join(tokens), limit), each piece with the index of each token it holds (-1 for a
    piece of a token longer than `limit`, which is never changed)."""
    out: list[tuple[str, list[int]]] = []
    cur, idx = "", []
    for i, w in enumerate(tokens):
        whole = len(w) <= limit
        while len(w) > limit:
            if cur:
                out.append((cur, idx))
                cur, idx = "", []
            out.append((w[:limit], [-1]))
            w = w[limit:]
        t = i if whole else -1
        if cur and len(cur) + 1 + len(w) > limit:
            out.append((cur, idx))
            cur, idx = w, [t]
        elif cur:
            cur, idx = f"{cur} {w}", idx + [t]
        else:
            cur, idx = w, [t]
    if cur:
        out.append((cur, idx))
    return out


def word_groups(words: list[str], limit: int) -> list[list[str]]:
    """Group whole words so that each group joined by spaces fits in `limit` characters (a longer word is cut)."""
    groups, cur, n = [], [], 0
    for w in words:
        w = w[:limit]
        if cur and n + 1 + len(w) > limit:
            groups.append(cur)
            cur, n = [], 0
        n += len(w) + (1 if cur else 0)
        cur.append(w)
    if cur:
        groups.append(cur)
    return groups


SCRIPT_REGION = {  # Unicode script of the text -> the Switch region that covers it (Latin needs langs or region)
    "ARABIC": "AR", "DEVANAGARI": "INN", "BENGALI": "INN", "GUJARATI": "INN", "GURMUKHI": "INN", "ORIYA": "INN",
    "TAMIL": "INS", "TELUGU": "INS", "KANNADA": "INS", "MALAYALAM": "INS", "SINHALA": "INS",
    "CYRILLIC": "CY", "ETHIOPIC": "ET",
    "GREEK": "OA", "HEBREW": "OA", "GEORGIAN": "OA", "ARMENIAN": "OA", "THAANA": "OA", "SYRIAC": "OA",
    "TIFINAGH": "OA", "NKO": "OA",
    "THAI": "SEA", "LAO": "SEA", "KHMER": "SEA", "MYANMAR": "SEA", "TIBETAN": "SEA",
}


def main_script(text: str) -> str | None:
    """The most common Unicode script name among the letters of `text` (e.g. "LATIN", "ARABIC")."""
    counts: dict[str, int] = {}
    for c in text:
        if c.isalpha():
            try:
                s = unicodedata.name(c).split(" ")[0]
            except ValueError:
                continue
            counts[s] = counts.get(s, 0) + 1
    return max(counts, key=counts.get) if counts else None
