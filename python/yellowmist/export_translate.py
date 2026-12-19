"""Convert a Marian translation model (Helsinki-NLP OPUS-MT, or your own) into the folder yellowmist.translate loads
in Python, JavaScript and Rust:

    pip install "yellowmist[export]"
    yellowmist export-translate Helsinki-NLP/opus-mt-en-ha --out ./en-ha
    yellowmist export-translate ./my-marian-model --out ./mine --from eng_Latn --to yor_Latn --push me/my-mt

    ym.translate("Good morning", "eng_Latn", "hau_Latn", model="./en-ha")

The folder (format "marian-onnx-3") holds:
  encoder.onnx / encoder.int8.onnx   source ids -> every decoder layer's cross-attention keys/values (once per sentence)
  decoder.onnx / decoder.int8.onnx   one greedy step with a cache: token, position, past keys/values -> scores, presents
  spm.json                           SentencePiece pieces + scores by the model's vocabulary ids (target pieces too
                                     when the model has a separate target vocabulary)
  translate.json                     sizes, special ids, limits, language labels, files, source and licence
  report.json, README.md             the checks below, and where the model came from

Nothing is saved unless the converted model gives the original's scores: the cached decoder step in PyTorch and the
exported ONNX files are both compared with the Hugging Face model, step by step (max |logit diff| < 1e-3), and the
tokenizer and greedy output are compared on sample sentences. int8 keeps fp32 maths (weights stored as int8 with a
scale per row), so every ONNX Runtime build computes the same numbers.
"""
from __future__ import annotations

import json
import re
import shutil
import time
from pathlib import Path

FORMAT = "marian-onnx-3"
SAMPLES = [
    "Hello there, how are you today?",
    "The meeting was moved to Thursday because the director is travelling.",
    "Please send me the report before 5 pm.",
    "Water boils at 100 degrees Celsius.",
    "She said: \"We will finish the work tomorrow, if the weather allows it.\"",
]

# ISO 639 macrolanguages -> the individual language FLORES-200 uses (the labels yellowmist uses everywhere)
_FLORES = {"ara": "arb", "fas": "pes", "per": "pes", "msa": "zsm", "may": "zsm", "lav": "lvs", "aze": "azj",
           "uzb": "uzn", "nor": "nob", "ori": "ory", "mon": "khk", "sqi": "als", "alb": "als", "pus": "pbt",
           "est": "est", "swa": "swh", "zho": "zho", "chi": "zho", "grn": "gug", "kur": "kmr", "orm": "gaz",
           "que": "quy", "yid": "ydd", "aym": "ayr", "mlg": "plt", "tgl": "tgl", "kok": "gom",
           "nep": "npi", "fil": "tgl", "hbs": "hrv", "srp": "srp", "kln": "kln", "din": "dik", "kau": "knc"}
_SCRIPT_OVERRIDE = {"zho": "Hans", "kor": "Hang", "srp": "Cyrl", "pan": "Guru", "snd": "Arab", "ckb": "Arab", "kas": "Arab",
                    "uzn": "Latn", "azj": "Latn", "tat": "Cyrl", "bos": "Latn", "mon": "Cyrl", "khk": "Cyrl"}
GROUPS = {"mul", "gem", "gmw", "gmq", "roa", "itc", "sla", "zle", "zls", "zlw", "bat", "cel", "urj", "fiu", "sem",
          "afa", "cus", "bnt", "nic", "alv", "phi", "poz", "pqe", "map", "aav", "sit", "tai", "trk", "inc", "iir",
          "ine", "ira", "dra", "euq", "art", "cpp", "cpf", "crp", "hmn", "ccs", "kar", "mkh", "sal", "tbq", "wen",
          "grk", "ath", "jpx", "ira", "ROMANCE", "NORTH_EU", "SCANDINAVIA", "CELTIC", "en_el_es_fi", "es_ar_cl_co_cr"}


