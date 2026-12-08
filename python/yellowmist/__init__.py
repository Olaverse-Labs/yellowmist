"""YellowMIST: tiny on-device text models for every language your users type.

    import yellowmist as ym
    ym.punct("e kaaro bawo ni", "yor_Latn")                          # punctuation + capitals, in the language's marks
    ym.switch("Yaar aaj office mein meetings thi", langs=["hin_Latn", "eng_Latn"])   # language of every word
    ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")              # word boundaries
    ym.suggest("Nitakupigia simu bada", "swh_Latn")                  # next-word / phrase suggestion
    ym.mend("Mo fe lo si oja", "yor_Latn").suggestion                 # autocorrect + tone marks (beta)
    ym.prefer("eng_Latn", "WA")                                      # serve a language from another region

Models download from the Hugging Face Hub on first use and are cached (set YELLOWMIST_CACHE to choose where;
HF_HUB_OFFLINE=1 to run offline afterwards). Everything runs locally with onnxruntime; no text leaves the machine.
Languages are FLORES-style labels: three-letter language code + script, e.g. "swh_Latn", "arb_Arab", "hin_Deva".
"""
from __future__ import annotations

from .manifest import YellowMistError, languages, prefer, preferences, register
from .manifest import manifest as _manifest   # keep yellowmist.manifest = the module
from .runtime import load
from .tasks.punct import punct
from .tasks.segment import segment
from .tasks.switch import Word, switch
from .tasks.glide import Suggestion, suggest
from .tasks.glide import settings as suggest_settings
from .tasks.mend import apply, check, flag, ignore, ignored, mend, unignore
from .mend.system import Fix, MendResult

__version__ = "0.1.0"
__all__ = ["punct", "switch", "segment", "suggest", "suggest_settings", "mend", "flag", "check", "apply", "ignore", "unignore", "ignored", "unload", "Word", "Suggestion", "MendResult", "Fix", "languages", "register", "prefer", "preferences", "preload", "tasks", "YellowMistError", "__version__"]


def tasks() -> dict:
    """{task: stability} for every task this version ships, e.g. {"punct": "stable", ...}."""
    return {k: v.get("stability", "stable") for k, v in _manifest()["tasks"].items()}


def preload(task: str, lang: str | None = None, region: str | None = None, precision: str = "auto",
            model: str | None = None) -> None:
    """Download and load a model ahead of time (e.g. at app start), so the first call is fast."""
    from . import manifest as M
    if model:
        r = M.custom_ref(task, model)
    elif region:
        r = M.ref(task, region)
    elif lang:
        r = M.for_language(task, lang)
    else:
        raise YellowMistError("preload needs lang=... or region=...")
    load(r, precision)


def unload() -> None:
    """Free every loaded model (they load again on the next call)."""
    import gc
    from . import runtime
    from .tasks import glide as _g, mend as _m
    runtime.load.cache_clear()
    _g._load.cache_clear()
    _m._load.cache_clear()
    gc.collect()
