"""One knob for how often suggestions appear: `eagerness`, 0-1. 0.5 keeps each language's calibrated settings;
higher shows more (confidence bars scaled down to a quarter at 1, shorter suggestions allowed), lower shows fewer
(bars scaled up to 4x at 0). For autocorrect, above 0.75 it also stops protecting words that are common as
typed, so tone marks go back on common unmarked words. Explicit settings (cutoff, threshold, ...) still win."""
from __future__ import annotations


def factor(e: float) -> float:
    """Multiplier for confidence bars: 4 at 0, 1 at 0.5, 0.25 at 1."""
    if not 0.0 <= float(e) <= 1.0:
        raise ValueError("eagerness must be between 0 and 1")
    return 4.0 ** (1.0 - 2.0 * float(e))


def prob(x: float, f: float) -> float:
    return min(0.99, max(0.005, x * f))


def min_chars(mc: int, e: float) -> int:
    """Shortest suggestion shown: up to 2 characters shorter at 1 (never below 2), up to 2 longer at 0."""
    return max(2, int(mc) - round((float(e) - 0.5) * 4))


def glide_settings(s: dict, e: float) -> dict:
    f = factor(e)
    s = dict(s)
    if s.get("glide_cutoff") is not None:
        s["glide_cutoff"] = prob(float(s["glide_cutoff"]), f)
    if s.get("bigram_cutoff") is not None:
        s["bigram_cutoff"] = prob(float(s["bigram_cutoff"]), f)
    s["min_chars"] = min_chars(int(s.get("min_chars", 4)), e)
    return s


def mend_settings(s: dict, e: float) -> dict:
    f = factor(e)
    s = dict(s)
    s["tau"] = prob(float(s["tau"]), f)            # how sure a word is wrong before trying a fix
    s["margin"] = float(s["margin"]) * f           # how much better the fix must score
    s["min_conf"] = prob(float(s["min_conf"]), f)  # how sure before adding a tone mark
    # the guard keeps words that are common as typed (e.g. unmarked Yoruba in web text) unchanged: above 0.75 it is
    # off, so tone marks go back on common unmarked words too; below, it scales like the other bars
    if s.get("guard") is not None:
        s["guard"] = None if float(e) > 0.75 else min(1.0, float(s["guard"]) / f)
    return s
