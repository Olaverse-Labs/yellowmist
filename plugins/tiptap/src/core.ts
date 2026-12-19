/**
 * YellowMIST for ProseMirror and TipTap: on-device writing help in 100+ languages.
 *
 *   ghost text   next-word / phrase suggestion at the cursor while typing; Tab accepts, Escape dismisses
 *   autocorrect  after a pause, words YellowMIST Mend would change are underlined, coloured by kind (ym-spelling,
 *                ym-context, ym-accents); hover shows the fix, onFixClick lets you show a menu (acceptFix,
 *                ignoreFix); applyCorrections() applies them all. Nothing is changed silently while you type.
 *   punctuation  restorePunctuation() puts back punctuation and capitals in the selection or current paragraph
 *   translation  translateSelection({ to: "fra_Latn" }) replaces the selection or current paragraph with its
 *                translation (from the document's language; each paragraph translated on its own)
 *
 * TipTap:      editor = new Editor({ extensions: [StarterKit, YellowMist.configure({ lang: "yor_Latn" })] })
 *              editor.commands.applyCorrections(); editor.commands.restorePunctuation()
 *              editor.commands.translateSelection({ to: "fra_Latn" })
 * ProseMirror: plugins: [...yellowMistPlugins({ lang: "yor_Latn" })]; applyCorrections(view); restorePunctuation(view);
 *              translateSelection(view, opts, { to: "fra_Latn" })
 *
 * Models run wherever `client` runs them: by default the yellowmist library on the main thread; pass a client that
 * forwards to a Web Worker for the smoothest typing (same function signatures as the yellowmist package).
 */
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";

/**
 * A kind of autocorrect fix: `"spelling"` (not a word), `"context"` (a real word used wrongly) or `"accents"` (tone
 * marks or accents put back). Each underline gets the class `ym-<kind>`.
 *
 * @category Types
 */
export type FixKind = "spelling" | "context" | "accents";

/**
 * One underlined autocorrect fix, in document positions. Passed to `onFixClick`; give it to {@link acceptFix} or
 * {@link ignoreFix}.
 *
 * @category Types
 */
export interface EditorFix {
  /** document position where the underlined word starts */
  from: number;
  /** document position where it ends */
  to: number;
  /** the text as typed */
  before: string;
  /** the suggested replacement */
  after: string;
  /** what kind of fix it is; missing when the client has no `check()` (only `mend()`) */
  kind?: FixKind;
}

/**
 * Where the models run: an object with the yellowmist functions the plugins call, with the same signatures as the
 * `yellowmist` package. The default client is the package itself, on the main thread. For the smoothest typing,
 * pass a client whose methods forward to a Web Worker that runs yellowmist.
 *
 * @category Types
 */
export interface YellowMistClient {
  /**
   * Next-word suggestion for ghost text (yellowmist `suggest`).
   *
   * @param text - the paragraph's text before the cursor
   * @param lang - the document's language
   * @param opts - `eagerness` and `fallback`, from the plugin options
   * @returns the suggestion; `text` `""` shows nothing
   */
  suggest(text: string, lang: string, opts?: { eagerness?: number; fallback?: boolean }): Promise<{ text: string; source: string; score: number }>;
  /**
   * Autocorrect (yellowmist `mend`). Used for the underlines only when the client has no `check()`; words are then
   * compared one by one, and nothing is underlined when the word count changes.
   *
   * @param text - the current paragraph
   * @param lang - the document's language
   * @param opts - `eagerness`, from the plugin options
   */
  mend(text: string, lang: string, opts?: { eagerness?: number }): Promise<{ text: string; suggestion: string; mode: string }>;
  /**
   * Punctuation and capitals (yellowmist `punct`), used by {@link restorePunctuation}.
   *
   * @param text - the selection or paragraph
   * @param lang - the document's language
   * @returns the text with punctuation and capitals
   */
  punct(text: string, lang: string): Promise<string>;
  /**
   * Positioned fixes (yellowmist `check`, 0.1.24+). Used for the underlines when present.
   *
   * @param text - the current paragraph
   * @param lang - the document's language
   * @param opts - `eagerness` and `kinds`, from the plugin options
   * @returns the fixes, with offsets into `text`
   */
  check?(text: string, lang: string, opts?: { eagerness?: number; kinds?: FixKind[] }): Promise<{ start: number; end: number; before: string; after: string; kind: FixKind }[]>;
  /**
   * Keep a word as typed from now on (yellowmist `ignore`, 0.1.24+). Used by {@link ignoreFix}.
   *
   * @param word - the word as typed
   * @param lang - the document's language
   */
  ignore?(word: string, lang?: string): unknown;
  /**
   * Translation (yellowmist `translate`, 0.3.0+). Used by {@link translateSelection}.
   *
   * @param text - one paragraph's text
   * @param opts - the {@link TranslateRequest}, with `from` filled in
   * @returns the translation
   */
  translate?(text: string, opts: TranslateRequest & { from: string }): Promise<string>;
}

