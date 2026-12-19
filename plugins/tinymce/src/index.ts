/**
 * yellowmist-tinymce: on-device writing help for TinyMCE in 100+ languages (ghost text, autocorrect underlines,
 * punctuation restore, translation), from YellowMIST.
 *
 * ```js
 * import tinymce from "tinymce";
 * import { registerYellowMist } from "yellowmist-tinymce";
 * registerYellowMist(tinymce);
 * tinymce.init({ selector: "#editor", license_key: "gpl", plugins: "yellowmist", yellowmist: { lang: "yor_Latn" } });
 * ```
 *
 * @packageDocumentation
 */
export { registerYellowMist, PLUGIN_NAME } from "./plugin.js";
export {
  acceptFix, applyCorrections, defaultOptions, ignoreFix, listFixes, mendHas, optionsOf, restorePunctuation, translateSelection,
  type EditorFix, type FixKind, type FixRect, type TranslateRequest, type TranslateTarget, type YellowMistClient, type YellowMistOptions,
} from "./core.js";
export { yellowMistContentCss } from "./style.js";
