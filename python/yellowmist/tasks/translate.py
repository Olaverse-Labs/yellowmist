"""Translation with small third-party models (proof of concept): Helsinki-NLP OPUS-MT tiny (Marian) exported to ONNX.

    ym.translate("how are you i hope all is well", "eng_Latn", "fra_Latn")

The model folder holds encoder.onnx + decoder.onnx (and int8 copies), translate.json and spm.json (the SentencePiece
pieces and scores, indexed by vocabulary id). Text with no sentence marks gets its punctuation back first (punct),
then each sentence is translated with greedy decoding. Python, JavaScript and Rust run the same steps.
"""
from __future__ import annotations

import json
import os
import threading
import unicodedata

import numpy as np

from .. import manifest as M
from .. import pool
from ..manifest import ModelRef, YellowMistError
from ..runtime import fetch

ENDS = set(".!?…。؟।")
CHUNK = 100
_LOCK = threading.Lock()


PIVOT = "eng_Latn"
SIZES = ("standard", "mini")


def opt_in_default() -> bool:
    """YELLOWMIST_ALLOW_OPT_IN=1 makes opt-in models usable by default (allow_opt_in / include_opt_in left unset)."""
    return os.environ.get("YELLOWMIST_ALLOW_OPT_IN", "").strip().lower() in ("1", "true", "yes", "on")


def _why(key: str) -> str:
    return _entries().get(key, {}).get("opt_in_reason") or "its training-data licence is unclear"


def _entries() -> dict:
    return M.manifest().get("translate", {})


def pairs(include_opt_in: bool | None = None) -> list[str]:
    """Every built-in translation pair, e.g. `["eng_Latn>fra_Latn", ...]`.

    Pairs reached only by going through English are not listed.

    Args:
        include_opt_in: Also list opt-in pairs (see `translate`). `None`: only when the environment has
            `YELLOWMIST_ALLOW_OPT_IN=1`.

    Returns:
        The pairs as `"src>tgt"` strings, sorted.
    """
    inc = opt_in_default() if include_opt_in is None else include_opt_in
    return sorted(k for k, e in _entries().items() if inc or not e.get("opt_in"))


def sizes(src: str, tgt: str) -> list[str]:
    """The model sizes built in for a pair.

    Args:
        src: Source language label, e.g. `"eng_Latn"`.
        tgt: Target language label.

    Returns:
        `["standard", "mini"]`, `["standard"]` or `["mini"]`; `[]` when the pair has no model of its own (it may
        still translate through English). Opt-in pairs are included.
    """
    e = _entries().get(f"{src}>{tgt}")
    return [] if e is None else [z for z in SIZES if z in _sizes(e)]


def _sizes(e: dict) -> dict:
    return e.get("sizes") or {"standard": e.get("subfolder", "")}


def _usable(key: str, allow_opt_in: bool) -> bool:
    e = _entries().get(key)
    return e is not None and (allow_opt_in or not e.get("opt_in"))


def _ref_of(key: str, size: str) -> ModelRef:
    e = _entries()[key]
    zs = _sizes(e)
    if size == "auto":
        size = "standard" if "standard" in zs else "mini"
    if size not in zs:
        raise YellowMistError(f"no {size!r} model for {key}; sizes: {', '.join(z for z in SIZES if z in zs)}")
    return ModelRef("translate", key, e["repo"], e["revision"], tuple(key.split(">")), e.get("stability", "stable"),
                    zs[size])


def _route(src: str, tgt: str, size: str, allow_opt_in: bool, pivot) -> list[ModelRef]:
    """The model(s) to run: the pair's own model, or src -> English -> tgt when there is none (pivot="auto")."""
    key = f"{src}>{tgt}"
    if _usable(key, allow_opt_in):
        return [_ref_of(key, size)]
    a, b = f"{src}>{PIVOT}", f"{PIVOT}>{tgt}"
    if pivot and PIVOT not in (src, tgt) and _usable(a, allow_opt_in) and _usable(b, allow_opt_in):
        return [_ref_of(a, size if size in sizes(src, PIVOT) else "auto"),
                _ref_of(b, size if size in sizes(PIVOT, tgt) else "auto")]
    if pivot and PIVOT not in (src, tgt) and _usable(a, True) and _usable(b, True):
        hop = a if not _usable(a, False) else b
        raise YellowMistError(f"{key} goes through English, and {hop} is opt-in ({_why(hop)}). "
                              "Pass allow_opt_in=True to use it anyway.")
    e = _entries().get(key)
    if e is not None and e.get("opt_in"):
        raise YellowMistError(f"the {key} model is opt-in: {_why(key)}. "
                              "Pass allow_opt_in=True to use it anyway.")
    raise YellowMistError(f"no translation model for {key}" + ("" if pivot else " (pivot through English is off)")
                          + "; see yellowmist.translate_pairs()")


def normalize(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).split())