def flores_label(code: str) -> str:
    """'en' / 'eng' / 'fra' -> 'eng_Latn' / 'fra_Latn' (likely script from CLDR via langcodes). Raises on a group code
    (e.g. 'mul', 'gem'): those models need --from/--to and target tags."""
    if code in GROUPS or "_" in code or "+" in code:
        raise ValueError(f"{code!r} is a language group, not one language: pass --from/--to")
    import langcodes
    lang = langcodes.Language.get(code)
    a3 = lang.to_alpha3()
    a3 = _FLORES.get(a3, a3)
    script = _SCRIPT_OVERRIDE.get(a3) or langcodes.Language.get(a3).maximize().script or lang.maximize().script
    if not script:
        raise ValueError(f"no script known for {code!r}: pass --from/--to")
    return f"{a3}_{script}"


def pair_codes(repo: str) -> tuple[str, str] | None:
    """Language codes from a Helsinki-NLP name: opus-mt-en-ha, opus-mt_tiny_eng-fra, opus-mt-tc-big-en-fr,
    opus-mt-caenes-eo_tiny -> (src, tgt), or None when the name has another shape."""
    n = repo.rstrip("/").split("/")[-1]
    n = re.sub(r"^opus-mt[-_](tiny_|tc-big-|tc-base-|tc-)?", "", n)
    n = re.sub(r"_tiny$", "", n)
    parts = n.split("-")
    return (parts[0], parts[1]) if len(parts) == 2 else None


def weight_only_int8(src: str, dst: str) -> None:
    """int8 weights, fp32 maths: each large float weight is stored as int8 with one scale per output channel and
    expanded by a DequantizeLinear in front of its users (the SDK expands them once, at load: session.disable_quant_qdq).
    A weight used only as a MatMul's right-hand side [in, out] gets a scale per column (per output); any other 2-D
    weight (embeddings, the tied output layer reached through Gather/Transpose) a scale per row (per token)."""
    import numpy as np
    import onnx
    from onnx import helper, numpy_helper
    m = onnx.load(src)
    g = m.graph
    uses = {}
    for node in g.node:
        for k, x in enumerate(node.input):
            uses.setdefault(x, []).append((node.op_type, k))
    keep, nodes = [], []
    for init in g.initializer:
        w = numpy_helper.to_array(init)
        if w.dtype != np.float32 or w.ndim != 2 or w.size < 4096:
            keep.append(init)
            continue
        us = uses.get(init.name, [])
        axis = 1 if us and all(op == "MatMul" and k == 1 for op, k in us) else 0
        scale = np.abs(w).max(axis=1 - axis) / 127.0
        scale[scale == 0] = 1.0
        q = np.clip(np.round(w / np.expand_dims(scale, 1 - axis)), -127, 127).astype(np.int8)
        n = init.name
        keep += [numpy_helper.from_array(q, n + "_q"), numpy_helper.from_array(scale.astype(np.float32), n + "_s"),
                 numpy_helper.from_array(np.zeros_like(scale, dtype=np.int8), n + "_z")]
        nodes.append(helper.make_node("DequantizeLinear", [n + "_q", n + "_s", n + "_z"], [n], axis=axis, name=n + "_dq"))
    del g.initializer[:]
    g.initializer.extend(keep)
    old = list(g.node)
    del g.node[:]
    g.node.extend(nodes + old)
    onnx.checker.check_model(m)
    onnx.save(m, dst)


