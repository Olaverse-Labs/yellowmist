# Contributing to YellowMIST

Thank you for helping. YellowMIST is for people who type in many languages, so reports from speakers of those
languages are some of the most useful contributions there are. You don't need to write code to help.

## Ways to help

- **Tell us where a model is wrong in your language.** A suggestion that makes no sense, a correction that breaks a
  correct word, a missing tone mark, punctuation in the wrong place, or a word given the wrong language. Use the
  [language feedback](https://github.com/Olaverse-Labs/yellowmist/issues/new?template=language_feedback.yml) form,
  with the text you typed, what you got and what a speaker would expect.
- **Report a bug** in a library or editor plugin with the
  [bug report](https://github.com/Olaverse-Labs/yellowmist/issues/new?template=bug_report.yml) form.
- **Improve the docs.** If something was hard to find or an example didn't work, open an issue or a pull request.
  The docs are Markdown in [`docs/`](docs/).
- **Add an editor plugin or improve one** (Lexical, Quill, CKEditor 5, TinyMCE, TipTap/ProseMirror are in
  [`plugins/`](plugins/)).
- **Fix a bug or add a feature** in the Python, JavaScript or Rust library.

For larger changes, open an issue first so we can agree on the approach before you spend time on it.

## The repository

| Folder | What it is | Published as |
|---|---|---|
| [`python/`](python/) | the Python package and CLI | `yellowmist` on PyPI |
| [`js/`](js/) | the JavaScript / TypeScript package (browser, Node, React Native) | `yellowmist` on npm |
| [`rust/`](rust/) | the Rust crate | `yellowmist` on crates.io |
| [`plugins/`](plugins/) | editor plugins, one folder each | `yellowmist-tiptap`, `yellowmist-lexical`, ... on npm |
| [`docs/`](docs/) | the documentation site (MkDocs Material) | olaverse-labs.github.io/yellowmist |
| [`examples/`](examples/) | the example apps used in the tutorials | |
| [`notebooks/`](notebooks/) | the fine-tuning notebook | |

The models themselves are on the [Hugging Face Hub](https://huggingface.co/olaverse); each release of the libraries
pins the exact model versions it was tested with (`python/yellowmist/manifest.json`, shared by all three libraries).

## Setting up

### Python

```bash
cd python
python -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
python -m pytest -q
```

### JavaScript

```bash
cd js
npm ci
npm run build        # copies the manifest in and compiles TypeScript
npm test
```

### Rust

```bash
cd rust
cargo test
```

On Linux, building needs `pkg-config` and the OpenSSL headers (`apt install pkg-config libssl-dev`).

### Editor plugins

```bash
cd js && npm ci && npm run build      # the plugins use the local package
cd ../plugins/tiptap                  # or lexical, quill, ckeditor5, tinymce
npm ci && npm run build
npx playwright install --with-deps chromium
npm run test:e2e                      # browser tests; the last case downloads real models
```

### Docs

```bash
pip install mkdocs-material mkdocs-jupyter "mkdocstrings[python]"
(cd js && npm run docs)                              # the JavaScript API reference
for d in plugins/*/; do (cd $d && npm run docs); done
mkdocs serve
```

The first call of each task downloads a model (15–170 MB). Tests that run models need an internet connection the
first time.

## The three libraries behave the same

Python, JavaScript and Rust give the same output for the same input and options. If you change behaviour in one,
change it in all three (or say in the pull request that you need help with the others), and check them against
each other with the parity harness:

```bash
cd rust
python scripts/parity.py      # runs every case in Python, Rust and JavaScript and prints any difference
```

The JavaScript side needs `onnxruntime-node` installed in `js/` (`npm install --no-save onnxruntime-node`) and a
built package (`npm run build`).

## Pull requests

1. Fork the repository and make a branch from `main`.
2. Keep each pull request to one change. Add or update tests, and update the docs page for anything users see
   (and [`docs/changelog.md`](docs/changelog.md) under "Unreleased").
3. Make sure the tests for the packages you touched pass, and that `mkdocs build --strict` passes if you changed docs.
4. Open the pull request and fill in the template. CI builds and tests every package.

Every merge to `main` that touches a package is released automatically (as `0.3.N`), so `main` must always be
releasable.

### Style

- **Code:** follow the style of the file you are in. Public functions get a docstring (Python, Google style) or a
  TSDoc / rustdoc comment: what it does, its arguments, what it returns and the errors it raises. The API reference
  is generated from these.
- **Docs:** short, plain sentences. Show a working example before explaining options. Language labels are
  FLORES-style (`yor_Latn`, `hin_Deva`).
- **Errors:** wrong input from the user raises `YellowMistError` with a message that says what to do.

### Data and model licences

Training data and models must allow commercial use. Do not add data or models under non-commercial licences
(CC BY-NC and similar), or data whose licence is unclear, to anything that is trained or shipped. If you suggest a
new model or dataset, link its licence.

## Licence

YellowMIST is under the [Apache License 2.0](LICENSE). By contributing, you agree that your contribution is
licensed under the same terms.

## Conduct

Be kind and assume good intent. Feedback on a language is welcome from every speaker of it, whatever their dialect
or spelling habits. We don't accept harassment or personal attacks in issues, pull requests or discussions;
maintainers may remove such content and block those who post it.
