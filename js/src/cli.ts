#!/usr/bin/env node
// yellowmist command line (Node):
//   yellowmist punct "e kaaro bawo ni" --lang yor_Latn
//   yellowmist switch "Niko busy sana leo" --langs swh_Latn,eng_Latn
//   yellowmist segment "ภาษาไทยไม่มีช่องว่างระหว่างคำ" --lang tha_Thai
//   yellowmist languages punct
import * as ym from "./index.js";

function arg(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

async function readStdin(): Promise<string> {
  let s = "";
  for await (const c of process.stdin) s += c;
  return s;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  const pos = argv.slice(1).filter((a, i, all) => !a.startsWith("--") && !(i > 0 && all[i - 1].startsWith("--")));
  const precision = (arg(argv, "precision") ?? "auto") as ym.Precision;
  const text = async () => pos[0] ?? (await readStdin());
  try {
    if (cmd === "punct") console.log(await ym.punct(await text(), arg(argv, "lang")!, { precision }));
    else if (cmd === "switch") {
      const langs = arg(argv, "langs")?.split(",").filter(Boolean);
      const words = await ym.switchLangs(await text(), { langs, region: arg(argv, "region"), precision });
      console.log(argv.includes("--json") ? JSON.stringify(words) : words.map(w => `${w.text}/${w.lang.split("_")[0]}`).join(" "));
    } else if (cmd === "segment") console.log((await ym.segment(await text(), arg(argv, "lang")!, { precision })).join(arg(argv, "sep") ?? " | "));
    else if (cmd === "suggest") console.log(JSON.stringify(await ym.suggest(await text(), arg(argv, "lang")!, { precision })));
    else if (cmd === "mend") console.log(JSON.stringify(await ym.mend(await text(), arg(argv, "lang")!, { precision })));
    else if (cmd === "languages") console.log(ym.languages(pos[0]).join("\n"));
    else if (cmd === "--version") console.log(`yellowmist ${ym.version}`);
    else { console.log("usage: yellowmist punct|switch|segment|suggest|mend|languages ... (see README)"); process.exit(cmd ? 2 : 0); }
  } catch (e: any) {
    console.error(`yellowmist: ${e.message}`);
    process.exit(2);
  }
}
main();