def _modules():
    import torch

    class Enc(torch.nn.Module):
        """Encoder + every decoder layer's cross-attention keys/values (computed once per sentence)."""
        def __init__(s, m):
            super().__init__()
            s.e, s.layers = m.model.encoder, m.model.decoder.layers

        def forward(s, input_ids, attention_mask):
            h = s.e(input_ids=input_ids, attention_mask=attention_mask).last_hidden_state
            out = []
            for l in s.layers:
                a = l.encoder_attn
                sh = lambda t: t.view(t.shape[0], -1, a.num_heads, a.head_dim).transpose(1, 2)
                out += [sh(a.k_proj(h)), sh(a.v_proj(h))]
            return tuple(out)

    class Step(torch.nn.Module):
        """One decoder step with a cache: the Marian decoder (post-norm layers) written out so the export is exact;
        scores the whole target vocabulary (output layer + final_logits_bias)."""
        def __init__(s, m):
            super().__init__()
            s.d, s.w, s.b = m.model.decoder, m.lm_head.weight, m.final_logits_bias

        def forward(s, input_ids, position, encoder_attention_mask, *kv):
            d = s.d
            L = len(d.layers)
            past, cross = kv[:2 * L], kv[2 * L:]
            scale = 1.0 if hasattr(d.embed_tokens, "embed_scale") else d.embed_scale
            x = d.embed_tokens(input_ids) * scale + d.embed_positions.weight[position].unsqueeze(0)
            bias = (1.0 - encoder_attention_mask[:, None, None, :].to(x.dtype)) * torch.finfo(x.dtype).min
            present = []
            for i, l in enumerate(d.layers):
                a = l.self_attn
                sh = lambda t: t.view(t.shape[0], -1, a.num_heads, a.head_dim).transpose(1, 2)
                merge = lambda t: t.transpose(1, 2).reshape(t.shape[0], -1, a.num_heads * a.head_dim)
                q = sh(a.q_proj(x) * a.scaling)
                k = torch.cat([past[2 * i], sh(a.k_proj(x))], dim=2)
                v = torch.cat([past[2 * i + 1], sh(a.v_proj(x))], dim=2)
                present += [k, v]
                o = torch.softmax(q @ k.transpose(-1, -2), dim=-1) @ v
                x = l.self_attn_layer_norm(x + a.out_proj(merge(o)))
                c = l.encoder_attn
                q = sh(c.q_proj(x) * c.scaling)
                o = torch.softmax(q @ cross[2 * i].transpose(-1, -2) + bias, dim=-1) @ cross[2 * i + 1]
                x = l.encoder_attn_layer_norm(x + c.out_proj(merge(o)))
                x = l.final_layer_norm(x + l.fc2(l.activation_fn(l.fc1(x))))
            return (x[:, -1] @ s.w.T + s.b[0], *present)

    return Enc, Step


def _spm_tables(tok) -> dict:
    """spm.json: the source SentencePiece pieces with their scores, by the model's source vocabulary ids (pieces the
    tokenizer can never produce have no score), the SentencePiece pieces the vocabulary lacks ("oov": they become <unk>),
    plus target pieces when the target vocabulary is separate."""
    sp = tok.spm_source
    vocab = tok.encoder
    inv = {i: p for p, i in vocab.items()}
    score = {sp.id_to_piece(i): sp.get_score(i) for i in range(sp.get_piece_size())
             if not (sp.is_control(i) or sp.is_unknown(i) or sp.is_unused(i))}
    out = {"pieces": [[inv.get(i, ""), score.get(inv.get(i, ""))] for i in range(max(inv) + 1)],
           "unk": vocab[tok.unk_token]}
    # pieces the SentencePiece model produces that the vocabulary lacks: Marian maps them to <unk> (and the model was
    # trained so); kept so the SDK splits text the same way
    oov = {p: s for p, s in score.items() if p not in vocab}
    if oov:
        out["oov"] = oov
    tv = getattr(tok, "target_encoder", None)
    if getattr(tok, "separate_vocabs", False) and tv:
        tinv = {i: p for p, i in tv.items()}
        out["target_pieces"] = [tinv.get(i, "") for i in range(max(tinv) + 1)]
    return out


def _greedy_onnx(es, ds, ids, L, H, D, start, eos, pad, max_out):
    import numpy as np
    x = np.array([ids], np.int64)
    m = np.ones_like(x)
    cn = [f"cross_{t}{i}" for i in range(L) for t in "kv"]
    cr = dict(zip(cn, es.run(cn, {"input_ids": x, "attention_mask": m})))
    pa = {f"past_{t}{i}": np.zeros((1, H, 0, D), np.float32) for i in range(L) for t in "kv"}
    on = ["logits"] + [f"present_{t}{i}" for i in range(L) for t in "kv"]
    tok, out = start, []
    for step in range(min(max_out - 1, 3 * len(ids) + 10)):
        r = dict(zip(on, ds.run(on, {"input_ids": np.array([[tok]], np.int64), "position": np.array([step], np.int64),
                                      "encoder_attention_mask": m, **pa, **cr})))
        pa = {f"past_{t}{i}": r[f"present_{t}{i}"] for i in range(L) for t in "kv"}
        row = r["logits"][0]
        row[pad] = -np.inf
        tok = int(np.argmax(row))
        if tok == eos:
            break
        out.append(tok)
    return out


