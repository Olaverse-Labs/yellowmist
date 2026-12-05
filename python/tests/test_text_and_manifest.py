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
    yield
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