/**
 * What {@link translateSelection} translates into, and how. The fields are passed on to yellowmist `translate`.
 *
 * @category Types
 */
export interface TranslateRequest {
  /**
   * The language to translate into, e.g. `"fra_Latn"`.
   *
   * @defaultValue required
   */
  to: string;
  /**
   * The text's language.
   *
   * @defaultValue the document's language (the `lang` option)
   */
  from?: string;
  /**
   * `"auto"`, `"standard"` or `"mini"` (smaller, faster).
   *
   * @defaultValue `"auto"`
   */
  size?: "auto" | "standard" | "mini";
  /**
   * Also use opt-in models (low quality, or unclear training-data licence).
   *
   * @defaultValue `false` (yellowmist's default)
   */
  allowOptIn?: boolean;
  /**
   * With no model for the pair, go through English.
   *
   * @defaultValue `true`
   */
  pivot?: boolean;
}

/**
 * Options for {@link yellowMistPlugins}, the TipTap extension ({@link YellowMist}`.configure(...)`),
 * {@link restorePunctuation}, {@link translateSelection} and {@link ignoreFix}.
 *
 * Options that take a function are read again on every call, so they can follow app state.
 *
 * @category Types
 */
export interface YellowMistOptions {
  /**
   * FLORES-style language label of the document, e.g. `"yor_Latn"`, or a function returning it per call. Required
   * with ProseMirror.
   *
   * @defaultValue required with ProseMirror; `"eng_Latn"` in the TipTap extension
   */
  lang: string | (() => string);
  /**
   * Where the models run. See {@link YellowMistClient}.
   *
   * @defaultValue the `yellowmist` package on the main thread, imported on first use
   */
  client?: YellowMistClient;
  /**
   * Show a next-word / phrase suggestion at the cursor while typing, as ghost text (class `ym-ghost`). Tab accepts,
   * Escape dismisses. Suggestions appear only when the cursor is at the end of a paragraph's text.
   *
   * @defaultValue `true`
   */
  ghostText?: boolean;
  /**
   * After a pause in typing, underline the words autocorrect would change in the current paragraph (classes
   * `ym-mend` and `ym-<kind>`). Nothing is changed until a fix is accepted.
   *
   * @defaultValue `true`
   */
  autocorrect?: boolean;
  /**
   * How often suggestions and underlines appear, 0-1: 0.5 = each language's calibrated setting, higher = more,
   * lower = fewer. A number or a function returning it per call.
   *
   * @defaultValue `0.5` (calibrated)
   */
  eagerness?: number | (() => number);
  /**
   * Milliseconds after typing or moving the cursor stops before asking for a suggestion.
   *
   * @defaultValue `300`
   */
  suggestDelay?: number;
  /**
   * Milliseconds after typing stops before checking the current paragraph for underlines.
   *
   * @defaultValue `800`
   */
  correctDelay?: number;
  /**
   * Called with any model error (download failed, unsupported language...).
   *
   * @defaultValue `console.warn`
   */
  onError?: (e: unknown) => void;
  /**
   * Which autocorrect fixes to underline: `"spelling"`, `"context"`, `"accents"`. A list or a function returning
   * one. Used only when the client has `check()`.
   *
   * @defaultValue all three: `["spelling", "context", "accents"]`
   */
  kinds?: FixKind[] | (() => FixKind[]);
  /**
   * Use the word-list fallback for ghost text when the model has nothing confident to say. A boolean or a function
   * returning one.
   *
   * @defaultValue `true`
   */
  fallback?: boolean | (() => boolean);
  /**
   * Called when an underlined word is clicked, with the fix, where it is on screen (viewport coordinates) and the
   * editor view; e.g. to show a menu with {@link acceptFix} and {@link ignoreFix}. The click is not consumed.
   *
   * @defaultValue `undefined`: clicks do nothing extra (hovering an underline always shows the fix as a tooltip)
   */
  onFixClick?: (fix: EditorFix, rect: { left: number; right: number; top: number; bottom: number }, view: EditorView) => void;
}

