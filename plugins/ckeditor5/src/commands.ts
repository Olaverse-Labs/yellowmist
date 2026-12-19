// The editor commands. Each one calls the YellowMist plugin, which holds the state.
import { Command } from "ckeditor5";
import type { YellowMist } from "./yellowmist.js";
import type { TranslateRequest } from "./types.js";

const plugin = (c: Command): YellowMist => c.editor.plugins.get("YellowMist") as YellowMist;

/**
 * `editor.execute("yellowmistApplyCorrections")`: makes every underlined autocorrect fix, as one undo step.
 * Returns how many words changed. Disabled while no word is underlined.
 *
 * @category Commands
 */
export class YellowMistApplyCorrectionsCommand extends Command {
  /** @internal */
  override refresh(): void {
    this.isEnabled = plugin(this).fixCount() > 0;
  }

  /** Apply every underlined fix. Returns how many words changed. */
  override execute(): number {
    return plugin(this).applyCorrections();
  }
}

/**
 * `editor.execute("yellowmistRestorePunctuation")`: puts back punctuation and capitals in the selection, or in the
 * current paragraph when nothing is selected. Returns a promise: `true` when the text was changed.
 *
 * @category Commands
 */
export class YellowMistRestorePunctuationCommand extends Command {
  /** Restore punctuation. Resolves to `true` when the text was changed. */
  override execute(): Promise<boolean> {
    return plugin(this).restorePunctuation();
  }
}

/**
 * `editor.execute("yellowmistTranslate", { to: "fra_Latn" })`: replaces the selection, or the current paragraph,
 * with its translation. Returns a promise: `true` when the text was replaced.
 *
 * @category Commands
 */
export class YellowMistTranslateCommand extends Command {
  /** Translate. Resolves to `true` when the text was replaced. */
  override execute(req: TranslateRequest): Promise<boolean> {
    return plugin(this).translateSelection(req);
  }
}
