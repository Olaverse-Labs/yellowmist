// The TipTap extension: the same ProseMirror plugins plus editor commands.
import { Extension } from "@tiptap/core";
import { addCorrections, mendHas, restorePunctuation, translateSelection, yellowMistPlugins, type TranslateRequest, type YellowMistOptions } from "./core.js";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    yellowmist: {
      /** apply every underlined autocorrect suggestion */
      applyCorrections: () => ReturnType;
      /** put back punctuation and capitals in the selection or current paragraph (runs asynchronously) */
      restorePunctuation: () => ReturnType;
      /** replace the selection or current paragraph with its translation, e.g. { to: "fra_Latn" } (asynchronous) */
      translateSelection: (req: TranslateRequest) => ReturnType;
    };
  }
}

/**
 * The TipTap extension: the same ProseMirror plugins as {@link yellowMistPlugins}, plus three editor commands.
 * Configure it with {@link YellowMistOptions}; with TipTap, `lang` defaults to `"eng_Latn"`.
 *
 * Commands:
 *
 * - `editor.commands.applyCorrections()`: make every underlined fix. Returns `true` when there was at least one.
 * - `editor.commands.restorePunctuation()`: put back punctuation and capitals in the selection or current
 *   paragraph (see {@link restorePunctuation}). Runs in the background and returns `true` at once.
 * - `editor.commands.translateSelection({ to: "fra_Latn" })`: replace the selection or current paragraph with its
 *   translation (see {@link translateSelection}; takes a {@link TranslateRequest}). Runs in the background and
 *   returns `true` at once.
 *
 * The background commands report failures through `onError`, not through their return value.
 *
 * @example
 * ```js
 * import { Editor } from "@tiptap/core";
 * import StarterKit from "@tiptap/starter-kit";
 * import { YellowMist } from "yellowmist-tiptap";
 * import "yellowmist-tiptap/style.css";
 *
 * const editor = new Editor({
 *   extensions: [StarterKit, YellowMist.configure({ lang: "yor_Latn", eagerness: 0.6 })],
 * });
 * ```
 *
 * @category TipTap
 */
export const YellowMist = Extension.create<YellowMistOptions>({
  name: "yellowmist",
  addOptions() {
    return { lang: "eng_Latn", ghostText: true, autocorrect: true, eagerness: 0.5, suggestDelay: 300, correctDelay: 800 } as YellowMistOptions;
  },
  addProseMirrorPlugins() {
    return yellowMistPlugins(this.options);
  },
  addCommands() {
    return {
      applyCorrections: () => ({ state, tr, dispatch }) => (dispatch ? addCorrections(state, tr) : mendHas(state)) > 0,
      restorePunctuation: () => ({ view }) => { void restorePunctuation(view, this.options); return true; },
      translateSelection: (req: TranslateRequest) => ({ view }) => { void translateSelection(view, this.options, req); return true; },
    };
  },
});
