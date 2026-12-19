/**
 * YellowMIST for TipTap and ProseMirror: on-device writing help in 100+ languages.
 *
 * - **Ghost text**: a next-word / phrase suggestion at the cursor while typing. Tab accepts, Escape dismisses.
 * - **Autocorrect**: after a pause, words YellowMIST Mend would change are underlined, coloured by kind
 *   (`ym-spelling`, `ym-context`, `ym-accents`). Hovering shows the fix; `onFixClick` lets you show a menu
 *   ({@link acceptFix}, {@link ignoreFix}); {@link applyCorrections} makes them all. Nothing is changed silently
 *   while you type.
 * - **Punctuation**: {@link restorePunctuation} puts back punctuation and capitals in the selection or current
 *   paragraph.
 * - **Translation**: {@link translateSelection} replaces the selection or current paragraph with its translation.
 *
 * Two entry points:
 *
 * - `yellowmist-tiptap`: the TipTap extension {@link YellowMist} plus everything below.
 * - `yellowmist-tiptap/prosemirror`: the same without `YellowMist`, for plain ProseMirror apps; it does not need
 *   `@tiptap/core`.
 *
 * Styles: `import "yellowmist-tiptap/style.css"`.
 *
 * @example TipTap
 * ```js
 * import { YellowMist } from "yellowmist-tiptap";
 * const editor = new Editor({ extensions: [StarterKit, YellowMist.configure({ lang: "yor_Latn" })] });
 * editor.commands.applyCorrections();
 * editor.commands.restorePunctuation();
 * editor.commands.translateSelection({ to: "fra_Latn" });
 * ```
 *
 * @example ProseMirror
 * ```js
 * import { yellowMistPlugins, applyCorrections, restorePunctuation, translateSelection } from "yellowmist-tiptap/prosemirror";
 * const opts = { lang: "yor_Latn" };
 * const state = EditorState.create({ schema, plugins: [...yellowMistPlugins(opts)] });
 * applyCorrections(view);
 * await restorePunctuation(view, opts);
 * await translateSelection(view, opts, { to: "fra_Latn" });
 * ```
 *
 * @packageDocumentation
 */
// yellowmist-tiptap: the TipTap extension and the ProseMirror core. Plain ProseMirror apps can import
// "yellowmist-tiptap/prosemirror" instead, which does not need @tiptap/core.
export * from "./core.js";
export { YellowMist } from "./tiptap.js";
