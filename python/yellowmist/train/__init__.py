"""Continue pretraining a YellowMIST encoder on your own text, or fine-tune a task on it, then export the result in
the format the yellowmist runtime loads (ONNX, fixed length, int8 + fp32) and use it with ym.register(...).

    pip install "yellowmist[train]"          # torch, dew-lm, transformers, onnx
    from yellowmist import train as T
    enc = T.Encoder.load("WA")                                    # YellowMIST-Encoder-15M-WA from the Hub
    enc.add_languages({"xyz_Latn": my_texts})                     # optional: a language the encoder has not seen
    T.continue_pretraining(enc, {"yor_Latn": texts, "xyz_Latn": my_texts}, steps=2000)
    sw = T.finetune_switch(enc, {"yor_Latn": yo, "eng_Latn": en}, steps=3000)
    sw.save("my-switch")                                          # files + ONNX export + parity check
    import yellowmist as ym
    ym.register("switch", "my-switch")                            # now ym.switch(...) uses it for those languages

Same recipes as the published models: span masking (15%, 3-character spans) on [language tag + text + <eot>]
streams for pretraining; for Switch, mixed text spliced from your paragraphs (runs and single inserted words,
English words relabelled where they dominate); for Punct, punctuation removed and text lowercased.
"""
from __future__ import annotations

import json
import random
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np

if TYPE_CHECKING:
    import torch

from ..text import P_ALL, nfc

SPECIAL = ["<pad>", "<unk>", "<mask>", "<eot>"]
PAD, UNK, MASK, EOT = 0, 1, 2, 3
ORG = "olaverse"


def _torch():
    import torch
    return torch


def _device(device=None):
    torch = _torch()
    return torch.device(device or ("cuda" if torch.cuda.is_available() else "cpu"))


# --- the encoder ------------------------------------------------------------------------------------

class Encoder:
    """A YellowMIST character encoder (Dew hybrid, 15M parameters) with its vocabulary.

    Make one with `Encoder.load`. Needs `pip install "yellowmist[train]"`.

    Attributes:
        model: The PyTorch model (`dew.DewForMaskedLM`).
        vocab: Every token: special tokens, language tags (`<|lang:xxx_Xxxx|>`) and characters.
        labels: The language labels it knows.
        source: Where it was loaded from.
    """

    def __init__(self, model, vocab: list[str], labels: list[str], source: str):
        self.model, self.vocab, self.labels, self.source = model, vocab, labels, source
        self.ids = {t: i for i, t in enumerate(vocab)}

    @classmethod
    def load(cls, region_or_path: str, revision: str | None = None) -> "Encoder":
        """Load an encoder.

        Args:
            region_or_path: A region code (`"WA"`, `"EU"`, ...: `olaverse/YellowMIST-Encoder-15M-<region>`), a Hub
                repo id, a folder inside a Hub repo (`"org/repo/WA"`, as in the one-repo releases), or a local
                folder with config.json, model.safetensors and vocab.json.
            revision: Hub revision. Default: the repo's default branch.

        Returns:
            The encoder, on the CPU.

        Raises:
            ImportError: The `train` extra is not installed.
            OSError: The Hub repo or a file in it cannot be found or downloaded.
        """
        from dew import DewForMaskedLM
        p = Path(region_or_path)
        if not p.is_dir():
            from huggingface_hub import snapshot_download
            repo = region_or_path if "/" in region_or_path else f"{ORG}/YellowMIST-Encoder-15M-{region_or_path}"
            org, name, *sub = repo.split("/")
            pre = "/".join(sub) + "/" if sub else ""
            p = Path(snapshot_download(f"{org}/{name}", revision=revision,
                                       allow_patterns=[pre + f for f in ("config.json", "model.safetensors", "vocab.json")]))
            p = p / pre if pre else p
        model = DewForMaskedLM.from_pretrained(p)
        v = json.load(open(p / "vocab.json", encoding="utf-8"))
        return cls(model, list(v["vocab"]), list(v["labels"]), str(region_or_path))

    def tag(self, lang: str) -> int:
        """The vocabulary id of `lang`'s language tag.

        Raises:
            ValueError: The encoder does not know `lang` (add it with `add_languages`).
        """
        t = f"<|lang:{lang}|>"
        if t not in self.ids:
            raise ValueError(f"{lang} is not in this encoder; add it with enc.add_languages({{'{lang}': texts}})")
        return self.ids[t]

    def encode(self, text: str) -> list[int]:
        """Character ids for `text`; characters not in the vocabulary become `<unk>`."""
        return [self.ids.get(c, UNK) for c in text]

    def add_languages(self, texts: dict[str, list[str]], min_char_count: int = 20) -> list[str]:
        """Add language tags, and characters seen often enough, for languages the encoder has not seen.

        The new embeddings start from the mean of the existing ones. Train afterwards (e.g.
        `continue_pretraining`) so they learn something.

        Args:
            texts: `{language label: [paragraphs]}`. Labels the encoder knows already get no new tag.
            min_char_count: A new character is added when it appears at least this many times.

        Returns:
            The characters added, sorted. `[]` when nothing was added.
        """
        new_tags = [f"<|lang:{l}|>" for l in texts if f"<|lang:{l}|>" not in self.ids]
        counts: dict[str, int] = {}
        for ts in texts.values():
            for t in ts:
                for c in nfc(t):
                    counts[c] = counts.get(c, 0) + 1
        new_chars = sorted(c for c, n in counts.items() if n >= min_char_count and c not in self.ids)
        if not new_tags and not new_chars:
            return []
        torch = _torch()
        old = len(self.vocab)
        self.vocab += new_tags + new_chars
        self.labels += [t[7:-2] for t in new_tags]
        self.ids = {t: i for i, t in enumerate(self.vocab)}
        emb = self.model.get_input_embeddings().weight.data
        mean = emb.mean(0, keepdim=True)
        self.model.resize_token_embeddings(len(self.vocab))
        with torch.no_grad():
            self.model.get_input_embeddings().weight[old:] = mean
        return new_chars

    def save(self, out: str | Path) -> Path:
        """Save the encoder (PyTorch weights, config.json, vocab.json) to a folder; `Encoder.load` reads it back.

        This is not a runtime model: fine-tune a task and save that (`TaskModel.save`) to use it with `register`.

        Returns:
            The folder.
        """
        out = Path(out)
        out.mkdir(parents=True, exist_ok=True)
        self.model.save_pretrained(out)
        json.dump({"vocab": self.vocab, "labels": self.labels}, open(out / "vocab.json", "w", encoding="utf-8"), ensure_ascii=False)
        return out


