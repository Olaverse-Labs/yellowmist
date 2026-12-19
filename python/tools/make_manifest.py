"""Build yellowmist/manifest.json from the olaverse model repos: one entry per task and region, pinned to each repo's
current commit, with its languages, plus a "home" region per language (the region where that language has the most
encoder training text). Run after any republish, before cutting a release:

  python tools/make_manifest.py            # writes yellowmist/manifest.json
Only repos that have an ONNX export (onnx.json) are included.
"""
from __future__ import annotations

import json
import time
from pathlib import Path

from huggingface_hub import HfApi, hf_hub_download

ORG = "olaverse"
SRC = "olumideola/yellowmist-corpus"          # encoder training stats (private; read with the maintainer's token)
TASKS = {"punct": ("Punct", "stable"), "switch": ("Switch", "stable"), "segment": ("Segment", "stable"),
         "glide": ("Glide", "stable"), "mend": ("Mend", "stable")}
GROUP = {"WA": "latn-africa-west", "ESA": "latn-africa-central-east-south", "AMR": "latn-americas",
         "AP": "latn-asia-pacific", "EU": "latn-europe", "AR": "arabic-script", "INN": "brahmic-north",
         "INS": "brahmic-south", "CY": "cyrillic", "ET": "ethiopic", "OA": "other-alphabets", "SEA": "sea-unsegmented"}
TIE = ["EU", "WA", "ESA", "AMR", "AP", "AR", "INN", "INS", "CY", "ET", "OA", "SEA"]   # tie-break (English everywhere)


def main() -> None:
    api = HfApi()
    stats = {}
    for code, g in GROUP.items():
        try:
            stats[code] = json.load(open(hf_hub_download(SRC, f"base/{g}-char2/meta.json", repo_type="dataset")))["stats"]
        except Exception:
            stats[code] = {}
    out = {"version": 1, "generated": time.strftime("%Y-%m-%d"), "tasks": {}}
    for task, (fam, stability) in TASKS.items():
        models, home, scores = {}, {}, {}
        for m in sorted(api.list_models(author=ORG, search=f"YellowMIST-{fam}-"), key=lambda x: x.id):
            files = set(api.list_repo_files(m.id))
            if "onnx.json" not in files and not (fam == "Glide" and "model.int8.onnx" in files) \
                    and not (fam == "Mend" and "mend_onnx.json" in files):
                print("skip (no ONNX yet):", m.id)
                continue
            code = "ALL" if fam == "Mend" else m.id.rsplit("-", 1)[1]
            if fam in ("Glide", "Mend"):
                labels = json.load(open(hf_hub_download(m.id, "config.json")))["languages"]
            else:
                labels = [l for l in json.load(open(hf_hub_download(m.id, "vocab.json")))["labels"] if l != "other"]
            if fam == "Segment":
                labels = ["tha_Thai", "lao_Laoo", "khm_Khmr", "mya_Mymr"]
            models[code] = {"repo": m.id, "revision": api.model_info(m.id).sha, "languages": labels}
            if fam == "Punct" and "eval.json" in files:      # held-out score per language: picks the home below
                ev = json.load(open(hf_hub_download(m.id, "eval.json", revision=models[code]["revision"])))
                scores[code] = {l: x.get("punct_f1") for l, x in ev.get("per_lang", {}).items()}
        # home: the region with the best held-out score where every candidate has one (same test set per language),
        # otherwise the region with the most training text
        for code in sorted(models, key=lambda c: TIE.index(c) if c in TIE else -1):
            for l in models[code]["languages"]:
                size = stats.get(code, {}).get(l, {}).get("unique", 0)
                if l not in home or size > stats.get(home[l], {}).get(l, {}).get("unique", 0):
                    home[l] = code
        for l in home:
            cands = [c for c in models if l in models[c]["languages"]]
            sc = {c: scores.get(c, {}).get(l) for c in cands}
            if len(cands) > 1 and all(v is not None for v in sc.values()):
                home[l] = max(cands, key=lambda c: (sc[c], c == home[l]))
        out["tasks"][task] = {"stability": stability, "models": models, "home": dict(sorted(home.items()))}
        print(task, len(models), "regions,", len(home), "languages")
    p = Path(__file__).resolve().parents[1] / "yellowmist" / "manifest.json"
    if p.exists():                       # translation pairs come from tools/translate_manifest.py: keep them
        old = json.load(open(p, encoding="utf-8"))
        if "translate" in old:
            out["translate"] = old["translate"]
    p.write_text(json.dumps(out, ensure_ascii=False, indent=1))
    print("wrote", p)


if __name__ == "__main__":
    main()
