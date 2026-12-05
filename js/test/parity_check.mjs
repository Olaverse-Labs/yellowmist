// Compare the JS tokenizer, marks and lexicon with the Python originals (fixtures from a Python script).
// Usage: node test/parity_check.mjs <fixtures.json>
import { readFileSync } from "node:fs";
import { ByteBPE } from "../dist/bpe.js";
import * as M from "../dist/mend/marks.js";
import { Lexicon } from "../dist/mend/lexicon.js";
import { gunzipLines } from "../dist/gz.js";

const fx = JSON.parse(readFileSync(process.argv[2], "utf8"));
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const tok = new ByteBPE(JSON.parse(readFileSync(fx.tokpath, "utf8")));
let ok = 0, bad = [];
for (const r of fx.bpe) { const got = tok.encode(r.text); if (eq(got, r.ids)) ok++; else bad.push(r.text.slice(0, 60)); }
console.log(`bpe encode: ${ok}/${fx.bpe.length}`, bad.slice(0, 2));
let dok = 0, dn = 0, dbad = [];
for (const [i, s] of Object.entries(fx.dec)) { dn++; const g = tok.decodeOne(Number(i)); if (g === s) dok++; else dbad.push([i, s, g]); }
console.log(`bpe decode one token: ${dok}/${dn}`, dbad.slice(0, 3));
const fields = { graphemes: 0, fold: 0, pairs: 0, apply: 0 };
for (const r of fx.marks) {
  const sc = r.lab.split("_")[1];
  if (eq(M.graphemes(r.text, sc), r.graphemes)) fields.graphemes++;
  if (M.foldText(r.text, sc) === r.fold) fields.fold++;
  const [f, l] = M.pairs(M.foldText(r.text, sc), sc);
  if (eq(f, r.pairs_f) && eq(l, r.pairs_l)) fields.pairs++;
  if (!r.apply.length || eq(M.graphemes(r.text, sc).slice(0, 60).map(g => { const [a, sub, opt] = M.split(g, sc); return M.apply(a, `${sub}|${opt}`); }), r.apply)) fields.apply++;
}
console.log(`marks (of ${fx.marks.length}):`, fields);
for (const L of fx.lex) {
  const lx = new Lexicon(await gunzipLines(readFileSync(L.path)), L.lab.split("_")[1]);
  let n = 0, same = 0, lp = 0, kn = 0; const diffs = [];
  for (const q of L.queries) {
    n++;
    const got = lx.neighbours(q.q, 2, 7);
    if (eq(got, q.nb)) same++; else if (diffs.length < 3) diffs.push({ q: q.q, py: q.nb, js: got });
    if (Math.abs(lx.logp(q.q) - q.logp) < 1e-9) lp++;
    if (lx.known(q.q) === q.known) kn++;
  }
  console.log(`lexicon ${L.lab}: neighbours ${same}/${n}, logp ${lp}/${n}, known ${kn}/${n}`, JSON.stringify(diffs).slice(0, 600));
}
