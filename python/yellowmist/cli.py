"""yellowmist command line.

  yellowmist punct "e kaaro bawo ni" --lang yor_Latn
  yellowmist switch "Niko busy sana leo" --langs swh_Latn,eng_Latn
  yellowmist segment "ภาษาไทยไม่มีช่องว่างระหว่างคำ" --lang tha_Thai
  yellowmist suggest "Nitakupigia simu bada" --lang swh_Latn
  yellowmist translate "how are you" --from eng_Latn --to fra_Latn
  yellowmist translate-pairs
  yellowmist export-translate Helsinki-NLP/opus-mt-en-ha --out ./en-ha      (needs: pip install "yellowmist[export]")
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


def main(argv: list[str] | None = None) -> int:
    """Run the `yellowmist` command.

    Args:
        argv: The arguments, without the program name. Default: `sys.argv[1:]`.

    Returns:
        The exit code: 0 on success; 2 on a `YellowMistError` (the message goes to stderr) or when
        `export-translate` lacks its extra packages. Other errors are raised.
    """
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
    n = sub.add_parser("suggest", help="next-word / phrase suggestion for the text typed so far")
    n.add_argument("text", nargs="?")
    n.add_argument("--lang", required=True)
    t = sub.add_parser("translate", help="translate text")
    t.add_argument("text", nargs="?")
    t.add_argument("--from", dest="src", required=True)
    t.add_argument("--to", dest="tgt", required=True)
    t.add_argument("--size", default="auto", choices=["auto", "standard", "mini"])
    t.add_argument("--model", default=None, help="your own model: a Hub repo id or a folder from export-translate")
    t.add_argument("--no-pivot", action="store_true", help="don't translate through English when there is no model")
    t.add_argument("--allow-opt-in", action="store_true", help="also use opt-in models (low quality or unclear training-data licence)")
    tp = sub.add_parser("translate-pairs", help="list the built-in translation pairs")
    tp.add_argument("--include-opt-in", action="store_true")
    ex = sub.add_parser("export-translate", help="convert a Marian model (e.g. Helsinki-NLP OPUS-MT) for translate")
    ex.add_argument("model", help="Hub repo id or local folder")
    ex.add_argument("--out", required=True)
    ex.add_argument("--from", dest="src", default=None, help="source label, e.g. eng_Latn (from the name if omitted)")
    ex.add_argument("--to", dest="tgt", default=None)
    ex.add_argument("--targets", default=None, help='several target languages: JSON {"fra_Latn": ">>fra<<", ...}')
    ex.add_argument("--revision", default=None)
    ex.add_argument("--no-fp32", action="store_true", help="keep only the int8 files")
    ex.add_argument("--push", default=None, metavar="REPO", help="upload the folder to this Hub repo (private)")
    lg = sub.add_parser("languages", help="list the languages a task supports")
    lg.add_argument("task", choices=list(ym.tasks()))
    d = sub.add_parser("download", help="download a model now")
    d.add_argument("task", choices=list(ym.tasks()))
    d.add_argument("--lang")
    d.add_argument("--region")
    for x in (p, s, g, n, d, t):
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
        elif a.cmd == "translate":
            print(ym.translate(_text(a), a.src, a.tgt, size=a.size, model=a.model, pivot=not a.no_pivot,
                               allow_opt_in=a.allow_opt_in or None, precision=a.precision))
        elif a.cmd == "translate-pairs":
            print("\n".join(ym.translate_pairs(include_opt_in=a.include_opt_in or None)))
        elif a.cmd == "export-translate":
            try:
                from . import export_translate as X
            except ImportError as e:
                print(f'yellowmist: export needs extra packages: pip install "yellowmist[export]" ({e})', file=sys.stderr)
                return 2
            X.export(a.model, a.out, src=a.src, tgt=a.tgt, targets=json.loads(a.targets) if a.targets else None,
                     revision=a.revision, keep_fp32=not a.no_fp32)
            if a.push:
                print("pushed", X.push(a.out, a.push))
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
