# Python API

Every public function of the `yellowmist` package, made from its docstrings. For a short overview, see the
[API reference](../reference.md). For Rust, see [Rust API](rust.md).

```python
import yellowmist as ym
```

## Common to every call

- `lang` is a FLORES-style label: a three-letter language code and the script, such as `"yor_Latn"` or
  `"hin_Deva"`. `ym.languages(task)` lists them.
- Models download from the Hugging Face Hub on first use and are cached (`YELLOWMIST_CACHE` chooses where).
  A failed download raises the `huggingface_hub` error, which is an `OSError`. With `HF_HUB_OFFLINE=1`, only cached
  models are used.
- A wrong language, region, task or translation pair raises `YellowMistError`, a subclass of `ValueError`. The
  message says what is available.
- `precision` is `"auto"` (the file the model recommends), `"int8"` or `"fp32"`.
- `model` is your own model for one call: a Hub repo id or a local folder. `revision` pins a branch, tag or commit
  of it.
- `region` is a region code (`"WA"`, `"EU"`, ...) whose model should serve one call. See
  [Choosing a region](../models.md#choosing-a-region).

## Tasks

::: yellowmist.punct

::: yellowmist.switch

::: yellowmist.segment

::: yellowmist.suggest

::: yellowmist.suggest_settings

## Translation

::: yellowmist.translate

::: yellowmist.translate_pairs

::: yellowmist.translate_sizes

### Converting your own model

These need `pip install "yellowmist[export]"`. The command line runs them as `yellowmist export-translate`.

::: yellowmist.export_translate.export
    options:
      heading_level: 4

::: yellowmist.export_translate.push
    options:
      heading_level: 4

## Autocorrect

::: yellowmist.mend

::: yellowmist.check

::: yellowmist.apply

::: yellowmist.flag

::: yellowmist.ignore

::: yellowmist.unignore

::: yellowmist.ignored

## Memory

Loaded models stay under one memory limit, 512 MB by default. See [Memory](../getting-started.md#memory).

::: yellowmist.loaded

::: yellowmist.unload

::: yellowmist.memory_limit

::: yellowmist.set_memory_limit

::: yellowmist.preload

## Models and languages

::: yellowmist.languages

::: yellowmist.tasks

::: yellowmist.register

::: yellowmist.prefer

::: yellowmist.preferences

## Types

The results are frozen dataclasses: compare them with `==`, read their fields, and turn them into dicts with
`dataclasses.asdict`.

::: yellowmist.Word
    options:
      members: false

::: yellowmist.Suggestion
    options:
      members: false

::: yellowmist.MendResult
    options:
      members: false

::: yellowmist.Fix
    options:
      members: false

## Errors

::: yellowmist.YellowMistError
    options:
      members: false

## Training

`pip install "yellowmist[train]"` (PyTorch, `dew-lm`, `transformers`, `onnx`). A GPU helps; see
[Your own models](../custom-models.md).

```python
from yellowmist import train as T

enc = T.Encoder.load("WA")
sw = T.finetune_switch(enc, {"yor_Latn": yo, "eng_Latn": en}, steps=3000)
sw.save("my-switch")
```

::: yellowmist.train.Encoder
    options:
      members: [load, add_languages, tag, encode, save]

::: yellowmist.train.continue_pretraining

::: yellowmist.train.finetune_switch

::: yellowmist.train.finetune_punct

::: yellowmist.train.TaskModel
    options:
      members: [save]

::: yellowmist.train.push_to_hub

::: yellowmist.train.export_onnx

## Command line

Every command reads the text from stdin when it is not given. On a `YellowMistError` the command prints
`yellowmist: <message>` to stderr and exits with code 2.

| Command | Options | Prints |
|---|---|---|
| `yellowmist punct TEXT --lang L` | `--precision` | the text with punctuation and capitals |
| `yellowmist switch TEXT` | `--langs L1,L2`, `--region R`, `--json`, `--precision` | `word/lang` pairs, or JSON `[{"text", "lang", "score"}]` with `--json` |
| `yellowmist segment TEXT --lang L` | `--sep " \| "`, `--precision` | the words joined by `--sep` |
| `yellowmist suggest TEXT --lang L` | `--precision` | JSON `{"text", "source", "score"}` |
| `yellowmist translate TEXT --from L --to L` | `--size auto\|standard\|mini`, `--model M`, `--no-pivot`, `--allow-opt-in`, `--precision` | the translation |
| `yellowmist translate-pairs` | `--include-opt-in` | one pair per line |
| `yellowmist export-translate MODEL --out DIR` | `--from L`, `--to L`, `--targets JSON`, `--revision R`, `--no-fp32`, `--push REPO` | the export summary (and the commit id with `--push`) |
| `yellowmist languages TASK` | | one label per line |
| `yellowmist download TASK` | `--lang L`, `--region R`, `--precision` | `ok` once the model is downloaded and loaded |

`--precision` is `auto` (default), `int8` or `fp32`. `yellowmist --version` prints the version.

```bash
yellowmist punct "e kaaro bawo ni" --lang yor_Latn
echo "Niko busy sana leo" | yellowmist switch --langs swh_Latn,eng_Latn --json
```

::: yellowmist.cli.main
    options:
      heading_level: 3