def sentences(text: str) -> list[str]:
    """Split after . ! ? … (and other sentence marks) when a space follows."""
    out, cur, cs = [], [], list(text)
    for i, c in enumerate(cs):
        cur.append(c)
        if c in ENDS and i + 1 < len(cs) and cs[i + 1] == " ":
            out.append("".join(cur).strip())
            cur = []
    if "".join(cur).strip():
        out.append("".join(cur).strip())
    res = []                                   # no marks for a long stretch: 100-word pieces (the model's window)
    for s in out:
        w = s.split(" ")
        res += [" ".join(w[i:i + CHUNK]) for i in range(0, len(w), CHUNK)]
    return [s for s in res if s]


OOV = -2                      # a SentencePiece piece the vocabulary lacks (Marian turns it into <unk>)


class Spm:
    """SentencePiece unigram encoding (Viterbi over the pieces' scores) with the model's own vocabulary ids."""

    def __init__(self, meta: dict):
        self.pieces = [p for p, _ in meta["pieces"]]
        self.target = meta.get("target_pieces") or self.pieces     # a separate target vocabulary, if the model has one
        self.score = {p: (i, float(s)) for i, (p, s) in enumerate(meta["pieces"]) if s is not None}
        self.unk = int(meta["unk"])
        for p, sc in (meta.get("oov") or {}).items():               # pieces the vocabulary lacks: <unk>, one each
            self.score.setdefault(p, (OOV, float(sc)))
        # an unknown span is looked up as text in the vocabulary (Marian's tokenizer does: "Q" can be a vocabulary entry
        # the SentencePiece model doesn't know)
        self.ids: dict[str, int] = {}
        for i, p in enumerate(self.pieces):
            if p:
                self.ids.setdefault(p, i)
        self.unk_score = min(s for _, s in self.score.values()) - 10.0
        self.maxlen = max(len(p) for p in self.score)

    def encode(self, s: str) -> list[int]:
        if not s:
            return []
        x = "▁" + s.replace(" ", "▁")
        n = len(x)
        best = [-np.inf] * (n + 1)
        back: list[tuple[int, int]] = [(0, 0)] * (n + 1)
        best[0] = 0.0
        for i in range(n):
            if best[i] == -np.inf:
                continue
            for ln in range(1, min(self.maxlen, n - i) + 1):
                hit = self.score.get(x[i:i + ln])
                if hit is None:
                    if ln != 1:
                        continue
                    hit = (self.unk, self.unk_score)
                v = best[i] + hit[1]
                if v > best[i + ln]:
                    best[i + ln], back[i + ln] = v, (i, hit[0])
        segs, j = [], n
        while j > 0:
            i, t = back[j]
            if t == self.unk and segs and segs[-1][2] == self.unk:
                segs[-1] = (i, segs[-1][1], t)             # consecutive unknown characters: one span
            else:
                segs.append((i, j, t))
            j = i
        return [self.ids.get(x[i:j], self.unk) if t == self.unk else self.unk if t == OOV else t
                for i, j, t in reversed(segs)]

    def decode(self, ids: list[int], skip: set) -> str:
        s = "".join(self.target[i] for i in ids if i not in skip and i < len(self.target)).replace("▁", " ")
        return " ".join(s.split())


class Translator:
    def __init__(self, ref: ModelRef, precision: str = "auto"):
        import onnxruntime as ort
        self.ref = ref
        self.meta = json.load(open(fetch(ref, "translate.json"), encoding="utf-8"))
        self.spm = Spm(json.load(open(fetch(ref, "spm.json"), encoding="utf-8")))
        name = self.meta["recommended"] if precision == "auto" else precision
        if name not in self.meta["files"]:
            raise ValueError("precision must be 'auto', 'int8' or 'fp32'")
        files = self.meta["files"][name]
        so = ort.SessionOptions()
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        so.add_session_config_entry("session.disable_quant_qdq", "1")   # int8 weights expanded once, at load
        mk = lambda f: ort.InferenceSession(str(fetch(ref, f)), so, providers=["CPUExecutionProvider"])
        self.enc, self.dec = mk(files["encoder"]), mk(files["decoder"])
        self.mb = pool.files_mb(fetch(ref, files["encoder"]), fetch(ref, files["decoder"]))
        self.eos, self.pad, self.start = int(self.meta["eos"]), int(self.meta["pad"]), int(self.meta["start"])
        self.max_input = int(self.meta.get("max_input", 256))
        self.max_output = int(self.meta.get("max_output", 256))
        # a model with several target languages expects a tag (e.g. ">>fra<<") as the first source token
        self.tags = {k: self.spm.pieces.index(v) for k, v in (self.meta.get("targets") or {}).items()}

    def ids(self, s: str, tgt: str | None = None) -> list[int]:
        if self.tags:
            if tgt not in self.tags:
                raise YellowMistError(f"this model translates into {', '.join(sorted(self.tags))}, not {tgt}")
            return [self.tags[tgt]] + self.spm.encode(s)[: self.max_input - 2] + [self.eos]
        return self.spm.encode(s)[: self.max_input - 1] + [self.eos]

    def generate(self, src: list[int]) -> list[int]:
        """Greedy decoding with a cache: the encoder gives each decoder layer's cross-attention keys/values once; every
        step feeds one token and the self-attention keys/values so far (empty at the start), and scores the whole
        vocabulary. The padding token is never chosen; the first (lowest id) wins a tie, as in JS and Rust."""
        n = len(src)
        x = np.array([src], np.int64)
        m = np.ones((1, n), np.int64)
        L, H, D = int(self.meta["layers"]), int(self.meta["heads"]), int(self.meta["head_dim"])
        with _LOCK:
            enc = dict(zip([o.name for o in self.enc.get_outputs()], self.enc.run(None, {"input_ids": x, "attention_mask": m})))
            cross = {f"cross_{t}{i}": enc[f"cross_{t}{i}"] for i in range(L) for t in "kv"}
            past = {f"past_{t}{i}": np.zeros((1, H, 0, D), np.float32) for i in range(L) for t in "kv"}
            names = [o.name for o in self.dec.get_outputs()]
            tok, out = self.start, []
            for step in range(min(self.max_output - 1, 3 * n + 10)):
                res = dict(zip(names, self.dec.run(None, {"input_ids": np.array([[tok]], np.int64),
                                                          "position": np.array([step], np.int64),
                                                          "encoder_attention_mask": m, **past, **cross})))
                past = {f"past_{t}{i}": res[f"present_{t}{i}"] for i in range(L) for t in "kv"}
                row = res["logits"][0].astype(np.float32)
                row[self.pad] = -np.inf
                tok = int(np.argmax(row))
                if tok == self.eos:
                    break
                out.append(tok)
        return out

    def sentence(self, s: str, tgt: str | None = None) -> str:
        return self.spm.decode(self.generate(self.ids(s, tgt)), {self.eos, self.pad, self.spm.unk})


