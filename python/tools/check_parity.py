"""End-to-end check of the yellowmist package against the reference PyTorch code, on held-out corpus text.
Runs on a box (needs ymkit and the model repos):  python tools/check_parity.py [--per-lang 6]

  punct / switch / segment: the package (ONNX) vs yellowmist_tasks.py (PyTorch) shipped in each model repo
  mend: the package vs ymkit.mend.MendSystem, on text with typos and marks removed (ymkit.corrupt)
  suggest: runs on sample contexts (its ONNX shipped earlier; the bench measured it)
Reports the share of outputs that are identical, for precision fp32 and int8. Prints CHECK_DONE {json}.
"""
from __future__ import annotations

import argparse
import importlib.util
import json
import sys
import unicodedata

from huggingface_hub import hf_hub_download, snapshot_download

import yellowmist as ym
from yellowmist import manifest as MF

SRC = "olumideola/yellowmist-corpus"
GROUP = {"WA": "latn-africa-west", "ESA": "latn-africa-central-east-south", "AMR": "latn-americas",
         "AP": "latn-asia-pacific", "EU": "latn-europe", "AR": "arabic-script", "INN": "brahmic-north",
         "INS": "brahmic-south", "CY": "cyrillic", "ET": "ethiopic", "OA": "other-alphabets", "SEA": "sea-unsegmented"}


def ref_module(repo: str, revision: str):
    d = snapshot_download(repo, revision=revision)
    spec = importlib.util.spec_from_file_location(f"ref_{repo.split('-')[-1]}_{abs(hash(repo))}", f"{d}/yellowmist_tasks.py")
    sys.path.insert(0, d)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    sys.path.remove(d)
    return mod, d


def texts(code: str, lab: str, n: int) -> list[str]:
    try:
        f = hf_hub_download(SRC, f"base/{GROUP[code]}-char2/eval/{lab}.jsonl", repo_type="dataset")
    except Exception:
        return []
    out = []
    for line in open(f, encoding="utf-8"):
        t = " ".join(unicodedata.normalize("NFC", json.loads(line)["text"]).split())
        if len(t) >= 30:
            out.append(t[:250])               # one model window, so the reference and the package see the same text
        if len(out) >= n:
            break
    return out


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--per-lang", type=int, default=6)
    ap.add_argument("--langs-per-region", type=int, default=4)
    ap.add_argument("--tasks", default="punct,switch,segment,mend,suggest")
    a = ap.parse_args()
    want_tasks = set(a.tasks.split(","))
    man = MF.manifest()["tasks"]
    res = {}
    for task in [t for t in ("punct", "switch", "segment") if t in want_tasks]:
        same = {"fp32": [0, 0], "int8": [0, 0]}
        for code, m in man.get(task, {}).get("models", {}).items():
            mod, d = ref_module(m["repo"], m["revision"])
            cls = {"punct": "Punct", "switch": "Switch", "segment": "Segment"}[task]
            refm = getattr(mod, cls)(d)
            langs = [l for l in m["languages"] if l != "other"][:a.langs_per_region]
            for lab in langs:
                for t in texts(code, lab, a.per_lang):
                    if task == "punct":
                        t = t.lower()
                        want = refm.restore(t, lab)
                    elif task == "switch":
                        named = [lab, "eng_Latn"] if "eng_Latn" in m["languages"] else [lab]
                        has_langs = "langs" in refm.detect.__code__.co_varnames     # 1.0 repos ship an older detect
                        want = [l for _, l in (refm.detect(t, langs=named) if has_langs else refm.detect(t))]
                    else:
                        want = refm.segment(t, lab)
                    for prec in ("fp32", "int8"):
                        if task == "punct":
                            got = ym.punct(t, lab, precision=prec)
                        elif task == "switch":
                            got = [w.lang for w in (ym.switch(t, langs=named, precision=prec) if has_langs
                                                    else ym.switch(t, region=code, precision=prec))]
                        else:
                            got = ym.segment(t, lab, precision=prec)
                        same[prec][0] += int(got == want)
                        same[prec][1] += 1
            print(task, code, {k: f"{v[0]}/{v[1]}" for k, v in same.items()}, flush=True)
        res[task] = {k: round(v[0] / max(v[1], 1), 4) for k, v in same.items()} | {"n": same["fp32"][1]}
    if man.get("mend", {}).get("models", {}).get("ALL") and "mend" in want_tasks:
        sys.path.insert(0, "/w/code")
        from ymkit import corrupt as C
        from ymkit import mend as MD
        m = man["mend"]["models"]["ALL"]
        d = snapshot_download(m["repo"], revision=m["revision"])
        same = {"fp32": [0, 0], "int8": [0, 0]}
        for lab, code in [("yor_Latn", "WA"), ("hau_Latn", "WA"), ("swh_Latn", "ESA"), ("vie_Latn", "AP"),
                          ("fra_Latn", "EU"), ("deu_Latn", "EU"), ("rus_Cyrl", "CY"), ("arb_Arab", "AR")]:
            if lab not in m["languages"]:
                continue
            sysm = MD.MendSystem(lab, path=d)
            cor = C.Corruptor(lab, sysm.lex, seed=C.stable_seed("check", lab))
            for t in texts(code, lab, a.per_lang):
                inp, _, _ = cor.corrupt(t[:200], keep_marks=0.5, realword=0.03, typo=0.05)
                want = sysm.fix(inp)
                for prec in ("fp32", "int8"):
                    got = ym.mend(inp, lab, precision=prec).suggestion
                    same[prec][0] += int(got == want)
                    same[prec][1] += 1
            print("mend", lab, {k: f"{v[0]}/{v[1]}" for k, v in same.items()}, flush=True)
        res["mend"] = {k: round(v[0] / max(v[1], 1), 4) for k, v in same.items()} | {"n": same["fp32"][1]}
    if "glide" in man and "suggest" in want_tasks:
        ok = n = 0
        for lab, ctx in [("eng_Latn", "I will see you tomor"), ("swh_Latn", "Nitakupigia simu bada"),
                         ("hau_Latn", "Ina kwana, yaya ai"), ("spa_Latn", "Muchas gra")]:
            try:
                r = ym.suggest(ctx, lab)
                print("suggest", lab, repr(ctx), "->", r, flush=True)
                ok += 1
            except ym.YellowMistError as e:
                print("suggest", lab, "skipped:", e, flush=True)
            n += 1
        res["suggest"] = {"ran": ok, "of": n}
    print("CHECK_DONE", json.dumps(res), flush=True)


if __name__ == "__main__":
    main()
