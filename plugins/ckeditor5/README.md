# yellowmist-ckeditor5

On-device writing help for [CKEditor 5](https://ckeditor.com/ckeditor-5/), in 100+ languages, from
[YellowMIST](https://huggingface.co/olaverse): no server, and the text never leaves the user's device.

- **Ghost text:** the next word or phrase appears in grey at the caret while typing. Tab accepts, Escape dismisses.
- **Autocorrect underlines:** after a short pause, words YellowMIST would change (typos, real-word errors, missing
  tone marks and accents) get a wavy underline with the suggestion on hover. Nothing changes until you apply it.
- **Restore punctuation:** puts back punctuation and capitals in the selection or the current paragraph, in the
  language's own marks.
- **Translate:** replaces the selection or the current paragraph with its translation, each paragraph on its own
  (yellowmist 0.3.0+; [the pairs](https://olaverse-labs.github.io/yellowmist/translation/)).

It works with CKEditor 5 v43 and later, installed from the `ckeditor5` package (the new installation methods).

```bash
npm install yellowmist-ckeditor5
```

`yellowmist` is installed with it. `ckeditor5` is a peer dependency: your app already has it.

## Usage

```js
import { ClassicEditor, Essentials, Paragraph, Bold } from "ckeditor5";
import { YellowMist } from "yellowmist-ckeditor5";
import "ckeditor5/ckeditor5.css";
import "yellowmist-ckeditor5/style.css";

const editor = await ClassicEditor.create(document.querySelector("#editor"), {
  licenseKey: "GPL",              // or your commercial key
  plugins: [Essentials, Paragraph, Bold, YellowMist],
  toolbar: ["undo", "redo", "bold"],
  yellowmist: { lang: "yor_Latn" },
});

editor.execute("yellowmistApplyCorrections");                  // apply every underlined suggestion
await editor.execute("yellowmistRestorePunctuation");          // selection, or the current paragraph
await editor.execute("yellowmistTranslate", { to: "fra_Latn" });   // from the document's language
```

On CKEditor v48 and later you can also write `ClassicEditor.create({ attachTo: element, ... })`.

## Settings

Put these under `yellowmist` in the editor config.

| setting | default | what it does |
|---|---|---|
| `lang` | `"eng_Latn"` | FLORES-style label (`"yor_Latn"`, `"hin_Deva"`), or a function returning it |
| `ghostText` | `true` | next-word suggestions at the caret |
| `autocorrect` | `true` | underline words autocorrect would change |
| `eagerness` | `0.5` | how often suggestions and underlines appear, 0–1: higher shows more; a number or a function |
| `suggestDelay` | `300` | ms after typing stops before asking for a suggestion |
| `correctDelay` | `800` | ms after typing stops before checking the paragraph |
| `kinds` | all | which fixes to underline: `"spelling"`, `"context"` (a real word used wrongly), `"accents"`; an array or a function |
| `fallback` | `true` | `false`: ghost text only from the model, never the word-list fallback |
| `client` | the `yellowmist` package | where the models run: an object with `suggest`, `mend`, `punct`, and optionally `check`, `ignore` (fixes one by one) and `translate` |
| `onError` | `console.warn` | model errors (download failed, language not supported, ...) |
| `onFixClick` | none | called with `(fix, rect, editor)` when an underlined word is clicked |

The settings in use are on `editor.plugins.get("YellowMist").options`. You can change them there while the editor
runs, for example to switch `lang` or `client`.

## Commands

| command | what it does |
|---|---|
| `editor.execute("yellowmistApplyCorrections")` | makes every underlined fix, as one undo step; returns how many. Disabled when there is none |
| `editor.execute("yellowmistRestorePunctuation")` | puts back punctuation and capitals in the selection, or the current paragraph |
| `editor.execute("yellowmistTranslate", { to, from?, size?, allowOptIn?, pivot? })` | replaces the selection, or the current paragraph, with its translation |

`yellowmistRestorePunctuation` and `yellowmistTranslate` return a promise. It resolves to `true` when the text was
replaced. Each paragraph is done on its own and stays a paragraph. The whole change is one undo step. If the text
changes while the model works, nothing is replaced. Errors go to `onError`, and the promise resolves to `false`.

`yellowmistTranslate` translates from the document's language (`lang`) unless you give `from`. A custom `client`
needs a `translate(text, { from, to, ... })` method. The first translation into a language downloads its model
(about 36–170 MB).

## Keyboard shortcuts

| key | when | what it does |
|---|---|---|
| Tab | ghost text is showing | accepts the suggestion |
| Escape | ghost text is showing | dismisses it |

Ghost text appears only when the caret is at the end of a paragraph. Otherwise Tab and Escape work as usual.

## Fixes one by one

`onFixClick` is called when an underline is clicked, so you can show a small menu. `acceptFix` makes that fix.
`ignoreFix` keeps the word as typed from now on.

```js
import { YellowMist, acceptFix, ignoreFix } from "yellowmist-ckeditor5";

const editor = await ClassicEditor.create(element, {
  licenseKey: "GPL",
  plugins: [Essentials, Paragraph, YellowMist],
  yellowmist: {
    lang: "yor_Latn",
    onFixClick: (fix, rect, editor) => showMenu(rect, {     // fix: { id, before, after, kind, range }
      accept: () => acceptFix(editor, fix),
      ignore: () => ignoreFix(editor, fix),
    }),
  },
});
```

`getFixes(editor)` lists every underlined fix. `ignoreFix` adds the word to the `yellowmist` package's ignore list,
which lives in memory: save `ignored()` and pass it to `ignore` when your app starts.

## Styling

`yellowmist-ckeditor5/style.css` has light and dark styles. The classes are the same as in `yellowmist-tiptap`:

| class | on |
|---|---|
| `ym-ghost` | the grey suggestion text |
| `ym-mend` | every underlined word |
| `ym-spelling`, `ym-context`, `ym-accents` | added to `ym-mend` by kind |

Ghost text and underlines are shown only in the editing view. They are never part of `editor.getData()` and never
enter the undo history.

## Web Worker

By default the models run on the main thread, imported from `yellowmist` on first use. For the smoothest typing,
run them in a Web Worker and pass a `client` that forwards each call to it (same function signatures as the
`yellowmist` package). A client that is a class instance is used as given. A plain object is copied once when the
editor starts; its functions stay the same.

## CKEditor licence key

CKEditor 5 v44 and later needs a `licenseKey` in the editor config. Open-source projects that use CKEditor under
the GPL set `licenseKey: "GPL"`. Other projects need a key from CKEditor. This plugin is Apache-2.0; the licence key
is about CKEditor itself.

## Notes

- Models download on first use (about 15–20 MB each) and are cached by the browser.
- Restoring punctuation and translating replace inline formatting inside a changed paragraph with the formatting of
  its first character.

Apache-2.0.
