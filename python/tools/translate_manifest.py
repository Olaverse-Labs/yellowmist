"""Put the translation pairs into yellowmist/manifest.json (and rust/manifest.json): the entries the OPUS-MT batch
(yellowmist/scripts/translate_batch.py) published with the models, pinned to the models' commit.

  python tools/translate_manifest.py                  # from olaverse/YellowMIST-Translate-OPUS-MT (manifest_translate.json)
  python tools/translate_manifest.py entries.json     # from a local file

Opt-in pairs (JW300 in the training data, or FLORES chrF below the pass mark) stay listed with opt_in: true.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

REPO = "olaverse/YellowMIST-Translate-OPUS-MT"
ROOT = Path(__file__).resolve().parents[2]
KEEP = ("repo", "revision", "sizes", "opt_in", "opt_in_reason")      # what the SDKs read (chrF/source stay in the repo)


def main() -> None:
    if len(sys.argv) > 1:
        src = sys.argv[1]
    else:
        from huggingface_hub import hf_hub_download
        src = hf_hub_download(REPO, "manifest_translate.json")
    entries = json.load(open(src, encoding="utf-8"))
    tr = {k: {f: e[f] for f in KEEP if f in e} for k, e in sorted(entries.items())}
    for k, e in tr.items():
        assert len(e["revision"]) == 40 and e["sizes"], f"{k}: not pinned or no model"
    for p in (ROOT / "python" / "yellowmist" / "manifest.json", ROOT / "rust" / "manifest.json"):
        m = json.load(open(p, encoding="utf-8"))
        m["translate"] = tr
        p.write_text(json.dumps(m, ensure_ascii=False, indent=1), encoding="utf-8")
        print("wrote", p)
    print(f"{len(tr)} pairs, {sum(not e.get('opt_in') for e in tr.values())} default, "
          f"{sum(bool(e.get('opt_in')) for e in tr.values())} opt-in; then: node js/scripts/copy-manifest.mjs")


if __name__ == "__main__":
    main()
