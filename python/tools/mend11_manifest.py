"""Add Mend 1.1 to yellowmist/manifest.json: one model per group folder of olaverse/YellowMIST-Mend-1.1 (regions AFRICA,
SCRIPTS, LATIN), pinned to the repo's current commit, and the per-language pick (pick.json from
yellowmist/scripts/publish_mend11.py): a language whose pick is Mend 1.1 gets that group as its home; every other
language keeps Mend 1.0 ("ALL"). prefer(lang, region, "mend") still reaches the other model.

  python tools/mend11_manifest.py PICK_JSON [--manifest path] (default yellowmist/manifest.json, rust/manifest.json too)
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from huggingface_hub import HfApi, hf_hub_download

REPO = "olaverse/YellowMIST-Mend-1.1"
GROUPS = ("AFRICA", "SCRIPTS", "LATIN")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("pick")
    ap.add_argument("--manifest", default="")
    a = ap.parse_args()
    root = Path(__file__).resolve().parents[2]
    paths = [Path(a.manifest)] if a.manifest else [root / "python/yellowmist/manifest.json", root / "rust/manifest.json"]
    api = HfApi()
    sha = api.model_info(REPO).sha
    files = set(api.list_repo_files(REPO, revision=sha))
    pick = json.load(open(a.pick))
    for p in paths:
        man = json.load(open(p, encoding="utf-8"))
        t = man["tasks"]["mend"]
        for g in GROUPS:
            t["models"].pop(g, None)
            if f"{g}/mend_onnx.json" not in files:
                continue
            cfg = json.load(open(hf_hub_download(REPO, "config.json", subfolder=g, revision=sha)))
            t["models"][g] = {"repo": REPO, "revision": sha, "subfolder": g, "languages": cfg["languages"]}
        home = {l: r for l, r in t["home"].items()}
        for l, x in pick.items():
            if x["version"] == "1.1" and x["region"] in t["models"]:
                home[l] = x["region"]
            elif l in t["models"].get("ALL", {}).get("languages", []):
                home[l] = "ALL"
        t["home"] = dict(sorted(home.items()))
        p.write_text(json.dumps(man, ensure_ascii=False, indent=1), encoding="utf-8")
        n11 = sum(1 for r in t["home"].values() if r != "ALL")
        print(f"{p}: mend regions {list(t['models'])}, {n11} languages on Mend 1.1, {len(t['home']) - n11} on Mend 1.0")


if __name__ == "__main__":
    main()
