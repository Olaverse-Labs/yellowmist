# Editor plugins

YellowMIST has plugins for [TipTap and ProseMirror](#tiptap-and-prosemirror), [Lexical](#lexical),
[Quill](#quill), [CKEditor 5](#ckeditor-5) and [TinyMCE](#tinymce). Each gives ghost text, autocorrect underlines,
punctuation restore and translation, with the same settings and the models on the device. For smooth typing, run
the models in a [Web Worker](guides/web-worker.md) and pass a `client`.

## TipTap and ProseMirror

`yellowmist-tiptap` adds on-device writing help to any TipTap or ProseMirror editor:

- **Ghost text:** the next word or phrase appears in grey at the cursor. Tab accepts, Escape dismisses.
- **Autocorrect underlines**: words YellowMIST would change get a wavy underline, coloured by kind (spelling,
  a real word used wrongly, tone marks), with the fix on hover. Click handling lets you accept or ignore each one;
  `applyCorrections` accepts them all.
- **Restore punctuation:** puts back punctuation and capitals in the selection or the current paragraph.
- **Translate:** replaces the selection or the current paragraph with its translation, each paragraph on its own
  ([Translation](translation.md) lists the pairs).

The full list of exports and types is in the [plugin API reference](api/tiptap/index.md).

### Install

```bash
npm install yellowmist-tiptap
```

`yellowmist` is installed with it. `@tiptap/core`, `prosemirror-state` and `prosemirror-view` are peer
dependencies: your editor already has them.

### Usage

```js
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { YellowMist } from "yellowmist-tiptap";
import "yellowmist-tiptap/style.css";

const editor = new Editor({
  element: document.querySelector("#editor"),
  extensions: [StarterKit, YellowMist.configure({ lang: "yor_Latn" })],
});
```

By default the models run on the main thread. For smooth typing, run them in a Web Worker and pass a `client`
([Web Worker guide](guides/web-worker.md)).

### Settings

Pass these to `YellowMist.configure({ ... })` (or to `yellowMistPlugins(...)` in plain ProseMirror).

| Setting | Type | Default | What it does |
|---|---|---|---|
| `lang` | `string` or `() => string` | `"eng_Latn"` | the document's language label; a function is called on every check, so it can follow the user's choice |
| `ghostText` | `boolean` | `true` | next-word suggestions at the cursor |
| `autocorrect` | `boolean` | `true` | underline words autocorrect would change |
| `eagerness` | `number` or `() => number` | `0.5` | how often suggestions and underlines appear, 0–1: 0.5 is each language's calibrated setting, higher shows more |
| `suggestDelay` | `number` (ms) | `300` | wait after typing stops before asking for a suggestion |
| `correctDelay` | `number` (ms) | `800` | wait after typing stops before checking the paragraph |
| `kinds` | `FixKind[]` or a function | all | which fixes to underline: `"spelling"`, `"context"` (a real word used wrongly), `"accents"` |
| `fallback` | `boolean` or a function | `true` | `false`: ghost text only from the model, never the word-list fallback |
| `client` | `YellowMistClient` | the `yellowmist` package | where the models run: an object with `suggest`, `mend`, `punct`, and optionally `check`, `ignore` (fixes one by one) and `translate` |
| `onError` | `(e) => void` | `console.warn` | model errors (download failed, language not supported, ...) |
| `onFixClick` | `(fix, rect, view) => void` | none | called when an underlined word is clicked, with the fix and where it is on screen |

### Commands

| Command | What it does |
|---|---|
| `editor.commands.applyCorrections()` | makes every underlined fix; returns `false` when there is none |
| `editor.commands.restorePunctuation()` | puts back punctuation and capitals in the selection, or the current paragraph when nothing is selected |
| `editor.commands.translateSelection({ to, from?, size?, allowOptIn?, pivot? })` | replaces the selection, or the current paragraph, with its translation |

```js
editor.commands.applyCorrections();
editor.commands.restorePunctuation();
editor.commands.translateSelection({ to: "fra_Latn" });   // from the document's language
```

`restorePunctuation` and `translateSelection` return `true` at once and change the text when the model answers. If
the text changes in the meantime, nothing is replaced.

### Keyboard shortcuts

| Key | When | What it does |
|---|---|---|
| Tab | ghost text is showing | accepts the suggestion |
| Escape | ghost text is showing | dismisses it |

Ghost text appears only when the cursor is at the end of a line; otherwise Tab works as usual.

### Storage

The extension keeps no editor storage. `ignoreFix` adds the word to the `yellowmist` package's ignore list, which
lives in memory: save `ignored()` and pass it to `ignore` when your app starts (see [Autocorrect](autocorrect.md)).

### Styling

`yellowmist-tiptap/style.css` has light and dark styles. The classes:

| Class | On |
|---|---|
| `ym-ghost` | the grey suggestion text |
| `ym-mend` | every underlined word |
| `ym-spelling`, `ym-context`, `ym-accents` | added to `ym-mend` by kind |

### Translating

`translateSelection({ to, from?, size?, allowOptIn?, pivot? })` translates from the document's language (the `lang`
setting) unless `from` is given. Each paragraph in the selection is translated on its own and stays a paragraph;
inline formatting inside a translated paragraph becomes plain text. A custom `client` needs a
`translate(text, { from, to, ... })` method (the `yellowmist` package's `translate`). The first translation into a
language downloads its model (about 36–170 MB).

### Fixes one by one

`onFixClick` is called when an underline is clicked, so you can show a small menu; `acceptFix` makes that fix and
`ignoreFix` keeps the word as typed from now on (the
[playground](https://huggingface.co/spaces/olaverse/yellowmist-playground) does exactly this):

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

### Plain ProseMirror

No TipTap needed. The same settings go to `yellowMistPlugins`, and each command is a function that takes the view:

```js
import { EditorState } from "prosemirror-state";
import { yellowMistPlugins, applyCorrections, restorePunctuation, translateSelection } from "yellowmist-tiptap/prosemirror";

const opts = { lang: "swh_Latn" };
const state = EditorState.create({ schema, plugins: [...yellowMistPlugins(opts)] });

applyCorrections(view);                              // how many fixes were made
await restorePunctuation(view, opts);                // true when the text was changed
await translateSelection(view, opts, { to: "eng_Latn" });
```

## Lexical

`yellowmist-lexical` works with plain Lexical and with `@lexical/react`. Ghost text and underlines are drawn in a
layer over the editor, so they never enter the editor state, its JSON or HTML export, or undo history.

```bash
npm install yellowmist-lexical
```

```js
import { registerYellowMist, applyCorrections, restorePunctuation, translateSelection } from "yellowmist-lexical";
import "yellowmist-lexical/style.css";

const stop = registerYellowMist(editor, { lang: "yor_Latn" });   // stop() turns it off

applyCorrections(editor);
await restorePunctuation(editor);
await translateSelection(editor, undefined, { to: "fra_Latn" });
```

```jsx
import { YellowMistPlugin } from "yellowmist-lexical/react";

<LexicalComposer initialConfig={config}>
  <RichTextPlugin contentEditable={<ContentEditable />} ErrorBoundary={LexicalErrorBoundary} />
  <YellowMistPlugin lang="yor_Latn" />
</LexicalComposer>
```

The settings are the same as for TipTap. The commands `APPLY_CORRECTIONS_COMMAND`, `RESTORE_PUNCTUATION_COMMAND` and
`TRANSLATE_SELECTION_COMMAND` can also be dispatched. Full list: [Lexical plugin API](api/lexical/index.md).

## Quill

`yellowmist-quill` is a Quill 2 module. Ghost text and underlines are drawn in a layer over the editor, so the Delta
(`getContents()`) never contains them.

```bash
npm install yellowmist-quill
```

```js
import Quill from "quill";
import { YellowMist } from "yellowmist-quill";
import "yellowmist-quill/style.css";

Quill.register("modules/yellowmist", YellowMist);
const quill = new Quill("#editor", { theme: "snow", modules: { yellowmist: { lang: "yor_Latn" } } });

const ym = quill.getModule("yellowmist");
ym.applyCorrections();
await ym.restorePunctuation();
await ym.translateSelection({ to: "fra_Latn" });
```

The settings are the same as for TipTap, under `modules.yellowmist`. Full list:
[Quill plugin API](api/quill/index.md).

## CKEditor 5

`yellowmist-ckeditor5` is a CKEditor 5 plugin (v43 and later). Ghost text and underlines are editing-view markers,
so `getData()` never contains them, and they never enter undo history.

```bash
npm install yellowmist-ckeditor5
```

```js
import { ClassicEditor, Essentials, Paragraph } from "ckeditor5";
import { YellowMist } from "yellowmist-ckeditor5";
import "yellowmist-ckeditor5/style.css";

const editor = await ClassicEditor.create(document.querySelector("#editor"), {
  licenseKey: "GPL",              // or your CKEditor commercial key
  plugins: [Essentials, Paragraph, YellowMist],
  yellowmist: { lang: "yor_Latn" },
});

editor.execute("yellowmistApplyCorrections");
await editor.execute("yellowmistRestorePunctuation");
await editor.execute("yellowmistTranslate", { to: "fra_Latn" });
```

Each command's change is one undo step. Full list: [CKEditor 5 plugin API](api/ckeditor5/index.md).

## TinyMCE

`yellowmist-tinymce` is a TinyMCE 7 plugin, with commands, toolbar buttons and menu items. Ghost text and
underlines are marked as TinyMCE "bogus" elements, so `getContent()` and undo levels never contain them.

```bash
npm install yellowmist-tinymce
```

```js
import tinymce from "tinymce";
import { registerYellowMist } from "yellowmist-tinymce";

registerYellowMist(tinymce);   // once, before tinymce.init

tinymce.init({
  selector: "#editor",
  license_key: "gpl",           // or your TinyMCE licence key
  plugins: "yellowmist",
  toolbar: "undo redo | yellowmistcorrect yellowmistpunctuation yellowmisttranslate",
  yellowmist: { lang: "yor_Latn" },
});

tinymce.activeEditor.execCommand("yellowmistTranslate", false, { to: "fra_Latn" });
```

TinyMCE's content is in an iframe: the plugin adds its styles there, and your `content_css` / `content_style` can
override them. Full list: [TinyMCE plugin API](api/tinymce/index.md).

## More editors

A browser extension and plugins for VS Code, Obsidian, WordPress and Office are planned. They all build on the same
JavaScript package.
