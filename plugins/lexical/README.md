# yellowmist-lexical

On-device writing help for the [Lexical](https://lexical.dev) editor, in 100+ languages, from
[YellowMIST](https://huggingface.co/olaverse): no server, and the text never leaves the user's device.

- **Ghost text:** the next word or phrase appears in grey at the cursor while typing. Tab accepts, Escape dismisses.
- **Autocorrect underlines:** after a short pause, words YellowMIST would change (typos, real-word errors, missing
  tone marks and accents) get a wavy underline with the suggestion on hover. Nothing changes until you apply it.
- **Restore punctuation:** puts back punctuation and capitals in the selection or the current paragraph, in the
  language's own marks.
- **Translate:** replaces the selection or the current paragraph with its translation, each paragraph on its own
  (yellowmist 0.3.0+; [the pairs](https://olaverse-labs.github.io/yellowmist/translation/)).

Ghost text and underlines are drawn on top of the editor, not inside it. They are never part of the editor state,
so they never end up in saved JSON, exported HTML, undo history or a shared document.

```bash
npm install yellowmist-lexical
```

`yellowmist` is installed with it. `lexical` is a peer dependency: your app already has it. For the React plugin you
also need `@lexical/react` and `react`.

## Usage

```js
import { createEditor } from "lexical";
import { registerRichText } from "@lexical/rich-text";
import { registerYellowMist, applyCorrections, restorePunctuation, translateSelection } from "yellowmist-lexical";
import "yellowmist-lexical/style.css";

const editor = createEditor({ namespace: "notes", onError: console.error });
editor.setRootElement(document.querySelector("#editor"));
registerRichText(editor);
const stop = registerYellowMist(editor, { lang: "yor_Latn" });   // stop() turns it off

applyCorrections(editor);                                  // apply every underlined suggestion
await restorePunctuation(editor);                          // selection, or the current paragraph
await translateSelection(editor, undefined, { to: "fra_Latn" });   // from the document's language
```

## React

```jsx
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { RichTextPlugin } from "@lexical/react/LexicalRichTextPlugin";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { YellowMistPlugin } from "yellowmist-lexical/react";
import "yellowmist-lexical/style.css";

<LexicalComposer initialConfig={{ namespace: "notes", onError: console.error }}>
  <RichTextPlugin contentEditable={<ContentEditable />} ErrorBoundary={LexicalErrorBoundary} />
  <YellowMistPlugin lang="yor_Latn" />
</LexicalComposer>
```

Props can change at any time. Changing `ghostText` or `autocorrect` restarts the plugin. The commands below come
from `yellowmist-lexical`; inside a component, get the editor with `useLexicalComposerContext()`.

## Settings

Pass these to `registerYellowMist(editor, { ... })` or as props to `<YellowMistPlugin />`.

| Setting | Type | Default | What it does |
|---|---|---|---|
| `lang` | `string` or `() => string` | `"eng_Latn"` | the document's language label (`"yor_Latn"`, `"hin_Deva"`); a function is called on every check |
| `ghostText` | `boolean` | `true` | next-word suggestions at the cursor |
| `autocorrect` | `boolean` | `true` | underline words autocorrect would change |
| `eagerness` | `number` or `() => number` | `0.5` | how often suggestions and underlines appear, 0–1: 0.5 is each language's calibrated setting, higher shows more |
| `suggestDelay` | `number` (ms) | `300` | wait after typing stops before asking for a suggestion |
| `correctDelay` | `number` (ms) | `800` | wait after typing stops before checking the paragraph |
| `kinds` | `FixKind[]` or a function | all | which fixes to underline: `"spelling"`, `"context"` (a real word used wrongly), `"accents"` |
| `fallback` | `boolean` or a function | `true` | `false`: ghost text only from the model, never the word-list fallback |
| `client` | `YellowMistClient` | the `yellowmist` package | where the models run: an object with `suggest`, `mend`, `punct`, and optionally `check`, `ignore` (fixes one by one) and `translate` |
| `onError` | `(e) => void` | `console.warn` | model errors (download failed, language not supported, ...) |
| `onFixClick` | `(fix, rect, editor) => void` | none | called when an underlined word is clicked, with the fix and where it is on screen |

## Commands

| Function | What it does |
|---|---|
| `applyCorrections(editor)` | makes every underlined fix; returns how many |
| `acceptFix(editor, fix)` | makes one fix (from `onFixClick` or `getFixes`) |
| `ignoreFix(editor, fix, opts?)` | keeps the word as typed from now on and removes its underlines |
| `restorePunctuation(editor, opts?)` | puts back punctuation and capitals in the selection, or the current paragraph |
| `translateSelection(editor, opts?, { to, from?, size?, allowOptIn?, pivot? })` | replaces the selection, or the current paragraph, with its translation |
| `getFixes(editor)`, `mendHas(editor)` | the underlined fixes, and how many there are |

`opts` defaults to the settings given to `registerYellowMist`. `restorePunctuation` and `translateSelection` return a
promise of `true` when the text changed. Each paragraph is done on its own. If the text changes while the model runs,
nothing is replaced. Errors, such as a client without `translate`, go to `onError`.

The same actions are also Lexical commands, handled while YellowMIST is registered:

```js
import { APPLY_CORRECTIONS_COMMAND, RESTORE_PUNCTUATION_COMMAND, TRANSLATE_SELECTION_COMMAND } from "yellowmist-lexical";

editor.dispatchCommand(APPLY_CORRECTIONS_COMMAND, undefined);
editor.dispatchCommand(RESTORE_PUNCTUATION_COMMAND, undefined);
editor.dispatchCommand(TRANSLATE_SELECTION_COMMAND, { to: "fra_Latn" });
```

## Keyboard shortcuts

| Key | When | What it does |
|---|---|---|
| Tab | ghost text is showing | accepts the suggestion |
| Escape | ghost text is showing | dismisses it |

Ghost text appears only when the cursor is at the end of a paragraph. Otherwise Tab and Escape work as usual.

## Fixes one by one

`onFixClick` is called when an underline is clicked, so you can show a small menu:

```js
const opts = {
  lang: "yor_Latn",
  onFixClick: (fix, rect, editor) => showMenu(rect, {        // fix: { key, from, to, before, after, kind }
    accept: () => acceptFix(editor, fix),
    ignore: () => ignoreFix(editor, fix),
  }),
};
registerYellowMist(editor, opts);
```

`ignoreFix` adds the word to the `yellowmist` package's ignore list, which lives in memory: save `ignored()` and pass
it to `ignore` when your app starts.

## Styling

`yellowmist-lexical/style.css` has light and dark styles. The classes:

| Class | On |
|---|---|
| `ym-layer` | the overlay that holds ghost text and underlines (added to `document.body`) |
| `ym-ghost` | the grey suggestion text |
| `ym-mend` | every underlined word |
| `ym-spelling`, `ym-context`, `ym-accents` | added to `ym-mend` by kind |

The overlay copies the editor's font, so ghost text and underlines line up with the text. It follows scrolling and
resizing. If your editor sits in a dialog with a `z-index`, give `.ym-layer` a higher one.

## Web Worker

By default the models run on the main thread. For the smoothest typing, run the `yellowmist` package in a Web Worker
and pass a `client` with the same functions (`suggest`, `mend`, `punct`, `check`, `ignore`, `translate`) that
forward to it. See the [Web Worker guide](https://olaverse-labs.github.io/yellowmist/guides/web-worker/).

## Notes

- Models download on first use (about 15–20 MB each; 36–170 MB for a translation model) and are cached by the
  browser.
- A replaced range keeps the formatting of its first character.
- Ghost text does not wrap: a long suggestion at the right edge can run past the editor.

## Tests

`npm run test:e2e` runs the browser tests (Playwright, headless Chromium). It needs
`npx playwright install --with-deps chromium` first, and `npm install && npm run build` in `../../js`. The last case
downloads real models from Hugging Face; set `SKIP_REAL=1` to skip it.

Apache-2.0.
