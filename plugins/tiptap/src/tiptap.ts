// The TipTap extension: the same ProseMirror plugins plus editor commands.
import { Extension } from "@tiptap/core";
import { applyCorrections, restorePunctuation, yellowMistPlugins, type YellowMistOptions } from "./core.js";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    yellowmist: {
      /** apply every underlined autocorrect suggestion */
      applyCorrections: () => ReturnType;
      /** put back punctuation and capitals in the selection or current paragraph (runs asynchronously) */
      restorePunctuation: () => ReturnType;
    };
  }
}

export const YellowMist = Extension.create<YellowMistOptions>({
  name: "yellowmist",
  addOptions() {
    return { lang: "eng_Latn", ghostText: true, autocorrect: false, suggestDelay: 300, correctDelay: 800 } as YellowMistOptions;
  },
  addProseMirrorPlugins() {
    return yellowMistPlugins(this.options);
  },
  addCommands() {
    return {
      applyCorrections: () => ({ view }) => applyCorrections(view) > 0,
      restorePunctuation: () => ({ view }) => { void restorePunctuation(view, this.options); return true; },
    };
  },
});