def _load(ref: ModelRef, precision: str) -> Translator:
    return pool.get("translate", ref, precision, lambda: Translator(ref, precision), langs=_langs_of(ref))


def _langs_of(ref: ModelRef) -> set:
    """The languages a translation folder serves, from its name (eng_Latn-fra_Latn/...), for unload(lang=...)."""
    head = (getattr(ref, "subfolder", "") or "").split("/")[0]
    return set(head.split("-")) if "-" in head and "_" in head else set()


def needs_punct(s: str) -> bool:
    return not any(c in ENDS for c in s) and len(s.split()) >= 3


def translate(text: str, src: str, tgt: str, *, punct: str | bool = "auto", precision: str = "auto",
              size: str = "auto", model: str | None = None, revision: str = "main", pivot: bool = True,
              allow_opt_in: bool | None = None) -> str:
    """Translate `text` from `src` to `tgt` (FLORES-style labels, e.g. `"eng_Latn"` -> `"fra_Latn"`).

    The text is normalised (NFKC, single spaces), split into sentences, and each sentence is translated with
    greedy decoding.

    Args:
        text: The text to translate.
        src: Source language label.
        tgt: Target language label.
        punct: `"auto"` restores punctuation first when the text has no sentence marks and at least three words
            (speech transcripts, chat), `True` always, `False` never. Needs a punct model for `src`; skipped if
            there is none.
        precision: `"auto"`, `"int8"` or `"fp32"`.
        size: `"auto"` (the standard model, or mini when that is the only one), `"standard"` or `"mini"`
            (smaller, faster). When going through English, a leg without that size uses `"auto"`.
        model: Your own model: a Hub repo id or a local folder with a translate.json (e.g. from
            `yellowmist export-translate`). `size`, `pivot` and `allow_opt_in` then do not apply.
        revision: Hub revision of `model`.
        pivot: With no model for the pair, translate through English (`src` -> `eng_Latn` -> `tgt`).
        allow_opt_in: Also use opt-in models: low quality (FLORES chrF below 35) or trained partly on data whose
            licence is unclear (see `translate_pairs`). `None`: `YELLOWMIST_ALLOW_OPT_IN=1` turns it on for the
            process.

    Returns:
        The translated text. `""` for empty or blank text.

    Raises:
        ValueError: `size` is not `"auto"`, `"standard"` or `"mini"`, or `precision` is not one the model has.
        YellowMistError: No model for the pair (and no route through English); the model, or one leg through
            English, is opt-in and `allow_opt_in` is off; the pair has no model of the `size` asked for; or a
            model with several targets does not translate into `tgt`.

    Example:
        ```python
        ym.translate("how are you i hope all is well", "eng_Latn", "fra_Latn")
        ym.translate("Good morning", "eng_Latn", "hau_Latn", size="mini")
        ```
    """
    if size not in ("auto",) + SIZES:
        raise ValueError("size must be 'auto', 'standard' or 'mini'")
    if model:
        route = [M.custom_ref("translate", model, revision)]
    else:
        route = _route(src, tgt, size, opt_in_default() if allow_opt_in is None else allow_opt_in, pivot)
    s = normalize(text)
    if not s:
        return ""
    if punct is True or (punct == "auto" and needs_punct(s)):
        try:
            from .punct import punct as _punct
            s = normalize(_punct(s, src))
        except YellowMistError:
            pass
    for i, r in enumerate(route):
        tr = _load(r, precision)
        to = tgt if i == len(route) - 1 else PIVOT
        s = " ".join(tr.sentence(p, to) for p in sentences(s))
    return s
