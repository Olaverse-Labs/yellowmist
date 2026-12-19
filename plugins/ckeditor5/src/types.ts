// Public types of yellowmist-ckeditor5. Model types are derived from `Editor` so they work with every ckeditor5
// release from v43 on (newer releases renamed the engine classes, e.g. Range became ModelRange).
import type { Editor } from "ckeditor5";

/**
 * A model range of the editor (CKEditor's `ModelRange`, called `Range` before v46).
 *
 * @category Types
 */
export type EditorModelRange = ReturnType<Editor["model"]["createRange"]>;

/**
 * The kind of an autocorrect fix: a typo, a real word used wrongly, or missing tone marks and accents.
 *
 * @category Types
 */
export type FixKind = "spelling" | "context" | "accents";

/**
 * One underlined autocorrect fix.
 *
 * @category Types
 */
export interface EditorFix {
  /** the name of the model marker that holds the underline, e.g. `"yellowmist-fix:3"` */
  id: string;
  /** the word as it is in the text */
  before: string;
  /** what YellowMIST would change it to */
  after: string;
  /** what kind of fix it is; missing when the client has no `check()` */
  kind?: FixKind;
  /** where the word is in the model, when the fix was read */
  range: EditorModelRange;
}

/**
 * What `yellowmistTranslate` translates into, and how (the yellowmist translate options).
 *
 * @category Types
 */
export interface TranslateRequest {
  /** the language to translate into, e.g. `"fra_Latn"` */
  to: string;
  /** the text's language; default the document's (the `lang` setting) */
  from?: string;
  /** `"auto"` (default), `"standard"` or `"mini"` (smaller, faster) */
  size?: "auto" | "standard" | "mini";
  /** also use opt-in models (low quality, or unclear training-data licence) */
  allowOptIn?: boolean;
  /** with no model for the pair, go through English (default true) */
  pivot?: boolean;
}

/**
 * Where the models run. The `yellowmist` package has these functions; a Web Worker wrapper can forward them.
 *
 * @category Types
 */
export interface YellowMistClient {
  /** the next word or phrase after `text` */
  suggest(text: string, lang: string, opts?: { eagerness?: number; fallback?: boolean }): Promise<{ text: string; source: string; score: number }>;
  /** the whole text as autocorrect would write it */
  mend(text: string, lang: string, opts?: { eagerness?: number }): Promise<{ text: string; suggestion: string; mode: string }>;
  /** the text with punctuation and capitals put back */
  punct(text: string, lang: string): Promise<string>;
  /** positioned fixes (yellowmist 0.1.24+); used for the underlines when present */
  check?(text: string, lang: string, opts?: { eagerness?: number; kinds?: FixKind[] }): Promise<{ start: number; end: number; before: string; after: string; kind: FixKind }[]>;
  /** keep a word as typed from now on (yellowmist 0.1.24+) */
  ignore?(word: string, lang?: string): unknown;
  /** translation (yellowmist 0.3.0+); used by the `yellowmistTranslate` command */
  translate?(text: string, opts: TranslateRequest & { from: string }): Promise<string>;
}

/**
 * Where an underlined word is on screen (viewport coordinates, like `getBoundingClientRect()`).
 *
 * @category Types
 */
export interface FixRect { left: number; right: number; top: number; bottom: number }

/**
 * The `yellowmist` editor setting.
 *
 * @category Types
 */
export interface YellowMistConfig {
  /** FLORES-style language label of the document, e.g. `"yor_Latn"`, or a function returning it per call.
   * Default `"eng_Latn"`. */
  lang?: string | (() => string);
  /** where the models run; default: the yellowmist package on the main thread (imported on first use).
   * The object is used as given, not copied. */
  client?: YellowMistClient;
  /** next-word suggestions at the caret (default true) */
  ghostText?: boolean;
  /** underline words autocorrect would change (default true) */
  autocorrect?: boolean;
  /** how often suggestions and underlines appear, 0-1: 0.5 = each language's calibrated setting, higher = more,
   * lower = fewer; a number or a function returning it per call (default 0.5) */
  eagerness?: number | (() => number);
  /** ms after typing stops before asking for a suggestion (default 300) */
  suggestDelay?: number;
  /** ms after typing stops before checking the paragraph (default 800) */
  correctDelay?: number;
  /** which autocorrect fixes to underline (default all): `"spelling"`, `"context"`, `"accents"` */
  kinds?: FixKind[] | (() => FixKind[]);
  /** the word-list fallback for ghost text (default true) */
  fallback?: boolean | (() => boolean);
  /** called with any model error (download failed, unsupported language...); default `console.warn` */
  onError?: (e: unknown) => void;
  /** called when an underlined word is clicked, with the fix and where it is on screen (e.g. to show a menu with
   * `acceptFix` / `ignoreFix`) */
  onFixClick?: (fix: EditorFix, rect: FixRect, editor: Editor) => void;
}

/**
 * The same as {@link YellowMistConfig}; the name the TipTap plugin uses.
 *
 * @category Types
 */
export type YellowMistOptions = YellowMistConfig;
