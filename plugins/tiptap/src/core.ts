/**
 * YellowMIST for ProseMirror and TipTap: on-device writing help in 100+ languages.
 *
 *   ghost text   next-word / phrase suggestion at the cursor while typing; Tab accepts, Escape dismisses
 *   autocorrect  after a pause, words YellowMIST Mend would change are underlined, coloured by kind (ym-spelling,
 *                ym-context, ym-accents); hover shows the fix, onFixClick lets you show a menu (acceptFix,
 *                ignoreFix); applyCorrections() applies them all. Nothing is changed silently while you type.
 *   punctuation  restorePunctuation() puts back punctuation and capitals in the selection or current paragraph
 *
 * TipTap:      editor = new Editor({ extensions: [StarterKit, YellowMist.configure({ lang: "yor_Latn" })] })
 *              editor.commands.applyCorrections(); editor.commands.restorePunctuation()
 * ProseMirror: plugins: [...yellowMistPlugins({ lang: "yor_Latn" })]; applyCorrections(view); restorePunctuation(view)
 *
 * Models run wherever `client` runs them: by default the yellowmist library on the main thread; pass a client that
 * forwards to a Web Worker for the smoothest typing (same function signatures as the yellowmist package).
 */
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";

export type FixKind = "spelling" | "context" | "accents";

/** One underlined autocorrect fix, in document positions. */
export interface EditorFix { from: number; to: number; before: string; after: string; kind?: FixKind }

export interface YellowMistClient {
  suggest(text: string, lang: string, opts?: { eagerness?: number; fallback?: boolean }): Promise<{ text: string; source: string; score: number }>;
  mend(text: string, lang: string, opts?: { eagerness?: number }): Promise<{ text: string; suggestion: string; mode: string }>;
  punct(text: string, lang: string): Promise<string>;
  /** positioned fixes (yellowmist 0.1.24+); used for the underlines when present */
  check?(text: string, lang: string, opts?: { eagerness?: number; kinds?: FixKind[] }): Promise<{ start: number; end: number; before: string; after: string; kind: FixKind }[]>;
  /** keep a word as typed from now on (yellowmist 0.1.24+) */
  ignore?(word: string, lang?: string): unknown;
}

export interface YellowMistOptions {
  /** FLORES-style language label of the document, e.g. "yor_Latn", or a function returning it per call */
  lang: string | (() => string);
  /** where the models run; default: the yellowmist package on the main thread */
  client?: YellowMistClient;
  ghostText?: boolean;
  autocorrect?: boolean;
  /** how often suggestions and underlines appear, 0-1: 0.5 = each language's calibrated setting, higher = more,
   * lower = fewer; a number or a function returning it per call */
  eagerness?: number | (() => number);
  /** ms after typing stops before asking for a suggestion / checking a paragraph */
  suggestDelay?: number;
  correctDelay?: number;
  /** called with any model error (download failed, unsupported language...); default console.warn */
  onError?: (e: unknown) => void;
  /** which autocorrect fixes to underline (default all): "spelling", "context", "accents" */
  kinds?: FixKind[] | (() => FixKind[]);
  /** the word-list fallback for ghost text (default true) */
  fallback?: boolean | (() => boolean);
  /** called when an underlined word is clicked, with the fix and where it is on screen (e.g. to show a menu with
   * acceptFix / ignoreFix) */
  onFixClick?: (fix: EditorFix, rect: { left: number; right: number; top: number; bottom: number }, view: EditorView) => void;
}

function eagerOf(o: YellowMistOptions): { eagerness?: number } {
  const e = typeof o.eagerness === "function" ? o.eagerness() : o.eagerness;
  return e === undefined || e === null ? {} : { eagerness: e };
}

let defaultClient: Promise<YellowMistClient> | null = null;
function loadDefault(): Promise<YellowMistClient> {
  if (!defaultClient) defaultClient = import("yellowmist").then((ym: any) => ({ suggest: ym.suggest, mend: ym.mend, punct: ym.punct, check: ym.check, ignore: ym.ignore }));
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

/** The ProseMirror plugins (ghost text + autocorrect underlines), with the given options. */
export function yellowMistPlugins(o: YellowMistOptions): Plugin[] {
  const out: Plugin[] = [];
  if (o.ghostText ?? true) out.push(ghostPlugin(o));
  if (o.autocorrect ?? true) out.push(mendPlugin(o));
  return out;
}

/** Add every underlined autocorrect suggestion to `tr` (a transaction on `state`). Returns how many words change.
 * For editor command chains, which dispatch their own transaction. */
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

/** Make one underlined fix (e.g. from onFixClick). */
export function acceptFix(view: EditorView, fix: EditorFix): void {
  const tr = view.state.tr.insertText(fix.after, fix.from, fix.to);
  const set = mendKey.getState(view.state)!;
  const gone = set.find(fix.from, fix.to).filter(d => d.from === fix.from && d.to === fix.to);
  tr.setMeta(mendKey, set.remove(gone).map(tr.mapping, tr.doc));
  view.dispatch(tr);
}

/** Keep this word as typed from now on (yellowmist ignore()) and remove its underlines. */
export async function ignoreFix(view: EditorView, fix: EditorFix, o: YellowMistOptions): Promise<void> {
  const c = o.client ?? (await loadDefault());
  await c.ignore?.(fix.before, langOf(o));
  const set = mendKey.getState(view.state)!;
  const word = fix.before.toLowerCase();
  const left = set.find().filter(d => String(d.spec?.before ?? "").toLowerCase() !== word);
  view.dispatch(view.state.tr.setMeta(mendKey, DecorationSet.create(view.state.doc, left)));
}

/** How many autocorrect suggestions are underlined. */
export function mendHas(state: EditorState): number { return mendKey.getState(state)?.find().length ?? 0; }

/** Apply every underlined autocorrect suggestion in the document. Returns how many words changed. */
export function applyCorrections(view: EditorView): number {
  const tr = view.state.tr;
  const n = addCorrections(view.state, tr);
  if (n) view.dispatch(tr);
  return n;
}

/** Put back punctuation and capitals in the selection, or in the current paragraph when nothing is selected.
 * Inline formatting inside the changed range is replaced by plain text. */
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

