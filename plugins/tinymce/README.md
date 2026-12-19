# yellowmist-tinymce

On-device writing help for [TinyMCE](https://www.tiny.cloud/) 7, in 100+ languages, from
[YellowMIST](https://huggingface.co/olaverse): no server, and the text never leaves the user's device.

- **Ghost text:** the next word or phrase appears in grey at the caret while typing. Tab accepts, Escape dismisses.
- **Autocorrect underlines:** after a short pause, words YellowMIST would change (typos, real-word errors, missing
  tone marks and accents) get a wavy underline with the suggestion on hover. Nothing changes until you apply it.
- **Restore punctuation:** puts back punctuation and capitals in the selection or the current block, in the
  language's own marks.
- **Translate:** replaces the selection or the current block with its translation, each block on its own
  (yellowmist 0.3.0+; [the pairs](https://olaverse-labs.github.io/yellowmist/translation/)).

Ghost text and underlines are never saved: `editor.getContent()` and the undo history do not contain them.

```bash
npm install yellowmist-tinymce tinymce
```

## Usage

```js
import tinymce from "tinymce";
import "tinymce/models/dom";
import "tinymce/themes/silver";
import "tinymce/icons/default";
import { registerYellowMist } from "yellowmist-tinymce";

registerYellowMist(tinymce);   // once, before tinymce.init

tinymce.init({
  selector: "#editor",
  license_key: "gpl",
  plugins: "yellowmist",
  toolbar: "undo redo | yellowmistcorrect yellowmistpunctuation yellowmisttranslate",
  yellowmist: { lang: "yor_Latn" },
});
```

With TinyMCE from a `<script>` tag, pass the global: `registerYellowMist(window.tinymce)`.

The same features as functions (each takes the editor):

```js
import { applyCorrections, restorePunctuation, translateSelection } from "yellowmist-tinymce";
const editor = tinymce.get("editor");
applyCorrections(editor);                                // how many fixes were made
await restorePunctuation(editor);                        // true when the text was changed
await translateSelection(editor, { to: "fra_Latn" });    // from the document's language
```

## Options

Set them in the `yellowmist` option of `tinymce.init`.

| option | default | what it does |
|---|---|---|
| `lang` | `"eng_Latn"` | FLORES-style label (`"yor_Latn"`, `"hin_Deva"`), or a function returning it |
| `ghostText` | `true` | next-word suggestions at the caret |
| `autocorrect` | `true` | underline words autocorrect would change |
| `eagerness` | `0.5` | how often suggestions and underlines appear, 0–1: higher shows more; a number or a function |
| `suggestDelay` | `300` | ms after typing stops before asking for a suggestion |
| `correctDelay` | `800` | ms after typing stops before checking the block |
| `client` | the `yellowmist` package | where the models run: an object with `suggest`, `mend`, `punct`, and optionally `check`, `ignore` (fixes one by one) and `translate` |
| `onError` | `console.warn` | model errors (download failed, language not supported) |
| `kinds` | all | which fixes to underline: `"spelling"`, `"context"` (a real word used wrongly), `"accents"`; an array or a function |
| `fallback` | `true` | `false`: ghost text only from the model, never the word-list fallback |
| `onFixClick` | none | called with `(fix, rect, editor)` when an underlined word is clicked; `rect` is in the page's coordinates; use `acceptFix(editor, fix)` and `ignoreFix(editor, fix)` |
| `translateTargets` | English, French | the languages in the translate button and menu: `[{ text: "Swahili", to: "swh_Latn" }, ...]` |

## Commands

| Command | What it does |
|---|---|
| `editor.execCommand("yellowmistApplyCorrections")` | makes every underlined fix, as one undo level |
| `editor.execCommand("yellowmistRestorePunctuation")` | puts back punctuation and capitals in the selection, or the current block |
| `editor.execCommand("yellowmistTranslate", false, { to, from?, size?, allowOptIn?, pivot? })` | replaces the selection, or the current block, with its translation |

`yellowmistRestorePunctuation` and `yellowmistTranslate` return at once and change the text when the model answers.
If the content changes in the meantime, nothing is replaced. Errors go to `onError`. One undo reverts the change.

Toolbar buttons: `yellowmistcorrect`, `yellowmistpunctuation`, `yellowmisttranslate` (a menu of
`translateTargets`). Menu items of the same names; `yellowmisttranslate` is a submenu.

## Keyboard shortcuts

| Key | When | What it does |
|---|---|---|
| Tab | ghost text is showing | accepts the suggestion |
| Escape | ghost text is showing | dismisses it |

Ghost text appears only when the caret is at the end of a block; otherwise Tab works as usual.

## Fixes one by one

```js
import { registerYellowMist, acceptFix, ignoreFix } from "yellowmist-tinymce";

tinymce.init({
  selector: "#editor", license_key: "gpl", plugins: "yellowmist",
  yellowmist: {
    lang: "yor_Latn",
    onFixClick: (fix, rect, editor) => showMenu(rect, {   // fix: { id, block, from, to, before, after, kind }
      accept: () => acceptFix(editor, fix),
      ignore: () => ignoreFix(editor, fix),
    }),
  },
});
```

`listFixes(editor)` returns every underlined fix. `ignoreFix` adds the word to the `yellowmist` package's ignore
list, which lives in memory: save `ignored()` and pass it to `ignore` when your app starts.

## Styling

TinyMCE shows the text in an iframe, so page styles do not reach it. The plugin adds its default styles to the
editor's content area. To change them, use TinyMCE's `content_css` or `content_style`, which load after the
defaults:

```js
import { yellowMistContentCss } from "yellowmist-tinymce";

tinymce.init({
  // a stylesheet URL: copy node_modules/yellowmist-tinymce/style.css next to your app and edit it
  content_css: "default,/css/yellowmist.css",
  // or a string
  content_style: ".ym-ghost { color: #999 } .ym-mend.ym-spelling { text-decoration-color: orange }",
});
```

`yellowMistContentCss` is the same CSS as `style.css`, as a string.

| Class | On |
|---|---|
| `ym-ghost` | the grey suggestion text |
| `ym-mend` | every underlined word |
| `ym-spelling`, `ym-context`, `ym-accents` | added to `ym-mend` by kind |

## Web Worker

By default the models run on the main thread. For the smoothest typing, run yellowmist in a Web Worker and pass a
`client` whose `suggest`, `mend`, `punct`, `check`, `ignore` and `translate` forward to it (same signatures as the
`yellowmist` package; see the
[Web Worker guide](https://olaverse-labs.github.io/yellowmist/guides/web-worker/)).

## Notes

- Models download on first use (about 15–20 MB each; translation models 36–170 MB) and are cached by the browser.
- Restoring punctuation and translating replace inline formatting inside the changed text with plain text.
- TinyMCE itself is GPL-2.0-or-later when self-hosted with `license_key: "gpl"`. Use that key only if your project
  meets the GPL; otherwise get a commercial licence key from Tiny. This plugin is Apache-2.0.

## Test

The end-to-end test runs TinyMCE in headless Chromium with Playwright:

```bash
(cd ../../js && npm install && npm run build)
npm install
npx playwright install --with-deps chromium
npm run test:e2e        # YM_SKIP_REAL=1 skips the real-model case; HF_TOKEN is passed on if set
```

Apache-2.0.
