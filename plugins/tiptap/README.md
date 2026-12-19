# yellowmist-tiptap

On-device writing help for [TipTap](https://tiptap.dev) and ProseMirror editors, in 100+ languages, from
[YellowMIST](https://huggingface.co/olaverse): no server, and the text never leaves the user's device.

- **Ghost text:** the next word or phrase appears in grey at the cursor while typing. Tab accepts, Escape dismisses.
- **Autocorrect underlines:** after a short pause, words YellowMIST would change (typos, real-word errors, missing
  tone marks and accents) get a wavy underline with the suggestion on hover. Nothing changes until you apply it.
- **Restore punctuation:** puts back punctuation and capitals in the selection or the current paragraph, in the
  language's own marks.
- **Translate:** replaces the selection or the current paragraph with its translation, each paragraph on its own
  (yellowmist 0.3.0+; [the pairs](https://olaverse-labs.github.io/yellowmist/translation/)).

```bash
npm install yellowmist-tiptap
```

```js
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { YellowMist } from "yellowmist-tiptap";
import "yellowmist-tiptap/style.css";

const editor = new Editor({
  element: document.querySelector("#editor"),
  extensions: [StarterKit, YellowMist.configure({ lang: "yor_Latn" })],
});

editor.commands.applyCorrections();     // apply every underlined suggestion
editor.commands.restorePunctuation();   // selection, or the current paragraph
editor.commands.translateSelection({ to: "fra_Latn" });   // from the document's language; also from, size, allowOptIn
```

Plain ProseMirror (no TipTap needed):

```js
import { yellowMistPlugins, applyCorrections, restorePunctuation, translateSelection } from "yellowmist-tiptap/prosemirror";
const opts = { lang: "swh_Latn" };
const state = EditorState.create({ schema, plugins: [...yellowMistPlugins(opts)] });
applyCorrections(view);
await restorePunctuation(view, opts);
await translateSelection(view, opts, { to: "eng_Latn" });
```

## Options

| option | default | what it does |
|---|---|---|
| `lang` | `"eng_Latn"` | FLORES-style label (`"yor_Latn"`, `"hin_Deva"`), or a function returning it |
| `ghostText` | `true` | next-word suggestions at the cursor |
| `autocorrect` | `true` | underline words autocorrect would change |
| `eagerness` | `0.5` | how often suggestions and underlines appear, 0–1: higher shows more; a number or a function |
| `suggestDelay` | `300` | ms after typing stops before asking for a suggestion |
| `correctDelay` | `800` | ms after typing stops before checking the paragraph |
| `client` | the `yellowmist` package | where the models run: pass an object with `suggest`, `mend`, `punct` (and `check`, `ignore` for fixes one by one) that forwards to a Web Worker for the smoothest typing |
| `onError` | `console.warn` | model errors (download failed, language not supported) |
| `kinds` | all | which fixes to underline: `"spelling"`, `"context"` (a real word used wrongly), `"accents"`; an array or a function |
| `fallback` | `true` | `false`: ghost text only from the model, never the word-list fallback |
| `onFixClick` | none | called with `(fix, rect, view)` when an underlined word is clicked; use `acceptFix(view, fix)` and `ignoreFix(view, fix, opts)` |

## Notes

- Models download on first use (about 15–20 MB each) and are cached by the browser.
- Restoring punctuation replaces inline formatting inside the changed range with plain text.

Apache-2.0.
