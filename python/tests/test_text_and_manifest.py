"""Pure-Python tests (no models, no downloads): text cutting, script detection, manifest region choice."""
import json

import pytest

from yellowmist import manifest as M
from yellowmist.text import main_script, pieces_at_spaces, punct_map, word_groups

FAKE = {"version": 1, "tasks": {
    "switch": {"stability": "stable", "home": {"hin_Latn": "AP", "eng_Latn": "EU", "zsm_Latn": "AP", "spa_Latn": "EU",
                                               "rus_Cyrl": "CY", "kaz_Cyrl": "CY"},
               "models": {"AP": {"repo": "o/S-AP", "revision": "a", "languages": ["hin_Latn", "eng_Latn", "zsm_Latn"]},
                          "EU": {"repo": "o/S-EU", "revision": "b", "languages": ["eng_Latn", "spa_Latn"]},
                          "CY": {"repo": "o/S-CY", "revision": "c", "languages": ["rus_Cyrl", "kaz_Cyrl"]}}},
    "punct": {"stability": "stable", "home": {"yor_Latn": "WA"},
              "models": {"WA": {"repo": "o/P-WA", "revision": "d", "languages": ["yor_Latn"]}}}}}


@pytest.fixture(autouse=True)
def fake_manifest(tmp_path, monkeypatch):
    p = tmp_path / "m.json"
    p.write_text(json.dumps(FAKE))
    monkeypatch.setenv("YELLOWMIST_MANIFEST", str(p))
    M.manifest.cache_clear()
    M._PREFER.clear()
    yield
    M._PREFER.clear()
    M.manifest.cache_clear()


def test_pieces_fit_and_keep_text():
    t = "ab " * 200
    ps = pieces_at_spaces(t.strip(), 50)
    assert all(len(p) <= 50 for p in ps)
    assert " ".join(ps) == t.strip()


def test_pieces_cut_long_runs():
    ps = pieces_at_spaces("x" * 120, 50)
    assert [len(p) for p in ps] == [50, 50, 20]


def test_word_groups_fit():
    gs = word_groups(["hello"] * 100, 30)
    assert all(len(" ".join(g)) <= 30 for g in gs)
    assert sum(len(g) for g in gs) == 100


def test_greek_question_mark():
    assert punct_map("ell_Grek")[";"] == 3 and punct_map("eng_Latn")[";"] == 2


def test_main_script():
    assert main_script("Привет, как дела?") == "CYRILLIC"
    assert main_script("hello 123") == "LATIN"


def test_home_region_and_errors():
    assert M.for_language("punct", "yor_Latn").repo == "o/P-WA"
    with pytest.raises(M.YellowMistError, match="FLORES"):
        M.for_language("punct", "yoruba")


def test_langs_pick_shared_region():
    assert M.for_languages("switch", ["hin_Latn", "eng_Latn"]).region == "AP"
    assert M.for_languages("switch", ["spa_Latn", "eng_Latn"]).region == "EU"
    with pytest.raises(M.YellowMistError, match="different regions"):
        M.for_languages("switch", ["hin_Latn", "spa_Latn"])


def test_region_from_script():
    assert M.for_text("switch", "Сәлем, как дела?").region == "CY"
    with pytest.raises(M.YellowMistError, match="langs"):
        M.for_text("switch", "Niko busy sana leo")


def test_model_override_and_register(tmp_path):
    r = M.pick("punct", "yor_Latn", "me/my-punct", "abc")
    assert (r.repo, r.revision, r.region) == ("me/my-punct", "abc", "CUSTOM")
    assert M.pick("punct", "yor_Latn", None).repo == "o/P-WA"
    d = tmp_path / "my-switch"
    d.mkdir()
    (d / "vocab.json").write_text(json.dumps({"vocab": [], "labels": ["yor_Latn", "eng_Latn"]}))
    (d / "onnx.json").write_text(json.dumps({"classes": ["yor_Latn", "eng_Latn", "other"]}))
    ref = M.register("switch", str(d))
    assert ref.region.startswith("CUSTOM") and set(ref.languages) == {"yor_Latn", "eng_Latn"}
    assert M.for_languages("switch", ["yor_Latn", "eng_Latn"]).repo == str(d)


