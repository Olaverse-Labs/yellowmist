"""yellowmist command line.

  yellowmist punct "e kaaro bawo ni" --lang yor_Latn
  yellowmist switch "Niko busy sana leo" --langs swh_Latn,eng_Latn
  yellowmist segment "ภาษาไทยไม่มีช่องว่างระหว่างคำ" --lang tha_Thai
  yellowmist suggest "Nitakupigia simu bada" --lang swh_Latn
  yellowmist languages punct
  yellowmist download punct --lang yor_Latn          (fetch ahead of time, e.g. before going offline)
Text can also come from stdin:  echo "..." | yellowmist punct --lang hau_Latn
"""
from __future__ import annotations

import argparse
import json
import sys


def _text(a) -> str:
    return a.text if a.text is not None else sys.stdin.read()


def main(argv=None) -> int:
    import yellowmist as ym
    ap = argparse.ArgumentParser(prog="yellowmist", description="Tiny on-device text models for every language.")
    ap.add_argument("--version", action="version", version=f"yellowmist {ym.__version__}")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("punct", help="put back punctuation and capitals")
    p.add_argument("text", nargs="?")
    p.add_argument("--lang", required=True)
    s = sub.add_parser("switch", help="language of every word")
    s.add_argument("text", nargs="?")
    s.add_argument("--langs", default="", help="comma list, e.g. hin_Latn,eng_Latn")
    s.add_argument("--region", default=None)
    s.add_argument("--json", action="store_true")
    g = sub.add_parser("segment", help="split Thai, Lao, Khmer or Burmese into words")
    g.add_argument("text", nargs="?")
    g.add_argument("--lang", required=True)
    g.add_argument("--sep", default=" | ")
    n = sub.add_parser("suggest", help="next-word / phrase suggestion for the text typed so far (beta)")
    n.add_argument("text", nargs="?")
    n.add_argument("--lang", required=True)
    lg = sub.add_parser("languages", help="list the languages a task supports")
    lg.add_argument("task", choices=list(ym.tasks()))
    d = sub.add_parser("download", help="download a model now")
    d.add_argument("task", choices=list(ym.tasks()))
    d.add_argument("--lang")
    d.add_argument("--region")
    for x in (p, s, g, n, d):
        x.add_argument("--precision", default="auto", choices=["auto", "int8", "fp32"])
    a = ap.parse_args(argv)
    try:
        if a.cmd == "punct":
            print(ym.punct(_text(a), a.lang, precision=a.precision))
        elif a.cmd == "switch":
            langs = [x for x in a.langs.split(",") if x] or None
            words = ym.switch(_text(a), langs=langs, region=a.region, precision=a.precision)
            if a.json:
                print(json.dumps([{"text": w.text, "lang": w.lang, "score": round(w.score, 4)} for w in words],
                                 ensure_ascii=False))
            else:
                print(" ".join(f"{w.text}/{w.lang.split('_')[0]}" for w in words))
        elif a.cmd == "segment":
            print(a.sep.join(ym.segment(_text(a), a.lang, precision=a.precision)))
        elif a.cmd == "suggest":
            r = ym.suggest(_text(a).rstrip("\n"), a.lang, precision=a.precision)
            print(json.dumps({"text": r.text, "source": r.source, "score": round(r.score, 4)}, ensure_ascii=False))
        elif a.cmd == "languages":
            print("\n".join(ym.languages(a.task)))
        elif a.cmd == "download":
            ym.preload(a.task, lang=a.lang, region=a.region, precision=a.precision)
            print("ok")
    except ym.YellowMistError as e:
        print(f"yellowmist: {e}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
