"""Every loaded model, for every task, in one place with a memory limit.

Each model counts as the size of its ONNX files (a guide to the memory it takes, not an exact figure). When loading
a model takes the total over the limit, the models used longest ago are freed first; the one just loaded is always
kept, and a model a call is still running on stays alive until that call ends (Python frees it once nothing uses it).
Limit: YELLOWMIST_MAX_MEMORY_MB (default 512; 0 = no limit) or set_memory_limit()."""
from __future__ import annotations

import os
import threading
import time
from collections import OrderedDict
from typing import Any, Callable

DEFAULT_MB = 512.0
_LOCK = threading.RLock()
_POOL: "OrderedDict[tuple, _Entry]" = OrderedDict()      # least recently used first
_LIMIT: list = []                                        # [mb] once set in code; the environment otherwise


class _Entry:
    __slots__ = ("task", "model", "precision", "obj", "mb", "langs", "ref", "used")

    def __init__(self, task, model, precision, obj, mb, langs, ref):
        self.task, self.model, self.precision, self.obj = task, model, precision, obj
        self.mb, self.langs, self.ref, self.used = mb, langs, ref, time.time()


def files_mb(*paths) -> float:
    """MB of these files (the ONNX files a model loads)."""
    return sum(os.path.getsize(p) for p in paths if p and os.path.exists(p)) / 1e6


def memory_limit() -> float | None:
    """The most memory the loaded models may take together.

    Set with `set_memory_limit`, else `YELLOWMIST_MAX_MEMORY_MB`, else 512.

    Returns:
        The limit in MB, or `None` for no limit.
    """
    if _LIMIT:
        mb = _LIMIT[0]
    else:
        v = os.environ.get("YELLOWMIST_MAX_MEMORY_MB", "").strip()
        try:
            mb = float(v) if v else DEFAULT_MB
        except ValueError:
            mb = DEFAULT_MB
    return mb if mb and mb > 0 else None


def set_memory_limit(mb: float | None) -> None:
    """Set the most memory (MB) the loaded models may take together.

    Applies at once: when the loaded models take more, the ones used longest ago are freed. A model counts as the
    size of its ONNX files. Wins over `YELLOWMIST_MAX_MEMORY_MB`.

    Args:
        mb: The limit in MB. `None` or 0: no limit.
    """
    with _LOCK:
        _LIMIT[:] = [float(mb or 0)]
        _fit(None)


def _label(ref) -> str:
    sub = getattr(ref, "subfolder", "") or ""
    return f"{ref.repo}/{sub}".rstrip("/")


def get(task: str, ref, precision: str, loader: Callable[[], Any], langs=None) -> Any:
    """The loaded model for (task, ref, precision), loading it with loader() if needed. The model object may set
    `.mb`; `langs` (optional) are the languages it serves, for unload(lang=...)."""
    key = (task, ref, precision)
    with _LOCK:
        e = _POOL.get(key)
        if e is not None:
            _POOL.move_to_end(key)
            e.used = time.time()
            return e.obj
    obj = loader()                                        # outside the lock: a download can take a while
    with _LOCK:
        e = _POOL.get(key)
        if e is not None:                                 # another thread loaded it meanwhile
            _POOL.move_to_end(key)
            return e.obj
        _POOL[key] = _Entry(task, _label(ref), precision, obj, float(getattr(obj, "mb", 0.0) or 0.0),
                            frozenset(langs or ()), ref)
        _fit(key)
    return obj


def _fit(keep) -> None:
    lim = memory_limit()
    if lim is None:
        return
    total = sum(e.mb for e in _POOL.values())
    for k in list(_POOL):
        if total <= lim:
            break
        if k == keep:
            continue
        total -= _POOL.pop(k).mb


def _matches(e: _Entry, task: str | None, lang: str | None) -> bool:
    if task is not None and e.task != task:
        return False
    if lang is None:
        return True
    if lang in e.langs:
        return True
    try:
        from . import manifest as M
        return M.for_language(e.task, lang) == e.ref
    except Exception:
        return False


def unload(task: str | None = None, lang: str | None = None) -> int:
    """Free loaded models: all of them, or one task's, or the ones serving a language. Returns how many.

    `yellowmist.unload` is the public form of this function.
    """
    import gc
    with _LOCK:
        gone = [k for k, e in _POOL.items() if _matches(e, task, lang)]
        for k in gone:
            del _POOL[k]
    gc.collect()
    return len(gone)


def loaded() -> list[dict]:
    """The models in memory, most recently used first.

    Returns:
        One dict per model: `task` (e.g. `"punct"`, `"glide"`, `"translate"`), `model` (the repo id or folder,
        with the subfolder), `precision` (as asked for), `mb` (size of its ONNX files) and `last_used` (seconds
        ago).
    """
    now = time.time()
    with _LOCK:
        return [{"task": e.task, "model": e.model, "precision": e.precision, "mb": round(e.mb, 1),
                 "last_used": round(now - e.used, 1)} for e in reversed(_POOL.values())]