def test_region_and_prefer():
    assert M.for_language("switch", "eng_Latn").region == "EU"
    assert M.pick("switch", "eng_Latn", None, region="AP").region == "AP"          # one call
    with pytest.raises(M.YellowMistError, match="does not cover"):
        M.pick("switch", "spa_Latn", None, region="AP")
    with pytest.raises(M.YellowMistError, match="available"):
        M.pick("switch", "eng_Latn", None, region="XX")
    assert M.prefer("eng_Latn", "AP") == ["switch"]                                # every task whose AP model has it
    assert M.for_language("switch", "eng_Latn").region == "AP"
    assert M.preferences() == {"switch": {"eng_Latn": "AP"}}
    assert M.for_languages("switch", ["eng_Latn", "spa_Latn"]).region == "EU"      # still needs a shared model
    assert M.pick("switch", "eng_Latn", "you/m").region == "CUSTOM"                 # model= still wins
    M.prefer("eng_Latn", None)
    assert M.for_language("switch", "eng_Latn").region == "EU"
    with pytest.raises(M.YellowMistError, match="does not cover"):
        M.prefer("yor_Latn", "AP", task="switch")
    with pytest.raises(M.YellowMistError, match="no model"):
        M.prefer("yor_Latn", "CY")


def test_word_case():
    from yellowmist.tasks.punct import _word_case
    up = lambda s: [c == "1" for c in s]
    # "HELLo" -> "Hello"; all-upper word stays upper; each hyphen part decides on its own; "I" stays upper
    p = "hello nasa jean-pierre i"
    flags = up("11110" + "0" + "1111" + "0" + "1000" + "0" + "100000" + "0" + "1")
    assert _word_case(p, flags) == up("10000" + "0" + "1111" + "0" + "1000" + "0" + "100000" + "0" + "1")


def test_eagerness():
    import pytest
    from yellowmist import eager as E
    s = {"glide_cutoff": 0.2, "bigram_cutoff": 0.4, "min_chars": 4}
    assert E.glide_settings(s, 0.5) == {"glide_cutoff": 0.2, "bigram_cutoff": 0.4, "min_chars": 4}
    more = E.glide_settings(s, 1.0)
    assert abs(more["glide_cutoff"] - 0.05) < 1e-9 and more["min_chars"] == 2
    assert E.glide_settings(s, 0.0)["min_chars"] == 6
    m = E.mend_settings({"tau": 0.85, "margin": 3.0, "min_conf": 0.95, "guard": 0.05}, 1.0)
    assert m["guard"] is None and m["margin"] == 0.75
    with pytest.raises(ValueError):
        E.factor(1.5)


def test_pieces_with_tokens_matches_pieces_at_spaces():
    import random
    from yellowmist.text import pieces_at_spaces, pieces_with_tokens
    rnd = random.Random(1)
    for _ in range(500):
        toks = [rnd.choice(["", "a", "bb", "ccc", "dddddddddd", "x" * 25]) for _ in range(rnd.randint(1, 12))]
        limit = rnd.choice([5, 8, 12, 30])
        got = pieces_with_tokens(toks, limit)
        assert [p for p, _ in got] == pieces_at_spaces(" ".join(toks), limit)
        assert all(len(p.split(" ")) == len(i) for p, i in got)


def test_apply_and_ignore():
    import yellowmist as ym
    from yellowmist import Fix
    t = "Mo fe lo si oja lola"
    fixes = [Fix(16, 20, "lola", "lọ́la", "accents"), Fix(3, 5, "fe", "fẹ́", "accents"), Fix(0, 2, "XX", "no", "spelling"),
             Fix(4, 5, "e", "z", "spelling")]
    assert ym.apply(t, fixes) == "Mo fẹ́ lo si oja lọ́la"          # stale and overlapping fixes are skipped
    ym.ignore("Olumide", " NAIJA ")
    ym.ignore("oja", lang="yor_Latn")
    assert ym.ignored("yor_Latn") == ["naija", "oja", "olumide"] and ym.ignored() == ["naija", "olumide"]
    ym.unignore("naija")
    ym.unignore("oja", lang="yor_Latn")
    ym.unignore("olumide")
    assert ym.ignored("yor_Latn") == []
