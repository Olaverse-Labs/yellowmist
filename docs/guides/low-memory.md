# Phones and small devices

Every model you use stays loaded, so the next call is fast. On a phone, a small VM or a browser tab, that memory
adds up. This page shows how to keep it down.

## How much each task takes

Sizes of the model files (int8, the default):

| Task | Model files | Notes |
|---|---|---|
| `punct`, `switch`, `segment` | about 16 MB per region | one model serves every language of its region |
| `suggest` (Glide) | about 21 MB per region | plus a small word list per language |
| `mend`, `check`, `flag` | about 40 MB (Mend 1.1) or 12 MB (Mend 1.0) | plus a word list of about 1 MB per language |
| `translate` | about 36 MB (mini) to 170 MB (standard) per pair | a pair through English loads two models |

Translation is by far the largest. Each pair is its own model, so an app that translates between many languages
loads many of them.

## The limit counts file sizes, not process memory

The memory limit adds up the **size of the model files**. The memory your process really uses is several times
higher: ONNX Runtime's sessions take more than the file size once loaded, and the runtime (Python, a browser tab,
Node) has its own share.

Measured on Linux with Python, loading 12 translation pairs one after another:

| Limit | Models kept | Counted by the limit | Process memory (RSS) |
|---|---|---|---|
| none | 12 | 1,709 MB | 7.8 GB |
| 400 MB | 2 | 276 MB | 1.9 GB |
| 150 MB | 1 | 133 MB | 1.1 GB |

So set the limit from the device's memory with that ratio in mind, not to the device's memory itself. As a rough
guide, the process used 4 to 8 times the counted size in this test. Measure your own app: the ratio depends on the
tasks, the runtime and the platform.

Suggested starting points:

| Device | Limit |
|---|---|
| Phone, or a browser tab on a phone | 150 MB |
| Small VM or single-board computer (1–2 GB RAM) | 150–250 MB |
| Laptop or desktop browser | 256–512 MB (default 512) |
| Server translating many pairs | from your RAM: about RAM / 5, then measure |

## Set the limit

=== "Python"

    ```python
    import yellowmist as ym

    ym.set_memory_limit(150)     # MB; None or 0: no limit
    ym.memory_limit()            # 150.0
    ```

    Or `YELLOWMIST_MAX_MEMORY_MB=150` in the environment.

=== "JavaScript"

    ```js
    import * as ym from "yellowmist";

    ym.setMemoryLimit(150);      // MB; null or 0: no limit
    ym.memoryLimit();            // 150
    ```

    In Node, `YELLOWMIST_MAX_MEMORY_MB=150` works too. In browsers and React Native there is no environment: set it in
    code (in the worker, if the models run in one).

=== "Rust"

    ```rust
    yellowmist::set_memory_limit(Some(150.0));   // None or Some(0.0): no limit
    ```

    Or `YELLOWMIST_MAX_MEMORY_MB=150`.

When loading a model takes the total over the limit, the models used longest ago are freed first. The model just
loaded always stays, even if it alone is over the limit, and a model a call is still running on is freed only when
that call ends. A freed model loads again from the local cache the next time it is needed, which takes a moment
but no download.

A limit too small for what you use at once makes models load again and again. If one screen of your app uses
autocorrect and suggestions together, the limit must hold both.

## See what is loaded

=== "Python"

    ```python
    ym.loaded()
    # [{"task": "mend", "model": "olaverse/YellowMIST-Mend-1.0", "precision": "auto", "mb": 12.1, "last_used": 3.2}, ...]
    ```

=== "JavaScript"

    ```js
    ym.loaded();
    // [{ task: "mend", model: "olaverse/YellowMIST-Mend-1.0", precision: "auto", mb: 12.1, lastUsed: 3.2 }, ...]
    ```

=== "Rust"

    ```rust
    for m in yellowmist::loaded() {
        println!("{} {} {:.0} MB", m.task, m.model, m.mb);
    }
    ```

`mb` is the counted size (the model files); the list is most recently used first.

## Free models yourself

Free what the next screen will not use, rather than waiting for the limit:

=== "Python"

    ```python
    ym.unload(task="translate")      # one task's models
    ym.unload(lang="hau_Latn")       # the models serving a language
    ym.unload()                      # all
    ```

=== "JavaScript"

    ```js
    await ym.unload({ task: "translate" });
    await ym.unload({ lang: "hau_Latn" });
    await ym.unload();
    ```

=== "Rust"

    ```rust
    yellowmist::unload_where(Some("translate"), None);
    yellowmist::unload_where(None, Some("hau_Latn"));
    yellowmist::unload();
    ```

Each returns how many models it freed.

## Use smaller models

- **Mini translation models.** 23 pairs have a mini model of about 36 MB, against up to 170 MB for the standard one.
  `translate_sizes(from, to)` (JavaScript `translateSizes`) lists the sizes of a pair. Pass `size="mini"`
  (JavaScript `size: "mini"`). The mini models score up to about 2 chrF lower on the pairs in the table
  ([Translation](../translation.md#how-good-is-it)).
- **int8.** The default (`precision="auto"`) already uses the int8 files. `precision="fp32"` loads files up to about four
  times larger; use it only to compare results.
- **Direct pairs.** A pair with its own model loads one model; a pair through English loads two. `translate_pairs()`
  (JavaScript `translatePairs()`) lists the pairs with their own model.

## Load only what you need

- Preload the models for the user's language at start-up, not every language you support:
  `ym.preload("mend", lang="yor_Latn")` (JavaScript `ym.preload("mend", { lang: "yor_Latn" })`).
- Load translation when the user first asks for it, not at start-up.
- In a browser, run the models in one Web Worker for the whole app, not one per component. Each worker has its own
  copy of every model it loads ([Web Worker guide](web-worker.md)).
- `switch` with `langs` loads one region's model; without `langs` on non-Latin text it picks the region from the
  script.
