"""Download and run one exported model: fixed-length ONNX with a padding mask (see onnx.json in each model repo)."""
from __future__ import annotations

import json
import os
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np

from . import pool
from .manifest import ModelRef

_LOCK = threading.Lock()


def cache_dir() -> str | None:
    return os.environ.get("YELLOWMIST_CACHE")


@lru_cache(maxsize=None)
def _count_download(repo: str) -> None:
    """Models kept in a folder of a shared repo (one folder per region) are invisible to the Hub's download count,
    which only counts requests for the repo's root config.json. Ask for it once per repo per session (from main:
    older pinned revisions don't have it); never fails, skipped offline."""
    if os.environ.get("HF_HUB_OFFLINE", "").lower() in ("1", "true", "yes"):
        return
    try:
        from huggingface_hub import hf_hub_download
        hf_hub_download(repo, "config.json", revision="main", cache_dir=cache_dir(), etag_timeout=3)
    except Exception:
        pass


def fetch(ref: ModelRef, filename: str) -> Path:
    """One file of a model repo, downloaded once and cached (offline afterwards: HF_HUB_OFFLINE=1)."""
    sub = getattr(ref, "subfolder", "")
    if Path(ref.repo).is_dir():                              # a local model folder (ym.register)
        return Path(ref.repo) / sub / filename
    from huggingface_hub import hf_hub_download
    if sub:
        _count_download(ref.repo)
    return Path(hf_hub_download(ref.repo, filename, subfolder=sub or None, revision=ref.revision, cache_dir=cache_dir()))


class Model:
    """An exported YellowMIST task model. run(seqs) pads each token list to the model length and returns the
    outputs (one array per head) cut back to each sequence's own length."""

    def __init__(self, ref: ModelRef, precision: str = "auto", threads: int | None = None):
        import onnxruntime as ort
        self.ref = ref
        self.meta = json.load(open(fetch(ref, "onnx.json"), encoding="utf-8"))
        vocab = json.load(open(fetch(ref, "vocab.json"), encoding="utf-8"))
        self.ids = {t: i for i, t in enumerate(vocab["vocab"])}
        self.labels = list(self.meta.get("classes") or vocab["labels"])
        self.length = int(self.meta["length"])
        if precision == "auto":
            name = self.meta["recommended"]
        elif precision in ("int8", "fp32"):
            name = self.meta["files"][precision]
        else:
            raise ValueError("precision must be 'auto', 'int8' or 'fp32'")
        so = ort.SessionOptions()      # basic: no kernel fusions, so every ONNX Runtime build gives the same numbers
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        if threads:
            so.intra_op_num_threads = threads
        path = fetch(ref, name)
        self.session = ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])
        self.mb = pool.files_mb(path)
        self.outputs = self.meta["outputs"]

    def token(self, t: str) -> int:
        return self.ids[t]

    def chars(self, text: str) -> list[int]:
        return [self.ids.get(c, 1) for c in text]          # 1 = <unk>

    def run(self, seqs: list[list[int]], batch: int = 16) -> list[list[np.ndarray]]:
        L = self.length
        out: list[list[np.ndarray]] = []
        for i in range(0, len(seqs), batch):
            chunk = seqs[i:i + batch]
            x = np.zeros((len(chunk), L), np.int64)
            m = np.zeros((len(chunk), L), np.float32)
            for j, s in enumerate(chunk):
                s = s[:L]
                x[j, :len(s)], m[j, :len(s)] = s, 1
            with _LOCK:
                res = self.session.run(None, {"ids": x, "mask": m})
            for j, s in enumerate(chunk):
                n = min(len(s), L)
                out.append([r[j, :n] for r in res])
        return out


def load(ref: ModelRef, precision: str = "auto", task: str = "model") -> Model:
    """The loaded model (kept in the shared pool: see yellowmist.pool)."""
    return pool.get(task, ref, precision, lambda: Model(ref, precision))
