"""Stamp one version into every package before a build: python/pyproject.toml, python/yellowmist/__init__.py,
js/package.json, js/src/index.ts, every plugins/*/package.json and rust/Cargo.toml.   python3 .github/scripts/set_version.py 0.1.22"""
import json
import re
import sys
from pathlib import Path

v = sys.argv[1]
assert re.fullmatch(r"\d+\.\d+\.\d+", v), v


def sub(path, pattern, repl):
    p = Path(path)
    s, n = re.subn(pattern, repl, p.read_text(encoding="utf-8"), count=1, flags=re.M)
    assert n == 1, f"no version in {path}"
    p.write_text(s, encoding="utf-8")


sub("python/pyproject.toml", r'^version = ".*?"', f'version = "{v}"')
sub("python/yellowmist/__init__.py", r'^__version__ = ".*?"', f'__version__ = "{v}"')
sub("js/src/index.ts", r'^export const version = ".*?";', f'export const version = "{v}";')
if Path("rust/Cargo.toml").exists():
    sub("rust/Cargo.toml", r'^version = ".*?"', f'version = "{v}"')       # the [package] version (the first one)
plugins = sorted(str(q) for d in Path("plugins").iterdir() for q in (d / "package.json", d / "package-lock.json"))
for pj in ["js/package.json", "js/package-lock.json", *plugins]:
    if not Path(pj).exists():
        continue
    d = json.loads(Path(pj).read_text(encoding="utf-8"))
    d["version"] = v
    if "" in d.get("packages", {}):            # a lock file's own entry
        d["packages"][""]["version"] = v
    Path(pj).write_text(json.dumps(d, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
print("version", v)
