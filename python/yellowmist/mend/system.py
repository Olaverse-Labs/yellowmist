"""YellowMIST Mend on ONNX: autocorrect (wrong and real-word errors) plus tone-mark and accent restoration.

A port of ymkit.mend.MendSystem.fix / flag, step for step:
  1. encode the typed text; the encoder's word head flags words whose "this word is wrong" score >= tau
  2. for a flagged word: neighbours within edit distance 2 in the language's word list, scored by the candidate
     head (query . candidate vector + distance / frequency / is-typed features); change it only when the best
     candidate beats the typed word by `margin` (more if the typed form is a common spelling: the guard)
  3. restoration pass on the corrected text: put back tone marks and accents where the model is confident,
     keeping any marks the person typed
  Word-list gate (lex_gate): the word head judges words by their letters, so a typo that still looks like a word
  ("reprot", "Firday") scores low. Where calibrated, a word the head lets through is still tried when it is not in
  the word list, has 4+ characters and a word 1 edit away was seen at least lex_gate times; such a fix needs
  lex_margin times the usual margin.
Per-language settings (tau, margin, min_conf, guard, mode, lex_gate, lex_margin) come from calibration.json.
"""
from __future__ import annotations

import json
import unicodedata as ud
from dataclasses import dataclass

import numpy as np

from . import lexicon as LX
from . import marks as M

PUNCT = ".,;:!?\"'()[]«»“”‘’…"
KINDS = ("spelling", "context", "accents")


def split_core(tok: str) -> tuple[str, str, str]:
    """'"Hello,' -> ('"', 'Hello', ',')"""
    i, j = 0, len(tok)
    while i < j and tok[i] in PUNCT:
        i += 1
    while j > i and tok[j - 1] in PUNCT:
        j -= 1
    return tok[:i], tok[i:j], tok[j:]


def match_case(src: str, w: str) -> str:
    if src.isupper() and len(src) > 1:
        return w.upper()
    if src[:1].isupper():
        return w[:1].upper() + w[1:]
    return w


@dataclass(frozen=True)
class Fix:
    start: int          # where the change starts in the text you passed (a character offset)
    end: int            # where it ends (exclusive)
    before: str         # the text there now
    after: str          # what it becomes
    kind: str           # "spelling" (not a word), "context" (a real word used wrongly) or "accents" (marks put back)


@dataclass(frozen=True)
class MendResult:
    text: str           # what to show: the corrected text when the language's mode is "auto", else the input
    suggestion: str     # the model's corrected text, whatever the mode
    mode: str           # "auto" (apply), "suggest" (offer, do not apply) or "off" (language not supported well)