def _mask(x, rate: float, first_char: int, V: int):
    """Span masking: 3-character spans starting at rate/3 of positions (the published encoders' recipe)."""
    torch = _torch()
    import torch.nn.functional as F
    B, T = x.shape
    starts = (torch.rand(B, T, device=x.device) < rate / 3).float()
    m = (F.max_pool1d(F.pad(starts[:, None], (2, 0)), 3, 1)[:, 0] > 0) & (x != PAD)
    labels = torch.where(m, x, torch.full_like(x, -100))
    r = torch.rand(B, T, device=x.device)
    rnd = torch.randint(first_char, V, (B, T), device=x.device)
    inp = torch.where(m & (r < 0.8), torch.full_like(x, MASK), x)
    return torch.where(m & (r >= 0.8) & (r < 0.9), rnd, inp), labels


def continue_pretraining(enc: Encoder, texts: dict[str, list[str]], steps: int = 2000, batch: int = 32, ctx: int = 512,
                         lr: float = 2e-4, mask_rate: float = 0.15, device: str | None = None, log_every: int = 100, seed: int = 0) -> list[float]:
    """Keep pretraining the encoder on your text (masked characters, 3-character spans).

    Trains `enc` in place, on a GPU when there is one, and prints the loss as it goes.

    Args:
        enc: The encoder, from `Encoder.load`.
        texts: `{language label: [paragraphs]}`. Every label must be known to `enc` (see `Encoder.add_languages`).
        steps: Training steps.
        batch: Sequences per step.
        ctx: Characters per sequence.
        lr: Peak learning rate (warm-up, then linear decay to a tenth).
        mask_rate: Share of characters masked.
        device: A device name such as `"cuda"` or `"cpu"` (a `torch.device` works too). Default: `"cuda"` when
            available, else `"cpu"`.
        log_every: Record (and print) the loss every this many steps.
        seed: Random seed for the batches.

    Returns:
        The loss at step 1 and every `log_every` steps.

    Raises:
        ValueError: A label in `texts` is not in the encoder, or there is not enough text (more than `ctx`
            characters are needed; a few thousand at least).
    """
    torch = _torch()
    dev = _device(device)
    rng = np.random.default_rng(seed)
    parts = []
    for lang, ts in texts.items():
        tag = enc.tag(lang)
        for t in ts:
            t = " ".join(nfc(t).split())
            if t:
                parts.append(np.array([tag] + enc.encode(t) + [EOT], np.int64))
    rng.shuffle(parts)
    data = np.concatenate(parts)
    if len(data) <= ctx + 1:
        raise ValueError("not enough text: give at least a few thousand characters")
    m = enc.model.to(dev).train()
    first_char = len(SPECIAL) + len([v for v in enc.vocab if v.startswith("<|lang:")])
    V = len(enc.vocab)
    opt = torch.optim.AdamW(m.parameters(), lr=lr, weight_decay=0.1, betas=(0.9, 0.98))
    warm = max(1, min(200, steps // 10))
    hist = []
    for s in range(1, steps + 1):
        for g in opt.param_groups:
            g["lr"] = lr * min(1, s / warm) * max(0.1, 1 - s / steps)
        ix = rng.integers(0, len(data) - ctx, batch)
        x = torch.from_numpy(np.stack([data[i:i + ctx] for i in ix])).to(dev)
        inp, lab = _mask(x, mask_rate, first_char, V)
        with torch.autocast(dev.type, dtype=torch.bfloat16, enabled=dev.type == "cuda"):
            loss = m(input_ids=inp, labels=lab).loss
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(m.parameters(), 1.0)
        opt.step()
        if s % log_every == 0 or s == 1:
            hist.append(float(loss))
            print(f"step {s}/{steps} loss {float(loss):.3f}", flush=True)
    m.eval()
    return hist


# --- task heads -----------------------------------------------------------------------------------

@dataclass
class TaskModel:
    """An encoder and its head(s) fine-tuned for a task, ready to save in the yellowmist runtime format.

    Returned by `finetune_switch` and `finetune_punct`.

    Attributes:
        task: `"Switch"` or `"Punct"`.
        enc: The fine-tuned encoder.
        heads: The output heads (a `torch.nn.ModuleDict`).
        classes: The output classes: the language labels plus `"other"` (Switch), or the punctuation classes.
        extra: For Punct, what goes into punct.json (classes, the marks each language uses, cased languages).
    """
    task: str                   # "Switch" or "Punct"
    enc: Encoder
    heads: object               # torch.nn.ModuleDict
    classes: list[str]
    extra: dict = field(default_factory=dict)

    def save(self, out: str | Path, length: int = 256, check: bool = True) -> Path:
        """Write the model in the format the yellowmist runtime loads.

        The folder gets config.json, vocab.json, the PyTorch weights (switch.pt or punct.pt, plus punct.json for
        Punct), model.onnx, model.int8.onnx and onnx.json. It works with `ym.register(task, folder)` and
        `model=folder`, and can be pushed to the Hub with `push_to_hub`.

        Args:
            out: The folder. Created if missing; files in it are overwritten.
            length: The fixed sequence length of the ONNX model, in characters.
            check: Compare the int8 ONNX model with PyTorch on random inputs. When fewer than 98% of the
                predictions agree, onnx.json recommends the fp32 file instead.

        Returns:
            The folder.
        """
        torch = _torch()
        out = Path(out)
        out.mkdir(parents=True, exist_ok=True)
        enc = self.enc.model.model.cpu().float().eval()
        heads = self.heads.cpu().float().eval()
        self.enc.model.config.save_pretrained(out)
        json.dump({"vocab": self.enc.vocab, "labels": self.enc.labels}, open(out / "vocab.json", "w", encoding="utf-8"), ensure_ascii=False)
        if self.task == "Switch":
            torch.save({"enc": enc.state_dict(), "head": heads["logits"].state_dict(), "labels": self.classes}, out / "switch.pt")
        else:
            torch.save({"enc": enc.state_dict(), "heads": heads.state_dict(), "classes": self.classes}, out / "punct.pt")
            json.dump(self.extra, open(out / "punct.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
        export_onnx(enc, heads, out, self.task, self.classes, length, check, self.enc)
        return out


def export_onnx(enc: torch.nn.Module, heads: torch.nn.ModuleDict, out: Path, task: str, classes: list[str], length: int = 256, check: bool = True, encoder: Encoder | None = None) -> dict:
    """ONNX export in the yellowmist runtime format: ids int64 [b, L] + mask float32 [b, L] -> head outputs.

    Most people call `TaskModel.save`, which calls this. Writes model.onnx, model.int8.onnx (weight-only int8)
    and onnx.json to `out`.

    Args:
        enc: The encoder's inner torch module.
        heads: The heads, a `torch.nn.ModuleDict`.
        out: The folder (must exist).
        task: `"Switch"`, `"Segment"` or `"Punct"`.
        classes: The output classes (stored in onnx.json for Switch).
        length: The fixed sequence length.
        check: Run the int8 parity check (see `TaskModel.save`).
        encoder: The `Encoder`, for its vocabulary size in the check.

    Returns:
        The contents of onnx.json.
    """
    import os
    os.environ["DEW_NO_FLA"] = "1"
    torch = _torch()
    names = ["logits"] if task in ("Switch", "Segment") else ["punct", "case"]

    class W(torch.nn.Module):
        def __init__(self):
            super().__init__()
            self.enc, self.heads = enc, heads

        def forward(self, ids, mask):
            h = self.enc(ids, attention_mask=mask)[0]
            return tuple(self.heads[k](h) for k in names)
    w = W().eval()
    with torch.no_grad():
        torch.onnx.export(w, (torch.zeros(1, length, dtype=torch.long), torch.ones(1, length)), str(out / "model.onnx"),
                          input_names=["ids", "mask"], output_names=names, opset_version=17, dynamo=False,
                          dynamic_axes={"ids": {0: "batch"}, "mask": {0: "batch"}, **{n: {0: "batch"} for n in names}})
    from .woq import convert
    convert(str(out / "model.onnx"), str(out / "model.int8.onnx"))   # weight-only int8: same numbers on every runtime
    meta = {"length": length, "inputs": {"ids": "int64 [batch, length]", "mask": "float32 [batch, length]"},
            "outputs": names, "pad_id": 0, "first_token": "<eot>" if task == "Switch" else "<|lang:{label}|>",
            "files": {"fp32": "model.onnx", "int8": "model.int8.onnx"}, "recommended": "model.int8.onnx",
            "task": task, "classes": classes if task == "Switch" else None}
    if check:
        import onnxruntime as ort
        rng = np.random.default_rng(0)
        agree, n = 0, 0
        so = ort.SessionOptions()
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
        sess = ort.InferenceSession(str(out / "model.int8.onnx"), so, providers=["CPUExecutionProvider"])
        V = len(encoder.vocab) if encoder else 100
        for _ in range(8):
            T = int(rng.integers(30, length))
            seq = rng.integers(len(SPECIAL), V, T)
            with torch.no_grad():
                ref = w(torch.tensor([seq]), torch.ones(1, T))
            x = np.zeros((1, length), np.int64)
            mk = np.zeros((1, length), np.float32)
            x[0, :T], mk[0, :T] = seq, 1
            got = sess.run(None, {"ids": x, "mask": mk})
            for r, g in zip(ref, got):
                agree += int((r[0].numpy().argmax(-1) == g[0, :T].argmax(-1)).sum())
                n += T
        meta["parity"] = {"int8_argmax_agree_random_inputs": round(agree / max(n, 1), 4)}
        if agree / max(n, 1) < 0.98:
            meta["recommended"] = "model.onnx"
    json.dump(meta, open(out / "onnx.json", "w"), indent=1)
    return meta


def _train_heads(enc: Encoder, heads, batches, steps: int, lr: float, device=None, log_every: int = 200):
    torch = _torch()
    import torch.nn.functional as F
    dev = _device(device)
    m = enc.model.model.to(dev).train()
    heads.to(dev).train()
    params = list(m.parameters()) + list(heads.parameters())
    opt = torch.optim.AdamW(params, lr=lr, weight_decay=0.01)
    for s in range(1, steps + 1):
        for g in opt.param_groups:
            g["lr"] = lr * min(1, s / 200) * max(0.05, 1 - s / steps)
        X, Ys, A = next(batches)
        X, A = X.to(dev), A.to(dev)
        with torch.autocast(dev.type, dtype=torch.bfloat16, enabled=dev.type == "cuda"):
            h = m(X, attention_mask=A)[0]
        loss = 0
        for name, Y in Ys.items():
            lg = heads[name](h.float())
            if (Y != -100).any():
                loss = loss + F.cross_entropy(lg.reshape(-1, lg.shape[-1]), Y.to(dev).reshape(-1), ignore_index=-100)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(params, 1.0)
        opt.step()
        if s % log_every == 0 or s == 1:
            print(f"step {s}/{steps} loss {float(loss):.4f}", flush=True)
    m.eval()
    heads.eval()


def _pad(rows, L):
    torch = _torch()
    T = max(len(r[0]) for r in rows)
    X = torch.zeros(len(rows), T, dtype=torch.long)
    A = torch.zeros(len(rows), T)
    Ys = {k: torch.full((len(rows), T), -100, dtype=torch.long) for k in rows[0][1]}
    for i, (ids, ys) in enumerate(rows):
        X[i, :len(ids)] = torch.tensor(ids)
        A[i, :len(ids)] = 1
        for k, y in ys.items():
            Ys[k][i, :len(y)] = torch.tensor(y)
    return X, Ys, A


def finetune_switch(enc: Encoder, texts: dict[str, list[str]], steps: int = 3000, batch: int = 32, ctx: int = 256,
                    lr: float = 3e-4, mono: float = 0.3, ins: float = 0.5, device: str | None = None, seed: int = 0) -> TaskModel:
    """Fine-tune a code-switching detector (Switch) for the languages in `texts`.

    Mixed examples are spliced from the paragraphs: alternating runs, or main-language text with single inserted
    words of the other language (the commonest real pattern). Words with no letters are labelled `"other"`. Trains
    `enc` in place, on a GPU when there is one.

    Args:
        enc: The encoder, from `Encoder.load`.
        texts: `{language label: [paragraphs]}`, at least two languages. Only paragraphs of 4 words or more are
            used, and each language needs at least one.
        steps: Training steps.
        batch: Examples per step.
        ctx: Characters per example.
        lr: Peak learning rate.
        mono: Share of examples that stay in one language.
        ins: Among mixed examples, the share with inserted words rather than alternating runs.
        device: A device name such as `"cuda"` or `"cpu"` (a `torch.device` works too). Default: `"cuda"` when
            available, else `"cpu"`.
        seed: Random seed for the examples.

    Returns:
        A `TaskModel` with classes = the labels in `texts` plus `"other"`. Save it with `.save(folder)`.

    Raises:
        ValueError: `texts` has fewer than two languages.
    """
    torch = _torch()
    langs = list(texts)
    if len(langs) < 2:
        raise ValueError("give paragraphs in at least two languages")
    classes = langs + ["other"]
    cid = {l: i for i, l in enumerate(classes)}
    pools = {l: [p.split() for p in (" ".join(nfc(t).split()) for t in ts) if len(p.split()) >= 4] for l, ts in texts.items()}
    rng = random.Random(seed)

    def is_other(w):
        return not any(c.isalpha() for c in w)

    def example():
        L = rng.choice(langs)
        P = None if rng.random() < mono else rng.choice([x for x in langs if x != L])
        words, labs, n = [], [], 0
        if P and rng.random() < ins:
            q = rng.uniform(0.05, 0.2)
            while n < ctx - 20:
                para = rng.choice(pools[L])
                for w in para:
                    words.append(w); labs.append(L); n += len(w) + 1
                    if rng.random() < q:
                        src = rng.choice(pools[P])
                        x = rng.choice(src)
                        words.append(x); labs.append(P); n += len(x) + 1
                    if n >= ctx - 20:
                        break
        else:
            cur = L
            while n < ctx - 20:
                para = rng.choice(pools[cur])
                k = max(1, min(int(rng.expovariate(1 / (6 if cur == L else 3))) + 1, len(para)))
                s0 = rng.randrange(0, len(para) - k + 1)
                for w in para[s0:s0 + k]:
                    words.append(w); labs.append(cur); n += len(w) + 1
                if P:
                    cur = P if cur == L else L
        ids, y = [EOT], [-100]
        for i, (w, l) in enumerate(zip(words, labs)):
            if len(ids) + len(w) + 1 > ctx:
                break
            if i:
                ids.append(enc.ids.get(" ", UNK)); y.append(-100)
            t = cid["other"] if is_other(w) else cid[l]
            for c in w:
                ids.append(enc.ids.get(c, UNK)); y.append(t)
        return ids, {"logits": y}

    def batches():
        while True:
            yield _pad([example() for _ in range(batch)], ctx)
    heads = torch.nn.ModuleDict({"logits": torch.nn.Linear(enc.model.config.hidden_size, len(classes))})
    _train_heads(enc, heads, batches(), steps, lr, device)
    return TaskModel("Switch", enc, heads, classes)


PCLASSES = ["none", "period", "comma", "question", "exclaim"]


def finetune_punct(enc: Encoder, texts: dict[str, list[str]], steps: int = 6000, batch: int = 64, ctx: int = 256,
                   lr: float = 3e-4, device: str | None = None, seed: int = 0) -> TaskModel:
    """Fine-tune punctuation and capitals (Punct) on your text.

    Examples are your paragraphs with punctuation removed and letters lowercased; the model learns to put them
    back. Each language keeps the marks it uses most (e.g. "؟" for Arabic). Capitals are learnt for Latin,
    Cyrillic, Greek and Armenian scripts. Trains `enc` in place, on a GPU when there is one.

    Args:
        enc: The encoder, from `Encoder.load`. Every label in `texts` must be known to it.
        texts: `{language label: [paragraphs with normal punctuation]}`.
        steps: Training steps.
        batch: Examples per step.
        ctx: Characters per example.
        lr: Peak learning rate.
        device: A device name such as `"cuda"` or `"cpu"` (a `torch.device` works too). Default: `"cuda"` when
            available, else `"cpu"`.
        seed: Random seed for the batches.

    Returns:
        A `TaskModel`. Save it with `.save(folder)`.

    Raises:
        ValueError: No usable text (pieces need 20+ characters and some punctuation), or a label is not in the
            encoder.
    """
    torch = _torch()
    rng = random.Random(seed)
    cased_scripts = {"Latn", "Cyrl", "Grek", "Armn"}
    rows, glyphs = {}, {}
    for lang, ts in texts.items():
        tag = enc.tag(lang)
        pm = {**P_ALL, ";": 3} if lang.endswith("_Grek") else P_ALL
        cased = lang.split("_")[1] in cased_scripts
        g: dict[int, dict[str, int]] = {}
        out = []
        for t in ts:
            t = " ".join(nfc(t).split())
            chars, pun, up = [], [], []
            for ch in t:
                if ch in "¿¡":
                    continue
                if ch in pm:
                    if chars and pun[-1] == 0:
                        pun[-1] = pm[ch]
                        g.setdefault(pm[ch], {})[ch] = g.get(pm[ch], {}).get(ch, 0) + 1
                    continue
                chars.append(ch.lower()); pun.append(0); up.append(int(ch != ch.lower()))
            for i in range(0, len(chars), ctx - 1):
                c, p, u = chars[i:i + ctx - 1], pun[i:i + ctx - 1], up[i:i + ctx - 1]
                if len(c) >= 20 and any(p):
                    out.append(([tag] + enc.encode("".join(c)), {"punct": [-100] + p, "case": [-100] + (u if cased else [-100] * len(u))}))
        rows[lang] = out
        glyphs[lang] = {PCLASSES[k]: max(v, key=v.get) for k, v in g.items()}
    rows = {l: r for l, r in rows.items() if r}
    if not rows:
        raise ValueError("no usable text: paragraphs need some punctuation")

    def batches():
        langs = list(rows)
        while True:
            yield _pad([rng.choice(rows[rng.choice(langs)]) for _ in range(batch)], ctx)
    h = enc.model.config.hidden_size
    heads = torch.nn.ModuleDict({"punct": torch.nn.Linear(h, 5), "case": torch.nn.Linear(h, 2)})
    _train_heads(enc, heads, batches(), steps, lr, device)
    cased = sorted(l for l in rows if l.split("_")[1] in cased_scripts)
    return TaskModel("Punct", enc, heads, PCLASSES, {"classes": PCLASSES, "glyphs": glyphs, "cased": cased})


def push_to_hub(folder: str | Path, repo_id: str, private: bool = True) -> str:
    """Upload a saved model folder as a Hub model repo.

    Creates the repo if needed. Needs a Hub token (`huggingface-cli login` or `HF_TOKEN`).

    Args:
        folder: The folder written by `TaskModel.save`.
        repo_id: `"you/your-model"`.
        private: Create the repo as private. An existing repo keeps its visibility.

    Returns:
        The repo's URL.
    """
    from huggingface_hub import HfApi
    api = HfApi()
    api.create_repo(repo_id, private=private, exist_ok=True)
    api.upload_folder(repo_id=repo_id, folder_path=str(folder))
    return f"https://huggingface.co/{repo_id}"


__all__ = ["Encoder", "continue_pretraining", "finetune_switch", "finetune_punct", "TaskModel", "export_onnx", "push_to_hub"]