function eagerOf(o: YellowMistOptions): { eagerness?: number } {
  const e = typeof o.eagerness === "function" ? o.eagerness() : o.eagerness;
  return e === undefined || e === null ? {} : { eagerness: e };
}

let defaultClient: Promise<YellowMistClient> | null = null;
function loadDefault(): Promise<YellowMistClient> {
  if (!defaultClient) defaultClient = import("yellowmist").then((ym: any) => ({ suggest: ym.suggest, mend: ym.mend, punct: ym.punct, check: ym.check, ignore: ym.ignore, translate: ym.translate }));
  return defaultClient;
}

const val = <T,>(v: T | (() => T) | undefined): T | undefined => (typeof v === "function" ? (v as () => T)() : v);

const ghostKey = new PluginKey<GhostState>("yellowmistGhost");
const mendKey = new PluginKey<DecorationSet>("yellowmistMend");

interface GhostState { pos: number; text: string }
interface Fix { from: number; to: number; text: string }

const langOf = (o: YellowMistOptions) => (typeof o.lang === "function" ? o.lang() : o.lang);

/** Text of the current textblock before the cursor, or null when the cursor is not at a collapsed end of text. */
function textBeforeCursor(state: EditorState): string | null {
  const sel = state.selection;
  if (!sel.empty) return null;
  const $p = sel.$from;
  if (!$p.parent.isTextblock) return null;
  const after = $p.parent.textBetween($p.parentOffset, $p.parent.content.size, "\n", " ");
  if (after.trim().length) return null;                 // only suggest at the end of the line
  return $p.parent.textBetween(0, $p.parentOffset, "\n", " ");
}

function ghostPlugin(o: YellowMistOptions): Plugin {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;
  return new Plugin<GhostState>({
    key: ghostKey,
    state: {
      init: () => ({ pos: -1, text: "" }),
      apply(tr: Transaction, prev: GhostState): GhostState {
        const meta = tr.getMeta(ghostKey);
        if (meta) return meta;
        if (tr.docChanged || tr.selectionSet) return { pos: -1, text: "" };   // any edit or move clears it
        return prev;
      },
    },
    props: {
      decorations(state) {
        const g = ghostKey.getState(state)!;
        if (g.pos < 0 || !g.text) return null;
        return DecorationSet.create(state.doc, [Decoration.widget(g.pos, () => {
          const s = document.createElement("span");
          s.className = "ym-ghost";
          s.textContent = g.text;
          s.setAttribute("aria-hidden", "true");
          return s;
        }, { side: 1, key: "ym-ghost:" + g.text })]);
      },
      handleKeyDown(view, event) {
        const g = ghostKey.getState(view.state)!;
        if (g.pos < 0 || !g.text) return false;
        if (event.key === "Tab" && !event.shiftKey) {
          view.dispatch(view.state.tr.insertText(g.text, g.pos).setMeta(ghostKey, { pos: -1, text: "" }));
          return true;
        }
        if (event.key === "Escape") { view.dispatch(view.state.tr.setMeta(ghostKey, { pos: -1, text: "" })); return true; }
        return false;
      },
    },
    view: () => ({
      update(view, prevState) {
        if (view.state.doc.eq(prevState.doc) && view.state.selection.eq(prevState.selection)) return;
        if (timer) clearTimeout(timer);
        const text = textBeforeCursor(view.state);
        if (text === null || !text.trim()) return;
        const my = ++seq;
        const doc = view.state.doc, pos = view.state.selection.from;
        timer = setTimeout(async () => {
          try {
            const c = o.client ?? (await loadDefault());
            const fb = val(o.fallback);
            const r = await c.suggest(text, langOf(o), { ...eagerOf(o), ...(fb === false ? { fallback: false } : {}) });
            if (my !== seq || view.state.doc !== doc || view.state.selection.from !== pos || !r.text) return;
            view.dispatch(view.state.tr.setMeta(ghostKey, { pos, text: r.text }));
          } catch (e) { (o.onError ?? console.warn)(e); }
        }, o.suggestDelay ?? 300);
      },
      destroy() { if (timer) clearTimeout(timer); },
    }),
  });
}

