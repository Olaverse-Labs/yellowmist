/**
 * yellowmist-ckeditor5: on-device writing help for CKEditor 5 (v43 and later), from YellowMIST.
 *
 * Add {@link YellowMist} to `plugins` and set the `yellowmist` editor setting ({@link YellowMistConfig}).
 *
 * @packageDocumentation
 */
import type { Editor } from "ckeditor5";
import { YellowMist } from "./yellowmist.js";
import type { YellowMistApplyCorrectionsCommand, YellowMistRestorePunctuationCommand, YellowMistTranslateCommand } from "./commands.js";
import type { EditorFix, TranslateRequest, YellowMistConfig } from "./types.js";

export { YellowMist } from "./yellowmist.js";
export { YellowMistApplyCorrectionsCommand, YellowMistRestorePunctuationCommand, YellowMistTranslateCommand } from "./commands.js";
export type { EditorFix, EditorModelRange, FixKind, FixRect, TranslateRequest, YellowMistClient, YellowMistConfig, YellowMistOptions } from "./types.js";

declare module "@ckeditor/ckeditor5-core" {
  interface EditorConfig {
    /** YellowMIST settings (yellowmist-ckeditor5). */
    yellowmist?: YellowMistConfig;
  }
  interface PluginsMap {
    [YellowMist.pluginName]: YellowMist;
  }
  interface CommandsMap {
    yellowmistApplyCorrections: YellowMistApplyCorrectionsCommand;
    yellowmistRestorePunctuation: YellowMistRestorePunctuationCommand;
    yellowmistTranslate: YellowMistTranslateCommand;
  }
}

const ym = (editor: Editor): YellowMist => editor.plugins.get("YellowMist") as YellowMist;

/**
 * Every underlined autocorrect fix in the editor, in document order.
 *
 * @category Functions
 */
export function getFixes(editor: Editor): EditorFix[] { return ym(editor).fixes(); }

/**
 * Make one underlined fix (e.g. from `onFixClick`), as one undo step. Returns `false` when the underline is gone
 * or the word changed since.
 *
 * @category Functions
 */
export function acceptFix(editor: Editor, fix: EditorFix): boolean { return ym(editor).acceptFix(fix); }

/**
 * Keep this word as typed from now on (the client's `ignore()`) and remove its underlines.
 *
 * @category Functions
 */
export function ignoreFix(editor: Editor, fix: EditorFix): Promise<void> { return ym(editor).ignoreFix(fix); }

/**
 * Apply every underlined fix, as one undo step. Returns how many words changed. The same as
 * `editor.execute("yellowmistApplyCorrections")`.
 *
 * @category Functions
 */
export function applyCorrections(editor: Editor): number { return ym(editor).applyCorrections(); }

/**
 * Put back punctuation and capitals in the selection or the current paragraph. Resolves to `true` when the text
 * changed. The same as `editor.execute("yellowmistRestorePunctuation")`.
 *
 * @category Functions
 */
export function restorePunctuation(editor: Editor): Promise<boolean> { return ym(editor).restorePunctuation(); }

/**
 * Replace the selection or the current paragraph with its translation. Resolves to `true` when the text was
 * replaced. The same as `editor.execute("yellowmistTranslate", req)`.
 *
 * @category Functions
 */
export function translateSelection(editor: Editor, req: TranslateRequest): Promise<boolean> { return ym(editor).translateSelection(req); }
