# Editor plugins

## TipTap and ProseMirror

`yellowmist-tiptap` adds on-device writing help to any TipTap or ProseMirror editor:

- **Ghost text:** the next word or phrase appears in grey at the cursor. Tab accepts, Escape dismisses.
- **Autocorrect underlines** (beta): words YellowMIST would change get a wavy underline, coloured by kind (spelling,
  a real word used wrongly, tone marks), with the fix on hover. Click handling lets you accept or ignore each one;
  `applyCorrections` accepts them all.
- **Restore punctuation:** puts back punctuation and capitals in the selection or the current paragraph.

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

editor.commands.applyCorrections();
editor.commands.restorePunctuation();
```

Plain ProseMirror (no TipTap needed):

```js
import { yellowMistPlugins, applyCorrections, restorePunctuation } from "yellowmist-tiptap/prosemirror";

const opts = { lang: "swh_Latn" };
const state = EditorState.create({ schema, plugins: [...yellowMistPlugins(opts)] });
```

| Option | Default | What it does |
|---|---|---|
| `lang` | `"eng_Latn"` | the document's language label, or a function returning it |
| `ghostText` | `true` | next-word suggestions at the cursor |
| `autocorrect` | `true` | underline words autocorrect would change (beta) |
| `eagerness` | `0.5` | how often suggestions and underlines appear, 0–1: higher shows more; a number or a function |
| `suggestDelay` / `correctDelay` | `300` / `800` | ms after typing stops before each check |
| `client` | the `yellowmist` package | where the models run; pass an object with `suggest`, `mend`, `punct` (and `check`, `ignore` for fixes one by one) that forwards to a Web Worker |
| `onError` | `console.warn` | model errors |
| `kinds` | all | which fixes to underline: `"spelling"`, `"context"` (a real word used wrongly), `"accents"`; an array or a function |
| `fallback` | `true` | `false`: ghost text only from the model, never the word-list fallback |
| `onFixClick` | none | called with `(fix, rect, view)` when an underlined word is clicked |


### Fixes one by one

Underlines are coloured by kind (`ym-spelling`, `ym-context`, `ym-accents`). `onFixClick` is called when one is
clicked, so you can show a small menu; `acceptFix` makes that fix and `ignoreFix` keeps the word as typed from now
on (the [playground](https://huggingface.co/spaces/olaverse/yellowmist-playground) does exactly this):

```js
import { YellowMist, acceptFix, ignoreFix } from "yellowmist-tiptap";

const opts = {
  lang: "yor_Latn",
  onFixClick: (fix, rect, view) => showMenu(rect, {        // fix: { from, to, before, after, kind }
    accept: () => acceptFix(view, fix),
    ignore: () => ignoreFix(view, fix, opts),
  }),
};
new Editor({ extensions: [StarterKit, YellowMist.configure(opts)] });
```

## More editors

Plugins for Lexical, Quill, CKEditor, TinyMCE, a browser extension, VS Code, Obsidian, WordPress and Office are
planned. They all build on the same JavaScript package.