/** Word spans of a string split on single spaces (UTF-16 offsets, as ProseMirror positions use). */
function words(s: string): { w: string; at: number }[] {
  const out: { w: string; at: number }[] = [];
  let at = 0;
  for (const w of s.split(" ")) { out.push({ w, at }); at += w.length + 1; }
  return out;
}

function mendPlugin(o: YellowMistOptions): Plugin {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let seq = 0;
  return new Plugin<DecorationSet>({
    key: mendKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const meta = tr.getMeta(mendKey);
        if (meta) return meta;
        return set.map(tr.mapping, tr.doc);
      },
    },
    props: {
      decorations: (state) => mendKey.getState(state),
      handleClick(view, pos) {
        if (!o.onFixClick) return false;
        const d = mendKey.getState(view.state)?.find(pos, pos).find(x => x.from <= pos && pos <= x.to);
        if (!d) return false;
        const a = view.coordsAtPos(d.from), b = view.coordsAtPos(d.to);
        o.onFixClick({ from: d.from, to: d.to, before: d.spec.before, after: d.spec.suggestion, kind: d.spec.kind },
          { left: a.left, right: b.right, top: a.top, bottom: Math.max(a.bottom, b.bottom) }, view);
        return false;
      },
    },
    view: () => ({
      update(view, prevState) {
        if (view.state.doc.eq(prevState.doc)) return;
        if (timer) clearTimeout(timer);
        const my = ++seq;
        timer = setTimeout(async () => {
          const doc = view.state.doc;
          const $p = view.state.selection.$from;
          const depth = $p.depth;
          const block = $p.node(depth);
          if (!block.isTextblock || !block.textContent.trim()) return;
          const start = $p.start(depth);
          const text = block.textContent;
          try {
            const c = o.client ?? (await loadDefault());
            const decos: Decoration[] = [];
            const deco = (from: number, to: number, before: string, after: string, kind?: FixKind) =>
              Decoration.inline(from, to, { class: `ym-mend${kind ? " ym-" + kind : ""}`, title: `${kind ?? "YellowMIST"}: ${after}` },
                { suggestion: after, before, kind });
            if (c.check) {                                    // positioned fixes with their kind
              const kinds = val(o.kinds);
              const fixes = await c.check(text, langOf(o), { ...eagerOf(o), ...(kinds ? { kinds } : {}) });
              if (my !== seq || view.state.doc !== doc) return;
              for (const f of fixes) decos.push(deco(start + f.start, start + f.end, f.before, f.after, f.kind));
            } else {
            const r = await c.mend(text, langOf(o), eagerOf(o));
            if (my !== seq || view.state.doc !== doc) return;
            const a = words(text), b = r.suggestion.split(" ");
            if (a.length === b.length) {
              a.forEach((x, i) => {
                if (x.w && b[i] !== x.w) decos.push(deco(start + x.at, start + x.at + x.w.length, x.w, b[i]));
              });
            }
            }
            const old = mendKey.getState(view.state)!;
            const kept = old.find().filter(d => d.from < start || d.to > start + block.content.size);
            view.dispatch(view.state.tr.setMeta(mendKey, DecorationSet.create(view.state.doc, [...kept, ...decos])));
          } catch (e) { (o.onError ?? console.warn)(e); }
        }, o.correctDelay ?? 800);
      },
      destroy() { if (timer) clearTimeout(timer); },
    }),
  });
}

