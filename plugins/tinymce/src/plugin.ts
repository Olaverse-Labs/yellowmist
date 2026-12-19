// The TinyMCE plugin: options, commands, toolbar buttons and menu items.
import type { Editor, TinyMCE } from "tinymce";
import { applyCorrections, optionsOf, restorePunctuation, setup, translateSelection, type TranslateRequest } from "./core.js";

/**
 * The name the plugin is registered under: put it in TinyMCE's `plugins` setting.
 *
 * @category TinyMCE
 */
export const PLUGIN_NAME = "yellowmist";

/**
 * Register the "yellowmist" plugin with TinyMCE. Call it once, before `tinymce.init`, then list "yellowmist" in
 * `plugins` and set the `yellowmist` option.
 *
 * Commands: `yellowmistApplyCorrections`, `yellowmistRestorePunctuation` and `yellowmistTranslate` (value
 * `{ to, from?, size?, allowOptIn?, pivot? }`). Toolbar buttons: `yellowmistcorrect`, `yellowmistpunctuation`,
 * `yellowmisttranslate`. Menu items of the same names.
 *
 * @param tinymce - the global TinyMCE object (`window.tinymce`, or the default export of the `tinymce` package)
 *
 * @example
 * ```js
 * import tinymce from "tinymce";
 * import { registerYellowMist } from "yellowmist-tinymce";
 * registerYellowMist(tinymce);
 * tinymce.init({ selector: "#editor", license_key: "gpl", plugins: "yellowmist", yellowmist: { lang: "yor_Latn" } });
 * ```
 *
 * @category TinyMCE
 */
export function registerYellowMist(tinymce: TinyMCE): void {
  if (tinymce.PluginManager.get(PLUGIN_NAME)) return;
  tinymce.PluginManager.add(PLUGIN_NAME, (editor: Editor) => {
    editor.options.register("yellowmist", { processor: "object", default: {} });
    setup(editor);

    editor.addCommand("yellowmistApplyCorrections", () => { applyCorrections(editor); });
    editor.addCommand("yellowmistRestorePunctuation", () => { void restorePunctuation(editor); });
    editor.addCommand("yellowmistTranslate", (_ui: boolean, value?: TranslateRequest) => { void translateSelection(editor, value as TranslateRequest); });

    const targets = () => optionsOf(editor).translateTargets ?? [];
    const translateItems = () => targets().map(t => ({
      type: "menuitem" as const, text: t.text,
      onAction: () => { editor.execCommand("yellowmistTranslate", false, { to: t.to }); },
    }));
    const ui = editor.ui.registry;
    ui.addButton("yellowmistcorrect", {
      icon: "spell-check", tooltip: "Apply corrections",
      onAction: () => { editor.execCommand("yellowmistApplyCorrections"); },
    });
    ui.addButton("yellowmistpunctuation", {
      text: "Punctuation", tooltip: "Restore punctuation",
      onAction: () => { editor.execCommand("yellowmistRestorePunctuation"); },
    });
    ui.addMenuButton("yellowmisttranslate", {
      icon: "translate", tooltip: "Translate",
      fetch: (done) => done(translateItems()),
    });
    ui.addMenuItem("yellowmistcorrect", {
      icon: "spell-check", text: "Apply corrections",
      onAction: () => { editor.execCommand("yellowmistApplyCorrections"); },
    });
    ui.addMenuItem("yellowmistpunctuation", {
      text: "Restore punctuation",
      onAction: () => { editor.execCommand("yellowmistRestorePunctuation"); },
    });
    ui.addNestedMenuItem("yellowmisttranslate", {
      icon: "translate", text: "Translate",
      getSubmenuItems: () => translateItems(),
    });

    return { getMetadata: () => ({ name: "YellowMIST", url: "https://olaverse-labs.github.io/yellowmist/editor-plugins/" }) };
  });
}
