"""YellowMIST: tiny on-device text models for every language your users type.

    import yellowmist as ym
    ym.punct("e kaaro bawo ni", "yor_Latn")                          # punctuation + capitals, in the language's marks
    ym.switch("Yaar aaj office mein meetings thi", langs=["hin_Latn", "eng_Latn"])   # language of every word
    ym.segment("ภาษาไทยไม่มีช่องว่างระหว่างคำ", "tha_Thai")              # word boundaries
    ym.suggest("Nitakupigia simu bada", "swh_Latn")                  # next-word / phrase suggestion
    ym.mend("Mo fe lo si oja", "yor_Latn").suggestion                 # autocorrect + tone marks
    ym.prefer("eng_Latn", "WA")                                      # serve a language from another region

Models download from the Hugging Face Hub on first use and are cached (set YELLOWMIST_CACHE to choose where;
HF_HUB_OFFLINE=1 to run offline afterwards). Everything runs locally with onnxruntime; no text leaves the machine.
Languages are FLORES-style labels: three-letter language code + script, e.g. "swh_Latn", "arb_Arab", "hin_Deva".
"""
from __future__ import annotations

from .manifest import YellowMistError, languages, prefer, preferences, register
from .manifest import manifest as _manifest   # keep yellowmist.manifest = the module
from .runtime import load
from .pool import loaded, memory_limit, set_memory_limit
from .tasks.punct import punct
from .tasks.segment import segment
from .tasks.switch import Word, switch
from .tasks.glide import Suggestion, suggest
from .tasks.glide import settings as suggest_settings
from .tasks.mend import apply, check, flag, ignore, ignored, mend, unignore
from .mend.system import Fix, MendResult
from .tasks.translate import translate
from .tasks.translate import pairs as translate_pairs
from .tasks.translate import sizes as translate_sizes

__version__ = "0.3.0"
__all__ = ["translate", "translate_pairs", "translate_sizes", "punct", "switch", "segment", "suggest", "suggest_settings", "mend", "flag", "check", "apply", "ignore", "unignore", "ignored", "unload", "Word", "Suggestion", "MendResult", "Fix", "languages", "register", "prefer", "preferences", "preload", "loaded", "memory_limit", "set_memory_limit", "tasks", "YellowMistError", "__version__"]


def tasks() -> dict:
    """The tasks this version ships, and how stable each is.

    Returns:
        `{task: stability}`, e.g. `{"punct": "stable", ...}`. Tasks added with `register` show as `"custom"`.
        Translation is not listed here (see `translate_pairs`).
    """
    return {k: v.get("stability", "stable") for k, v in _manifest()["tasks"].items()}


def preload(task: str, lang: str | None = None, region: str | None = None, precision: str = "auto",
            model: str | None = None) -> None:
    """Download and load a model ahead of time (e.g. at app start), so the first call is fast.

    The model is chosen by `model`, else `region`, else `lang`. The loaded model counts against the memory limit.

    Args:
        task: `"punct"`, `"switch"`, `"segment"`, `"glide"` (for `suggest`) or `"mend"`.
        lang: A language label; loads the model that serves it.
        region: A region code; loads that region's model.
        precision: `"auto"`, `"int8"` or `"fp32"`.
        model: Your own model: a Hub repo id or a local folder.

    Raises:
        YellowMistError: None of `lang`, `region` and `model` is given; or, without `model`, the task is
            unknown, the region does not exist, or the language is not supported.

    Example:
        ```python
        ym.preload("mend", lang="yor_Latn")
        ```
    """
    from . import manifest as M
    if model:
        r = M.custom_ref(task, model)
    elif region:
        r = M.ref(task, region)
    elif lang:
        r = M.for_language(task, lang)
    else:
        raise YellowMistError("preload needs lang=... or region=...")
    if task == "mend":
        from .tasks.mend import _load as _mload
        _mload(r, precision)
    elif task == "glide":
        from .tasks.glide import _load as _gload
        _gload(r, precision)
    else:
        load(r, precision, task)


def unload(task: str | None = None, lang: str | None = None) -> int:
    """Free loaded models. They load again on the next call.

    A call still running on a model finishes first. See `loaded` and `set_memory_limit`.

    Args:
        task: Only this task's models (e.g. `"translate"`, `"glide"`). Default: every task.
        lang: Only the models serving this language (e.g. `"hau_Latn"`). Default: every language.

    Returns:
        How many models were freed.

    Example:
        ```python
        ym.unload("translate")          # every translation model
        ym.unload(lang="hau_Latn")      # the ones serving Hausa
        ym.unload()                     # all of them
        ```
    """
    from . import pool
    return pool.unload(task, lang)