class MendModel:
    def __init__(self, fetch, precision: str = "auto"):
        import onnxruntime as ort
        self._fetch = fetch
        self.meta = json.load(open(fetch("mend_onnx.json"), encoding="utf-8"))
        spec = json.load(open(fetch("vocab.json"), encoding="utf-8"))
        try:
            self.cal = json.load(open(fetch("calibration.json"), encoding="utf-8"))
        except Exception:
            self.cal = {}
        self.labels, self.legal, self.langs, self.K = spec["labels"], spec["legal"], spec["langs"], spec["K"]
        self.char_id = {c: i for i, c in enumerate(spec["chars"])}
        enc = {"auto": self.meta["recommended_encoder"], "int8": self.meta["files"]["encoder_int8"],
               "fp32": self.meta["files"]["encoder_fp32"]}[precision]
        so = ort.SessionOptions()      # basic: same numbers on every ONNX Runtime build
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        self.enc = ort.InferenceSession(str(fetch(enc)), so, providers=["CPUExecutionProvider"])
        self.cand = ort.InferenceSession(str(fetch(self.meta["files"]["cand"])), so, providers=["CPUExecutionProvider"])
        self.L, self.CLEN, self.MAXC = self.meta["length"], self.meta["clen"], self.meta["maxc"]
        self.fw = np.array(self.meta["feat"]["weight"], np.float32)
        self.fb = float(self.meta["feat"]["bias"])
        self._lex: dict = {}

    # --- per language -------------------------------------------------------------------------
    def settings(self, label: str, over: dict | None = None) -> dict:
        own = self.cal.get("per_lang", {}).get(label, {})
        g = lambda k, d: own.get(k, self.cal.get(k, d))
        s = {"mode": own.get("mode", "auto"), "tau": g("tau", 0.5), "margin": g("margin", 1.0),
             "min_conf": g("min_conf", 0.5), "guard": g("guard", None),
             "lex_gate": g("lex_gate", None), "lex_margin": g("lex_margin", 1.5)}
        over = dict(over or {})
        e = over.pop("eagerness", None)
        if e is not None:
            from ..eager import mend_settings
            s = mend_settings(s, e)
        s.update({k: v for k, v in over.items() if v is not None})
        return s

    def lexicon(self, label: str):
        if label not in self._lex:
            try:
                self._lex[label] = LX.Lexicon(self._fetch(f"wordlists/{label}.tsv.gz"), label.split("_")[1])
            except Exception:
                self._lex[label] = None
        return self._lex[label]

    def supports(self, label: str) -> bool:
        return label in self.langs

    # --- model calls --------------------------------------------------------------------------
    def _encoder(self, ids: list[int], label: str):
        x = np.zeros((1, self.L), np.int64)
        x[0, :len(ids)] = ids
        cl, det, qh = self.enc.run(None, {"ids": x, "lang": np.array([self.langs.index(label)], np.int64)})
        n = len(ids)
        return cl[0, :n], det[0, :n], qh[0, :n]

    def _cand_vec(self, rows: np.ndarray) -> np.ndarray:
        return self.cand.run(None, {"cand_ids": rows.astype(np.int64)})[0]

    # --- the system ---------------------------------------------------------------------------
    def valid_as_typed(self, core: str, lex, script: str, guard) -> bool:
        if guard is None or not core or not lex:
            return False
        f = LX.fold_word(core, script)
        n = lex.count.get(f, 0)
        gmin = self.meta["guard_min_count"]
        if n < gmin:
            return False
        w = ud.normalize("NFC", core.lower())
        forms = lex.forms.get(f)
        k = (n if w == f else 0) if not forms else next((c for x, c in forms if ud.normalize("NFC", x.lower()) == w), 0)
        return k >= gmin and k / n >= guard

    @staticmethod
    def lex_gated(tf: str, lex, gate) -> bool:
        """The word-list gate: not in the list, 4+ characters, and its most frequent neighbour 1 edit away was seen
        at least `gate` times."""
        if gate is None or lex is None or len(tf) < 4 or lex.known(tf):
            return False
        nb = lex.neighbours(tf, max_distance=1, limit=1)
        return bool(nb) and lex.count.get(nb[0][0], 0) >= gate

    def _encode(self, text: str, script: str):
        ids, ends = [], []
        toks = text.split(" ")
        for k, x in enumerate(toks):
            if k:
                ids.append(self.char_id.get(" ", 1))
            fx = (M.graphemes(M.fold_text(x, script), script) if script in M.RESTORE_SCRIPTS
                  else list(ud.normalize("NFC", x)))
            a, core, b = split_core(x)
            a_len = len(M.graphemes(M.fold_text(a, script), script)) if a else 0
            core_len = len(M.graphemes(M.fold_text(core, script), script)) if core else 0
            ends.append(min(len(ids) + a_len + core_len - 1, len(ids) + len(fx) - 1) if core and fx else -1)
            ids.extend(self.char_id.get(ud.normalize("NFC", c), 1) for c in fx)
        return toks, ids, ends

    def flag(self, text: str, label: str, over: dict | None = None, ignore=frozenset()) -> list[bool]:
        s, script = self.settings(label, over), label.split("_")[1]
        toks, ids, ends = self._encode(text, script)
        if len(ids) > self.L:
            return [False] * len(toks)
        _, det, _ = self._encoder(ids, label)
        p = 1 / (1 + np.exp(-det))
        lex = self.lexicon(label) if s["lex_gate"] is not None else None

        def by_lex(t):
            core = split_core(t)[1]
            return len(core) >= 2 and core.isalpha() and self.lex_gated(LX.fold_word(core, script), lex, s["lex_gate"])
        return [e >= 0 and (float(p[e]) >= s["tau"] or by_lex(t))
                and not (ignore and ud.normalize("NFC", split_core(t)[1].lower()) in ignore)
                for t, e in zip(toks, ends)]

    def fix(self, text: str, label: str, restore: bool = True, over: dict | None = None) -> str:
        return " ".join(self.fix_detail(text, label, restore=restore, over=over)[0])

    def fix_detail(self, text: str, label: str, restore: bool = True, over: dict | None = None, kinds=None,
                   ignore=frozenset(), active=None) -> tuple[list[str], list[str | None]]:
        """The space-separated tokens after fixing, and per token what changed it: "spelling" (not a word),
        "context" (a real word used wrongly), "accents" (tone marks or accents put back) or None.
        kinds: the kinds of fix to make (default all). ignore: lowercased NFC words never changed.
        active: per token, False = read as context only, never changed."""
        kinds = set(kinds or KINDS)
        s, script = self.settings(label, over), label.split("_")[1]
        lex = self.lexicon(label)
        toks, ids, ends = self._encode(text, script)
        tags: list[str | None] = [None] * len(toks)
        if len(ids) > self.L or lex is None:
            return toks, tags
        skip = [bool(ignore) and ud.normalize("NFC", split_core(t)[1].lower()) in ignore or
                (active is not None and not active[k]) for k, t in enumerate(toks)]
        _, det, qh = self._encoder(ids, label)
        pdet = 1 / (1 + np.exp(-det))
        out_toks = list(toks)
        for k, (tok, e) in enumerate(zip(toks, ends)):
            if e < 0 or skip[k]:
                continue
            a, core, b = split_core(tok)
            if len(core) < 2 or not core.isalpha():
                continue
            tf = LX.fold_word(core, script)
            by_lex = float(pdet[e]) < s["tau"]
            if by_lex and not self.lex_gated(tf, lex, s["lex_gate"]):
                continue
            kind = "context" if lex.known(tf) else "spelling"
            if kind not in kinds:
                continue
            nb = lex.neighbours(tf, max_distance=2, limit=self.MAXC - 1)
            if not nb:
                continue
            names = [tf] + [w for w, _ in nb]
            dists = [0] + [d for _, d in nb]
            cid = np.zeros((len(names), self.CLEN), np.int64)
            for i, w in enumerate(names):
                if i == 0 and not lex.known(w):
                    continue                              # unknown typed word: blank row, as in training
                cc = [self.char_id.get(c, 1) for c in M.graphemes(w, script)][:self.CLEN]
                cid[i, :len(cc)] = cc
            feat = np.array([[d / 2.0, lex.logp(w) / 20.0, float(i == 0)] for i, (w, d) in enumerate(zip(names, dists))],
                            np.float32)
            sc = (qh[e][None].astype(np.float32) * self._cand_vec(cid)).sum(-1) + feat @ self.fw + self.fb
            j = int(sc.argmax())
            need = (s["margin"] * (s["lex_margin"] if by_lex else 1.0)
                    + (self.meta["guard_extra_margin"] if self.valid_as_typed(core, lex, script, s["guard"]) else 0.0))
            if j != 0 and float(sc[j] - sc[0]) >= need:
                out_toks[k] = a + match_case(core, lex.best_form(names[j])) + b
                tags[k] = kind
        text2 = " ".join(out_toks)
        if not restore or "accents" not in kinds or script not in M.RESTORE_SCRIPTS or label not in self.legal:
            return out_toks, tags
        final = self._restore(text2, out_toks, label, script, s, lex, skip).split(" ")
        if len(final) != len(out_toks):
            return out_toks, tags
        for k in range(len(final)):
            if tags[k] is None and final[k] != out_toks[k]:
                tags[k] = "accents"
        return final, tags

    def _restore(self, text2: str, out_toks: list[str], label: str, script: str, s: dict, lex, skip=None) -> str:
        typed = M.graphemes(text2, script)
        f, labs = M.pairs(M.fold_text(text2, script), script)
        f = f[:self.L]
        if len(f) != len(typed):
            return text2
        legal = self.legal.get(label, {})
        cand = [legal.get(c, [0]) for c in f]
        ids2 = [self.char_id.get(c, 1) for c in f]
        frozen = [False] * len(typed)                       # words valid as typed keep their marks
        if s["guard"] is not None or (skip and any(skip)):  # so do ignored words and words outside the range
            spans, pos = [], 0
            for k, tok in enumerate(out_toks):
                if k:
                    pos += 1
                n_g = len(M.graphemes(tok, script))
                spans.append((pos, pos + n_g, tok))
                pos += n_g
            if pos == len(typed):
                for k, (a0, b0, tok) in enumerate(spans):
                    if (skip and skip[k]) or self.valid_as_typed(split_core(tok)[1], lex, script, s["guard"]):
                        frozen[a0:b0] = [True] * (b0 - a0)
        logits, _, _ = self._encoder(ids2, label)
        out = []
        for t, (base, g) in enumerate(zip(f, typed)):
            c = cand[t]
            g_nfc = ud.normalize("NFC", g)
            if len(c) <= 1 or g_nfc != base or frozen[t]:
                out.append(g_nfc)
                continue
            c = c[:self.K]
            z = logits[t, c].astype(np.float64)
            p = np.exp(z - z.max())
            p /= p.sum()
            j = int(p.argmax())
            out.append(M.apply(base, self.labels[c[j]]) if float(p[j]) >= s["min_conf"] else g_nfc)
        return ud.normalize("NFC", "".join(out))
