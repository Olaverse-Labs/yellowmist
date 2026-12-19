# yellowmist-quill

On-device writing help for [Quill](https://quilljs.com) 2, in 100+ languages, from
[YellowMIST](https://huggingface.co/olaverse): no server, and the text never leaves the user's device.

- **Ghost text:** the next word or phrase appears in grey at the caret while typing. Tab accepts, Escape dismisses.
- **Autocorrect underlines:** after a short pause, words YellowMIST would change (typos, real-word errors, missing
  tone marks and accents) get a wavy underline with the suggestion on hover. Nothing changes until you apply it.
- **Restore punctuation:** puts back punctuation and capitals in the selection or the current line, in the
  language's own marks.
- **Translate:** replaces the selection or the current line with its translation, each line on its own
  (yellowmist 0.3.0+; [the pairs](https://olaverse-labs.github.io/yellowmist/translation/)).

Ghost text and underlines are drawn on a layer over the editor, not inside it. They are never part of the Delta,
`getContents()`, `getText()` or `getSemanticHTML()`.

## Install

```bash
npm install yellowmist-quill quill
```

`yellowmist` is installed with it. `quill` (2.x) is a peer dependency: your app already has it.

## Usage

```js
import Quill from "quill";
import "quill/dist/quill.snow.css";
import { YellowMist } from "yellowmist-quill";
import "yellowmist-quill/style.css";

Quill.register("modules/yellowmist", YellowMist);   // or: registerYellowMist(Quill)

const quill = new Quill("#editor", {
  theme: "snow",
  modules: { yellowmist: { lang: "yor_Latn" } },
});

const ym = quill.getModule("yellowmist");
ym.applyCorrections();                          // make every underlined fix
await ym.restorePunctuation();                  // selection, or the current line
await ym.translateSelection({ to: "fra_Latn" }); // from the document's language; also from, size, allowOptIn, pivot
```

## Settings

Pass these in `modules: { yellowmist: { ... } }`.

| Setting | Default | What it does |
|---|---|---|
| `lang` | `"eng_Latn"` | FLORES-style label (`"yor_Latn"`, `"hin_Deva"`), or a function returning it |
| `ghostText` | `true` | next-word suggestions at the caret |
| `autocorrect` | `true` | underline words autocorrect would change |
| `eagerness` | `0.5` | how often suggestions and underlines appear, 0–1: higher shows more; a number or a function |
| `suggestDelay` | `300` | ms after typing stops before asking for a suggestion |
| `correctDelay` | `800` | ms after typing stops before checking the current line |
| `kinds` | all | which fixes to underline: `"spelling"`, `"context"` (a real word used wrongly), `"accents"`; an array or a function |
| `fallback` | `true` | `false`: ghost text only from the model, never the word-list fallback |
| `client` | the `yellowmist` package | where the models run: an object with `suggest`, `mend`, `punct`, and optionally `check`, `ignore` and `translate` |
| `onError` | `console.warn` | model errors (download failed, language not supported, ...) |
| `onFixClick` | none | called with `(fix, rect, quill)` when an underlined word is clicked; `rect` is in viewport pixels |

## Module methods

`quill.getModule("yellowmist")` returns the module. It has:

| Method | What it does |
|---|---|
| `applyCorrections()` | makes every underlined fix; returns how many words changed |
| `acceptFix(fix)` | makes one fix; returns `false` if the word has changed since |
| `ignoreFix(fix)` | keeps the word as typed from now on and removes its underlines (async) |
| `getFixes()` | the underlined fixes: `{ from, to, before, after, kind }`, in Quill indexes |
| `restorePunctuation()` | puts back punctuation and capitals in the selection, or the current line; resolves `true` when the text changed |
| `translateSelection({ to, from?, size?, allowOptIn?, pivot? })` | replaces the selection, or the current line, with its translation; resolves `true` when the text changed |
| `destroy()` | removes the layer, the key bindings and the listeners |

`restorePunctuation` and `translateSelection` do each line on their own. Lines keep their formats (headers, lists,
alignment). Inline formats inside the changed text become plain text. If the text changes while the model runs,
nothing is replaced. Errors go to `onError`, and the result is `false`.

A menu for one fix at a time:

```js
const quill = new Quill("#editor", {
  modules: {
    yellowmist: {
      lang: "yor_Latn",
      onFixClick: (fix, rect, quill) => showMenu(rect, {
        accept: () => quill.getModule("yellowmist").acceptFix(fix),
        ignore: () => quill.getModule("yellowmist").ignoreFix(fix),
      }),
    },
  },
});
```

## Keyboard shortcuts

| Key | When | What it does |
|---|---|---|
| Tab | ghost text is showing | accepts the suggestion |
| Escape | ghost text is showing | dismisses it |

Ghost text appears only when the caret is at the end of a line. When no ghost text shows, Tab works as usual.

## Styling

`yellowmist-quill/style.css` has light and dark styles. The classes:

| Class | On |
|---|---|
| `ym-layer` | the layer over the editor that holds the rest |
| `ym-ghost` | the grey suggestion text |
| `ym-mend` | every underlined word |
| `ym-spelling`, `ym-context`, `ym-accents` | added to `ym-mend` by kind |
| `ym-hover` | added to `ym-mend` while the mouse is over it |
| `ym-tip` | the small box that shows the fix on hover |

The underline takes the element's `color`. To change it, set `color` on `.ym-layer .ym-mend.ym-spelling` (and the
other kinds).

## Web Worker

By default the models run on the main thread. For the smoothest typing, run yellowmist in a Web Worker and pass a
`client` whose methods forward to it. The methods have the same signatures as the `yellowmist` package
([Web Worker guide](https://olaverse-labs.github.io/yellowmist/guides/web-worker/)).

## Notes

- Models download on first use (about 15–20 MB each) and are cached by the browser. A translation model is about
  36–170 MB.
- `ignoreFix` adds the word to the `yellowmist` package's ignore list, which lives in memory. Save `ignored()` and
  pass it to `ignore` when your app starts.
- Quill has no module teardown. Call `destroy()` when you remove the editor.

Apache-2.0.