/**
 * The ProseMirror plugins: ghost text and autocorrect underlines, each unless turned off in the options.
 *
 * @param o - the {@link YellowMistOptions}; keep the same object for the commands
 * @returns the plugins to add to the editor state
 *
 * @example
 * ```js
 * const opts = { lang: "yor_Latn" };
 * const state = EditorState.create({ schema, plugins: [...yellowMistPlugins(opts)] });
 * ```
 *
 * @category ProseMirror
 */
export function yellowMistPlugins(o: YellowMistOptions): Plugin[] {
  const out: Plugin[] = [];
  if (o.ghostText ?? true) out.push(ghostPlugin(o));
  if (o.autocorrect ?? true) out.push(mendPlugin(o));
  return out;
}

/**
 * Add every underlined autocorrect fix to `tr` and clear the underlines. For editor command chains, which dispatch
 * their own transaction; otherwise use {@link applyCorrections}.
 *
 * @param state - the editor state
 * @param tr - a transaction on `state`
 * @returns how many words change; 0 when nothing is underlined (or the autocorrect plugin is not installed)
 *
 * @category ProseMirror
 */
export function addCorrections(state: EditorState, tr: Transaction): number {
  const set = mendKey.getState(state);
  if (!set) return 0;
  const fixes: Fix[] = set.find().map(d => ({ from: d.from, to: d.to, text: (d.spec?.suggestion as string) ?? "" }))
    .filter(f => f.text);
  if (!fixes.length) return 0;
  for (const f of fixes.sort((x, y) => y.from - x.from)) tr.insertText(f.text, tr.mapping.map(f.from), tr.mapping.map(f.to));
  tr.setMeta(mendKey, DecorationSet.empty);
  return fixes.length;
}

/**
 * Make one underlined fix (e.g. from `onFixClick`) and remove its underline.
 *
 * @param view - the editor view
 * @param fix - the fix, as passed to `onFixClick`
 *
 * @category ProseMirror
 */
export function acceptFix(view: EditorView, fix: EditorFix): void {
  const tr = view.state.tr.insertText(fix.after, fix.from, fix.to);
  const set = mendKey.getState(view.state);
  if (set) {
    const gone = set.find(fix.from, fix.to).filter(d => d.from === fix.from && d.to === fix.to);
    tr.setMeta(mendKey, set.remove(gone).map(tr.mapping, tr.doc));
  }
  view.dispatch(tr);
}

/**
 * Keep this word as typed from now on (yellowmist `ignore()`, for the document's language) and remove its
 * underlines everywhere in the document. Case does not matter.
 *
 * @param view - the editor view
 * @param fix - the fix, as passed to `onFixClick`
 * @param o - the plugin options (for `client` and `lang`). A client without `ignore()` only loses the underlines.
 * @returns when done
 *
 * Errors (the client's `ignore()` failing, or the default client not loading) go to `onError`.
 *
 * @category ProseMirror
 */
export async function ignoreFix(view: EditorView, fix: EditorFix, o: YellowMistOptions): Promise<void> {
  try {
    const c = o.client ?? (await loadDefault());
    await c.ignore?.(fix.before, langOf(o));
  } catch (e) { (o.onError ?? console.warn)(e); return; }
  const set = mendKey.getState(view.state);
  if (!set) return;
  const word = fix.before.toLowerCase();
  const left = set.find().filter(d => String(d.spec?.before ?? "").toLowerCase() !== word);
  view.dispatch(view.state.tr.setMeta(mendKey, DecorationSet.create(view.state.doc, left)));
}

/**
 * How many autocorrect fixes are underlined.
 *
 * @param state - the editor state
 * @returns the count; 0 when the autocorrect plugin is not installed
 *
 * @category ProseMirror
 */
export function mendHas(state: EditorState): number { return mendKey.getState(state)?.find().length ?? 0; }

/**
 * Make every underlined autocorrect fix in the document and clear the underlines.
 *
 * @param view - the editor view
 * @returns how many words changed; 0 when nothing is underlined
 *
 * @category ProseMirror
 */
export function applyCorrections(view: EditorView): number {
  const tr = view.state.tr;
  const n = addCorrections(view.state, tr);
  if (n) view.dispatch(tr);
  return n;
}