def _session(path):
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    so.add_session_config_entry("session.disable_quant_qdq", "1")
    return ort.InferenceSession(str(path), so, providers=["CPUExecutionProvider"])


def export(model: str, out: str | Path, *, src: str | None = None, tgt: str | None = None,
           targets: dict[str, str] | None = None, sentences: list[str] | None = None, revision: str | None = None,
           license: str | None = None, keep_fp32: bool = True, quiet: bool = False) -> dict:
    """Convert a Marian model into a folder `translate(..., model=out)` loads. Returns the report.

    Needs `pip install "yellowmist[export]"`. The folder is built next to `out` and only moved into place when
    every check passes; an existing `out` folder is then replaced.

    Args:
        model: A Hub repo id (e.g. `"Helsinki-NLP/opus-mt-en-ha"`) or a local folder with a Marian model.
        out: The folder to write.
        src: Source language label like `"eng_Latn"`. Worked out from Helsinki-NLP names when not given.
        tgt: Target language label. Worked out from Helsinki-NLP names when not given (and `targets` is not).
        targets: For a model with several target languages: label -> the tag it expects at the start of the
            source text, e.g. `{"fra_Latn": ">>fra<<", "spa_Latn": ">>spa<<"}`.
        sentences: Source sentences for the tokenizer and greedy checks. Default: a few built-in English ones.
        revision: Hub revision of `model`.
        license: The licence to record in translate.json. Default: read from the model card.
        keep_fp32: Also keep the fp32 files. int8 is what the SDK loads by default; it is about a quarter of the
            size.
        quiet: Print nothing.

    Returns:
        The report (also saved as report.json): the checks against the original model, file sizes and time taken.

    Raises:
        ImportError: The `export` extra is not installed.
        ValueError: `src`/`tgt` are not given and cannot be read from the model name, or the model's config is not
            a Marian config this exporter handles.
        RuntimeError: The converted model's scores differ from the original's (max |logit diff| >= 1e-3).
    """
    import numpy as np
    import torch
    from transformers import MarianMTModel, MarianTokenizer

    say = (lambda *a: None) if quiet else (lambda *a: print(*a, flush=True))
    out = Path(out)
    tmp = out.with_name(out.name + ".partial")
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    t0 = time.time()
    kw = {"revision": revision} if revision else {}
    tok = MarianTokenizer.from_pretrained(model, **kw)
    load = lambda: MarianMTModel.from_pretrained(model, **kw).eval()
    m = load()
    cfg = m.config
    codes = pair_codes(model)
    if src is None or tgt is None:
        if codes is None:
            raise ValueError("can't tell the languages from the model name: pass src= and tgt= (e.g. 'eng_Latn')")
        src = src or flores_label(codes[0])
        if tgt is None and not targets:
            tgt = flores_label(codes[1])
    L, H = cfg.decoder_layers, cfg.decoder_attention_heads
    D = cfg.d_model // H
    if cfg.encoder_attention_heads != H or cfg.encoder_layers < 1:
        raise ValueError("unexpected Marian config")
    tag = next(iter(targets.values())) if targets else ""
    probe = (tag + " " if tag else "") + "Hello there, how are you today?"
    ids = torch.tensor([tok(probe).input_ids])
    mask = torch.ones_like(ids)
    cn = [f"cross_{t}{i}" for i in range(L) for t in "kv"]
    pn = [f"past_{t}{i}" for i in range(L) for t in "kv"]
    on = [f"present_{t}{i}" for i in range(L) for t in "kv"]
    Enc, Step = _modules()
    rep = {"source": model, "revision": revision, "from": src, "to": tgt, "targets": targets}
    with torch.no_grad():
        # 1. the cached step in PyTorch gives the Hugging Face model's scores (checked before export, and each file is
        #    exported from a freshly loaded copy: an export once changed the in-memory model)
        seq = [cfg.decoder_start_token_id] + m.generate(ids, num_beams=1, max_new_tokens=16)[0].tolist()[1:]
        full = m(input_ids=ids, attention_mask=mask, decoder_input_ids=torch.tensor([seq])).logits[0]
        cross = Enc(m)(ids, mask)
        st, pst, worst = Step(m), tuple(torch.zeros(1, H, 0, D) for _ in pn), 0.0
        for t, tk in enumerate(seq):
            lg, *pst = st(torch.tensor([[tk]]), torch.tensor([t]), mask, *pst, *cross)
            worst = max(worst, (lg[0] - full[t]).abs().max().item())
        rep["torch_step_max_diff"] = worst
        if worst >= 1e-3:
            raise RuntimeError(f"cached decoder step differs from the model (max |logit diff| {worst:.2e}): "
                               "not a standard Marian model?")
        torch.onnx.export(Enc(load()), (ids, mask), tmp / "encoder.onnx", input_names=["input_ids", "attention_mask"],
                          output_names=cn, opset_version=17,
                          dynamic_axes={"input_ids": {0: "b", 1: "n"}, "attention_mask": {0: "b", 1: "n"},
                                        **{c: {0: "b", 2: "n"} for c in cn}})
        past = tuple(torch.zeros(1, H, 3, D) for _ in pn)
        torch.onnx.export(Step(load()), (torch.tensor([[5]]), torch.tensor([3]), mask, *past, *cross),
                          tmp / "decoder.onnx", input_names=["input_ids", "position", "encoder_attention_mask"] + pn + cn,
                          output_names=["logits"] + on, opset_version=17,
                          dynamic_axes={"input_ids": {0: "b"}, "logits": {0: "b"},
                                        "encoder_attention_mask": {0: "b", 1: "n"},
                                        **{p: {0: "b", 2: "t"} for p in pn}, **{c: {0: "b", 2: "n"} for c in cn},
                                        **{o: {0: "b", 2: "t1"} for o in on}})
    # 2. the ONNX files, run step by step, give the same scores
    es, ds = _session(tmp / "encoder.onnx"), _session(tmp / "decoder.onnx")
    x, mk = ids.numpy(), mask.numpy()
    cr = dict(zip(cn, es.run(cn, {"input_ids": x, "attention_mask": mk})))
    pa = {p: np.zeros((1, H, 0, D), np.float32) for p in pn}
    worst = 0.0
    for t, tk in enumerate(seq):
        r = dict(zip(["logits"] + on, ds.run(["logits"] + on, {"input_ids": np.array([[tk]], np.int64),
                                                                 "position": np.array([t], np.int64),
                                                                 "encoder_attention_mask": mk, **pa, **cr})))
        pa = {p: r[o] for p, o in zip(pn, on)}
        worst = max(worst, float(np.abs(r["logits"][0] - full[t].numpy()).max()))
    rep["onnx_step_max_diff"] = worst
    if worst >= 1e-3:
        raise RuntimeError(f"exported decoder differs from the model (max |logit diff| {worst:.2e})")
    weight_only_int8(str(tmp / "encoder.onnx"), str(tmp / "encoder.int8.onnx"))
    weight_only_int8(str(tmp / "decoder.onnx"), str(tmp / "decoder.int8.onnx"))
    spm = _spm_tables(tok)
    json.dump(spm, open(tmp / "spm.json", "w", encoding="utf-8"), ensure_ascii=False)
    # 3. tokenizer (ours, as the SDK runs it) and greedy output on sample sentences
    from .tasks.translate import Spm, normalize
    ours = Spm(spm)
    xs = sentences or SAMPLES
    tag_id = tok.encoder.get(tag) if tag else None
    eos, pad, start = tok.eos_token_id, tok.pad_token_id, cfg.decoder_start_token_id
    max_out = cfg.max_position_embeddings
    tok_same = 0
    g32 = g8 = 0
    es8, ds8 = _session(tmp / "encoder.int8.onnx"), _session(tmp / "decoder.int8.onnx")
    for s in xs:
        a = ([tag_id] if tag_id is not None else []) + ours.encode(normalize(s))[: cfg.max_position_embeddings - 2] + [eos]
        b = tok((tag + " " if tag else "") + s, truncation=True, max_length=cfg.max_position_embeddings).input_ids
        tok_same += a == b
        with torch.no_grad():
            g = m.generate(torch.tensor([b]), num_beams=1, do_sample=False,
                           max_new_tokens=min(max_out - 1, 3 * len(b) + 10))[0].tolist()
        g = [t for t in g[1:] if t not in (eos, pad)]
        g32 += _greedy_onnx(es, ds, b, L, H, D, start, eos, pad, max_out) == g
        g8 += _greedy_onnx(es8, ds8, b, L, H, D, start, eos, pad, max_out) == g
    rep.update({"tokenizer_same": f"{tok_same}/{len(xs)}", "fp32_same_as_hf_greedy": f"{g32}/{len(xs)}",
                "int8_same_as_hf_greedy": f"{g8}/{len(xs)}"})
    lic = license or _card_license(model, revision)
    meta = {"format": FORMAT, "layers": L, "heads": H, "head_dim": D, "source": model, "source_revision": revision,
            "license": lic, "from": src, "to": tgt,
            "files": {"int8": {"encoder": "encoder.int8.onnx", "decoder": "decoder.int8.onnx"}},
            "recommended": "int8", "eos": eos, "pad": pad, "start": start,
            "max_input": cfg.max_position_embeddings, "max_output": cfg.max_position_embeddings}
    if targets:
        meta["targets"] = targets
    if keep_fp32:
        meta["files"]["fp32"] = {"encoder": "encoder.onnx", "decoder": "decoder.onnx"}
    else:
        (tmp / "encoder.onnx").unlink()
        (tmp / "decoder.onnx").unlink()
    json.dump(meta, open(tmp / "translate.json", "w"), indent=1)
    rep["sizes_mb"] = {f.name: round(f.stat().st_size / 1e6, 1) for f in sorted(tmp.iterdir())}
    rep["seconds"] = round(time.time() - t0, 1)
    json.dump(rep, open(tmp / "report.json", "w"), indent=1, ensure_ascii=False)
    (tmp / "README.md").write_text(_readme(meta, rep), encoding="utf-8")
    shutil.rmtree(out, ignore_errors=True)
    tmp.rename(out)
    say(f"exported {model} -> {out}: tokenizer {rep['tokenizer_same']}, fp32 {rep['fp32_same_as_hf_greedy']}, "
        f"int8 {rep['int8_same_as_hf_greedy']} same as the original (greedy); step diff {worst:.1e}")
    return rep


