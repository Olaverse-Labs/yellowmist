// Model-free tests, mirroring python/tests/test_text_and_manifest.py.
import { test } from "node:test";
import assert from "node:assert/strict";
import { piecesAtSpaces, wordGroups, punctMap, mainScript, squash } from "../dist/text.js";
import { setManifest, forLanguage, forLanguages, forText, pick, prefer, preferences, YellowMistError } from "../dist/manifest.js";
import { wordCase } from "../dist/tasks/punct.js";
import { glideSettings, mendSettings } from "../dist/eager.js";

const FAKE = { version: 1, tasks: {
  switch: { stability: "stable", home: { hin_Latn: "AP", eng_Latn: "EU", zsm_Latn: "AP", spa_Latn: "EU", rus_Cyrl: "CY", kaz_Cyrl: "CY" },
    models: { AP: { repo: "o/S-AP", revision: "a", languages: ["hin_Latn", "eng_Latn", "zsm_Latn"] },
              EU: { repo: "o/S-EU", revision: "b", languages: ["eng_Latn", "spa_Latn"] },
              CY: { repo: "o/S-CY", revision: "c", languages: ["rus_Cyrl", "kaz_Cyrl"] } } },
  punct: { stability: "stable", home: { yor_Latn: "WA" }, models: { WA: { repo: "o/P-WA", revision: "d", languages: ["yor_Latn"] } } } } };
setManifest(FAKE);

test("pieces fit and keep the text", () => {
  const t = "ab ".repeat(200).trim();
  const ps = piecesAtSpaces(t, 50);
  assert.ok(ps.every(p => [...p].length <= 50));
  assert.equal(ps.join(" "), t);
});
test("pieces cut long runs by code point", () => {
  assert.deepEqual(piecesAtSpaces("x".repeat(120), 50).map(p => p.length), [50, 50, 20]);
  assert.deepEqual(piecesAtSpaces("𝒳".repeat(60), 50).map(p => [...p].length), [50, 10]);   // astral: 2 UTF-16 units each
});
test("word groups fit", () => {
  const gs = wordGroups(Array(100).fill("hello"), 30);
  assert.ok(gs.every(g => g.join(" ").length <= 30));
  assert.equal(gs.flat().length, 100);
});
test("greek question mark", () => { assert.equal(punctMap("ell_Grek")[";"], 3); assert.equal(punctMap("eng_Latn")[";"], 2); });
test("main script", () => { assert.equal(mainScript("Привет, как дела?"), "CYRILLIC"); assert.equal(mainScript("hello 123"), "LATIN"); });
test("squash whitespace", () => assert.equal(squash("  a \n b\t c "), "a b c"));
test("home region and errors", () => {
  assert.equal(forLanguage("punct", "yor_Latn").repo, "o/P-WA");
  assert.throws(() => forLanguage("punct", "yoruba"), /FLORES/);
});
test("langs pick a shared region", () => {
  assert.equal(forLanguages("switch", ["hin_Latn", "eng_Latn"]).region, "AP");
  assert.equal(forLanguages("switch", ["spa_Latn", "eng_Latn"]).region, "EU");
  assert.throws(() => forLanguages("switch", ["hin_Latn", "spa_Latn"]), /different regions/);
});
test("region from script", () => {
  assert.equal(forText("switch", "Сәлем, как дела?").region, "CY");
  assert.throws(() => forText("switch", "Niko busy sana leo"), YellowMistError);
});

test("region for one call, and prefer", () => {
  assert.equal(forLanguage("switch", "eng_Latn").region, "EU");
  assert.equal(pick("switch", "eng_Latn", undefined, undefined, "AP").region, "AP");
  assert.throws(() => pick("switch", "spa_Latn", undefined, undefined, "AP"), /does not cover/);
  assert.throws(() => pick("switch", "eng_Latn", undefined, undefined, "XX"), /available/);
  assert.deepEqual(prefer("eng_Latn", "AP"), ["switch"]);
  assert.equal(forLanguage("switch", "eng_Latn").region, "AP");
  assert.deepEqual(preferences(), { switch: { eng_Latn: "AP" } });
  assert.equal(forLanguages("switch", ["eng_Latn", "spa_Latn"]).region, "EU");
  assert.equal(pick("switch", "eng_Latn", "you/m").region, "CUSTOM");
  prefer("eng_Latn", null);
  assert.equal(forLanguage("switch", "eng_Latn").region, "EU");
  assert.throws(() => prefer("yor_Latn", "AP", { task: "switch" }), /does not cover/);
  assert.throws(() => prefer("yor_Latn", "CY"), /no model/);
});
test("word case: lowercase, Capitalised or ALL CAPS per word", () => {
  const p = Array.from("hello nasa jean-pierre i");
  const up = (s) => Array.from(s).map((c) => c === "1");
  const flags = up("11110" + "0" + "1111" + "0" + "1000" + "0" + "100000" + "0" + "1");
  assert.deepEqual(wordCase(p, flags), up("10000" + "0" + "1111" + "0" + "1000" + "0" + "100000" + "0" + "1"));
});

test("eagerness scales the calibrated settings like the Python package", () => {
  const s = { glide_cutoff: 0.2, bigram_cutoff: 0.4, min_chars: 4 };
  assert.deepEqual(glideSettings(s, 0.5), s);
  const more = glideSettings(s, 1);
  assert.ok(Math.abs(more.glide_cutoff - 0.05) < 1e-9);
  assert.equal(more.min_chars, 2);
  assert.equal(glideSettings(s, 0).min_chars, 6);
  const m = mendSettings({ tau: 0.85, margin: 3, minConf: 0.95, guard: 0.05 }, 1);
  assert.equal(m.guard, null); assert.equal(m.margin, 0.75);
  assert.throws(() => glideSettings(s, 1.5));
});

test("piecesWithTokens matches piecesAtSpaces", async () => {
  const { piecesAtSpaces, piecesWithTokens } = await import("../dist/text.js");
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pick = a => a[Math.floor(rnd() * a.length)];
  for (let n = 0; n < 500; n++) {
    const toks = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => pick(["", "a", "bb", "ccc", "dddddddddd", "x".repeat(25)]));
    const limit = pick([5, 8, 12, 30]);
    const got = piecesWithTokens(toks, limit);
    assert.deepEqual(got.map(([p]) => p), piecesAtSpaces(toks.join(" "), limit));
    for (const [p, i] of got) assert.equal(p.split(" ").length, i.length);
  }
});

test("apply and ignore", async () => {
  const ym = await import("../dist/index.js");
  const t = "Mo fe lo si oja lola";
  const fixes = [{ start: 16, end: 20, before: "lola", after: "lọ́la", kind: "accents" }, { start: 3, end: 5, before: "fe", after: "fẹ́", kind: "accents" },
                 { start: 0, end: 2, before: "XX", after: "no", kind: "spelling" }, { start: 4, end: 5, before: "e", after: "z", kind: "spelling" }];
  assert.equal(ym.apply(t, fixes), "Mo fẹ́ lo si oja lọ́la");
  ym.ignore(["Olumide", " NAIJA "]);
  ym.ignore("oja", "yor_Latn");
  assert.deepEqual(ym.ignored("yor_Latn"), ["naija", "oja", "olumide"]);
  assert.deepEqual(ym.ignored(), ["naija", "olumide"]);
  ym.unignore(["naija", "olumide"]);
  ym.unignore("oja", "yor_Latn");
  assert.deepEqual(ym.ignored("yor_Latn"), []);
});
