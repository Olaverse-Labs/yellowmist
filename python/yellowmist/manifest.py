"""The model manifest: which repo (and pinned revision) serves each task and region, and which languages it covers.

The manifest ships inside the package, so a given yellowmist version always loads the same models. A newer package
version brings newer models. `YELLOWMIST_MANIFEST=/path/manifest.json` overrides it (for testing a new release).
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from .text import SCRIPT_REGION, main_script


class YellowMistError(ValueError):
    pass


@dataclass(frozen=True)
class ModelRef:
    task: str
    region: str
    repo: str
    revision: str
    languages: tuple
    stability: str
    subfolder: str = ""      # the model's folder inside the repo ("" = the repo root)


@lru_cache(maxsize=1)
def manifest() -> dict:
    p = os.environ.get("YELLOWMIST_MANIFEST") or Path(__file__).with_name("manifest.json")
    return json.load(open(p, encoding="utf-8"))


def _task(task: str) -> dict:
    t = manifest()["tasks"].get(task)
    if t is None:
        raise YellowMistError(f"unknown task {task!r}; available: {', '.join(manifest()['tasks'])}")
    return t


def ref(task: str, region: str) -> ModelRef:
    t = _task(task)
    m = t["models"].get(region)
    if m is None:
        raise YellowMistError(f"no {task} model for region {region!r}; available: {', '.join(t['models'])}")
    return ModelRef(task, region, m["repo"], m["revision"], tuple(m["languages"]), t.get("stability", "stable"),
                    m.get("subfolder", ""))


def languages(task: str) -> list[str]:
    """Every language label a task supports, e.g. languages("punct") -> ["afr_Latn", "amh_Ethi", ...]."""
    return sorted(_task(task)["home"])


def _suggest(task: str, lang: str) -> str:
    code = lang.split("_")[0]
    near = [l for l in languages(task) if l.split("_")[0] == code or l.endswith("_" + lang.split("_")[-1])][:6]
    hint = f" Did you mean one of: {', '.join(near)}?" if near else ""
    return (f"{task} does not support {lang!r}. Languages use FLORES-style labels such as 'yor_Latn' or "
            f"'hin_Deva'; see yellowmist.languages({task!r}).{hint}")


_PREFER: dict[tuple[str, str], str] = {}      # (task, lang) -> region chosen with prefer()


def prefer(lang: str, region: str | None, task: str | None = None) -> list[str]:
    """Serve `lang` from `region` from now on, instead of its default region (e.g. prefer("eng_Latn", "WA")).

    task:   only this task ("punct", "switch", "glide", "mend", "segment"); default every task with a `region`
            model that covers `lang`.
    region: None goes back to the default region.
    Returns the tasks it applies to. A language served from another region uses that model's settings for it,
    or the model's defaults where it has none."""
    names = [task] if task else list(manifest()["tasks"])
    if region is None:
        for t in names:
            _PREFER.pop((t, lang), None)
        return names
    done = []
    for t in names:
        m = _task(t)["models"].get(region)
        if m is not None and lang in m["languages"]:
            _PREFER[(t, lang)] = region
            done.append(t)
        elif task:
            ref(t, region)                                  # unknown region: says which ones exist
            raise YellowMistError(f"the {t} model for region {region!r} does not cover {lang!r}")
    if not done:
        raise YellowMistError(f"no model for region {region!r} covers {lang!r}")
    return done


def preferences() -> dict:
    """The choices made with prefer(): {task: {lang: region}}."""
    out: dict = {}
    for (t, l), r in _PREFER.items():
        out.setdefault(t, {})[l] = r
    return out


def _home(task: str, lang: str) -> str | None:
    return _PREFER.get((task, lang)) or _task(task)["home"].get(lang)


def for_region(task: str, lang: str, region: str) -> ModelRef:
    """The `region` model for `task`, checked to cover `lang`."""
    r = ref(task, region)
    if lang not in r.languages:
        raise YellowMistError(f"the {task} model for region {region!r} does not cover {lang!r}; "
                              f"its default region is {_task(task)['home'].get(lang)!r}")
    return r


def for_language(task: str, lang: str) -> ModelRef:
    """The model that serves `lang` for `task`: the region chosen with prefer(), else the region where that
    language does best."""
    region = _home(task, lang)
    if region is None:
        raise YellowMistError(_suggest(task, lang))
    return ref(task, region)


def for_languages(task: str, langs: list[str]) -> ModelRef:
    """A model whose region covers every language in `langs` (Switch with the user's languages named)."""
    t = _task(task)
    for l in langs:
        if l not in t["home"]:
            raise YellowMistError(_suggest(task, l))
    pref = [_home(task, l) for l in langs if not l.startswith("eng_")] + [_home(task, l) for l in langs]
    for region in dict.fromkeys(pref):
        if set(langs) <= set(t["models"][region]["languages"]):
            return ref(task, region)
    raise YellowMistError(f"no single {task} model covers all of {langs}; they belong to different regions "
                          f"({', '.join(sorted({t['home'][l] for l in langs}))})")


def for_text(task: str, text: str) -> ModelRef:
    """Pick the region from the script of the text (all scripts except Latin, which spans five regions)."""
    s = main_script(text)
    region = SCRIPT_REGION.get(s or "")
    if region is None or region not in _task(task)["models"]:
        raise YellowMistError(
            f"cannot pick a {task} model from {s.title() if s else 'this'} text alone: pass langs=[...] "
            f"(e.g. ['hin_Latn', 'eng_Latn']) or region=... ({', '.join(_task(task)['models'])})")
    return ref(task, region)


def register(task: str, source: str, languages: list[str] | None = None, revision: str = "main") -> ModelRef:
    """Use your own model (e.g. one made with yellowmist.train) for `task`: a local folder or a Hub repo id. Its
    languages (from the model's files unless given) are then served by it, ahead of the built-in models."""
    from pathlib import Path
    m = manifest()
    t = m["tasks"].setdefault(task, {"stability": "custom", "models": {}, "home": {}})
    if languages is None:
        p = Path(source)
        get = (lambda f: p / f) if p.is_dir() else (lambda f: Path(__import__("huggingface_hub").hf_hub_download(source, f, revision=revision)))
        try:
            pj = json.load(open(get("punct.json"), encoding="utf-8"))
            languages = sorted(pj.get("glyphs", {}))
        except Exception:
            languages = [l for l in json.load(open(get("vocab.json"), encoding="utf-8"))["labels"]]
        try:
            classes = json.load(open(get("onnx.json"), encoding="utf-8")).get("classes")
            if classes:
                languages = [l for l in classes if l != "other"]
        except Exception:
            pass
    region = f"CUSTOM{len([k for k in t['models'] if k.startswith('CUSTOM')]) + 1}"
    t["models"][region] = {"repo": source, "revision": revision, "languages": list(languages)}
    for l in languages:
        t["home"][l] = region
        _PREFER.pop((task, l), None)               # the newest choice wins
    return ref(task, region)


def custom_ref(task: str, model: str, revision: str = "main") -> ModelRef:
    """A model chosen for one call: a Hub repo id ("you/your-model") or a local folder made with yellowmist.train."""
    return ModelRef(task, "CUSTOM", model, revision, (), "custom")


def pick(task: str, lang: str | None, model: str | None, revision: str = "main", region: str | None = None) -> ModelRef:
    if model:
        return custom_ref(task, model, revision)
    return for_region(task, lang, region) if region else for_language(task, lang)