def _card_license(model: str, revision: str | None) -> str | None:
    if Path(model).exists():
        return None
    try:
        from huggingface_hub import model_info
        cd = model_info(model, revision=revision).card_data
        return (cd or {}).get("license") if cd else None
    except Exception:
        return None


def _readme(meta: dict, rep: dict) -> str:
    src = meta["source"]
    link = f"[{src}](https://huggingface.co/{src})" if not Path(src).exists() else src
    langs = f"{meta['from']} → {meta['to']}" if meta.get("to") else f"{meta['from']} → {', '.join(meta.get('targets', {}))}"
    return f"""# {src.split('/')[-1]} for yellowmist ({langs})

ONNX conversion of {link} for `yellowmist.translate` (Python, JavaScript, Rust).
Licence: **{meta.get('license') or 'see the original model'}**, as the original model. Credit: the original authors.

```python
import yellowmist as ym
ym.translate("...", "{meta['from']}", "{meta.get('to') or next(iter(meta.get('targets') or {}), '')}")
```

Checks against the original model (greedy decoding): tokenizer {rep['tokenizer_same']}, fp32 {rep['fp32_same_as_hf_greedy']},
int8 {rep['int8_same_as_hf_greedy']} identical; decoder step max |logit diff| {rep['onnx_step_max_diff']:.1e}.
"""


def push(folder: str | Path, repo: str, path_in_repo: str = "", private: bool = True) -> str:
    """Upload an exported folder to the Hub.

    Creates the repo if needed. Needs a Hub token (`huggingface-cli login` or `HF_TOKEN`).

    Args:
        folder: The folder written by `export`.
        repo: The Hub repo id, e.g. `"you/your-mt"`.
        path_in_repo: A folder inside the repo. Default: the repo root.
        private: Create the repo as private. An existing repo keeps its visibility.

    Returns:
        The commit id.
    """
    from huggingface_hub import HfApi
    api = HfApi()
    api.create_repo(repo, private=private, exist_ok=True)
    c = api.upload_folder(folder_path=str(folder), path_in_repo=path_in_repo or None, repo_id=repo,
                          commit_message=f"yellowmist translate export {Path(folder).name}")
    return c.oid