/**
 * Put back punctuation and capitals in the selection, or in the current paragraph when nothing is selected
 * (yellowmist `punct`, in the document's language). Inline formatting inside the changed range is replaced by plain
 * text. The cursor ends after the new text. Nothing changes if the document is edited while the model runs.
 *
 * @param view - the editor view
 * @param o - the plugin options (for `client`, `lang` and `onError`)
 * @returns `true` when the text was replaced; `false` when there was no text, the document changed meanwhile, or
 *   the call failed
 *
 * @remarks Never rejects: errors go to `onError` (default `console.warn`) and the result is `false`.
 *
 * @category ProseMirror
 */
export async function restorePunctuation(view: EditorView, o: YellowMistOptions): Promise<boolean> {
  const { state } = view;
  let from = state.selection.from, to = state.selection.to;
  if (state.selection.empty) {
    const $p = state.selection.$from;
    from = $p.start($p.depth); to = $p.end($p.depth);
  }
  const text = state.doc.textBetween(from, to, "\n", " ");
  if (!text.trim()) return false;
  const doc = state.doc;
  try {
    const c = o.client ?? (await loadDefault());
    const out = await c.punct(text, langOf(o));
    if (view.state.doc !== doc) return false;                 // the text changed meanwhile: do not overwrite it
    const tr = view.state.tr.insertText(out, from, to);
    tr.setSelection(TextSelection.create(tr.doc, from + out.length));
    view.dispatch(tr);
    return true;
  } catch (e) { (o.onError ?? console.warn)(e); return false; }
}

/**
 * Replace the selection, or the current paragraph when nothing is selected, with its translation (yellowmist
 * `translate`). Each paragraph in the range is translated on its own, one after another, and keeps its place;
 * inline formatting inside a translated paragraph is replaced by plain text. Nothing changes if the document is
 * edited while the translation runs.
 *
 * @param view - the editor view
 * @param o - the plugin options (for `client`, `lang` and `onError`)
 * @param req - the target language and translate options, e.g. `{ to: "fra_Latn" }`
 * @returns `true` when the text was replaced; `false` when there was no text, the document changed meanwhile, or
 *   the call failed
 *
 * @remarks Never rejects: errors go to `onError` (default `console.warn`) and the result is `false`. Errors
 *   include a client with no `translate()` (yellowmist before 0.3.0) and every yellowmist `translate` error, such as
 *   a pair with no model.
 *
 * @example
 * ```js
 * await translateSelection(view, opts, { to: "fra_Latn" });
 * ```
 *
 * @category ProseMirror
 */
export async function translateSelection(view: EditorView, o: YellowMistOptions, req: TranslateRequest): Promise<boolean> {
  const { state } = view;
  let from = state.selection.from, to = state.selection.to;
  if (state.selection.empty) {
    const $p = state.selection.$from;
    from = $p.start($p.depth); to = $p.end($p.depth);
  }
  const parts: { a: number; b: number; text: string }[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isTextblock) return true;
    const a = Math.max(from, pos + 1), b = Math.min(to, pos + 1 + node.content.size);
    const text = state.doc.textBetween(a, b, " ", " ");
    if (a < b && text.trim()) parts.push({ a, b, text });
    return false;
  });
  if (!parts.length) return false;
  const doc = state.doc;
  try {
    const c = o.client ?? (await loadDefault());
    if (!c.translate) throw new Error("this client has no translate(); yellowmist 0.3.0 or later is needed");
    const src = req.from ?? langOf(o);
    const outs: string[] = [];
    for (const p of parts) outs.push(await c.translate(p.text, { ...req, from: src }));   // one at a time: one model in use
    if (view.state.doc !== doc) return false;                 // the text changed meanwhile: do not overwrite it
    const tr = view.state.tr;
    for (let i = parts.length - 1; i >= 0; i--) tr.insertText(outs[i], parts[i].a, parts[i].b);
    const last = parts[parts.length - 1];
    tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(last.b)));
    view.dispatch(tr);
    return true;
  } catch (e) { (o.onError ?? console.warn)(e); return false; }
}
