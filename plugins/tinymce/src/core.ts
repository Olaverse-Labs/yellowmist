/**
 * YellowMIST for TinyMCE: on-device writing help in 100+ languages.
 *
 *   ghost text   next-word / phrase suggestion at the caret while typing; Tab accepts, Escape dismisses
 *   autocorrect  after a pause, words YellowMIST Mend would change are underlined, coloured by kind (ym-spelling,
 *                ym-context, ym-accents); hover shows the fix, onFixClick lets you show a menu (acceptFix,
 *                ignoreFix); applyCorrections() applies them all. Nothing is changed silently while you type.
 *   punctuation  restorePunctuation() puts back punctuation and capitals in the selection or current block
 *   translation  translateSelection(editor, { to: "fra_Latn" }) replaces the selection or current block with its
 *                translation (each block translated on its own)
 *
 * Ghost text and underlines are elements TinyMCE never saves: the ghost is a data-mce-bogus="all" span (removed with
 * its text by getContent and undo levels), the underlines are data-mce-bogus="1" spans (unwrapped by getContent; this
 * module also takes them out of undo levels).
 */
import type { Editor } from "tinymce";
import { yellowMistContentCss } from "./style.js";
import { FIX_ATTR, GHOST_ATTR, endPoint, offsetOf, rangeOf, startPoint, textMap, unwrapAll, wrap, type TextMap } from "./text.js";

/** The kinds of autocorrect fix: a misspelling, a real word used wrongly, or missing tone marks and accents. 
 *
 * @category Types
 */
export type FixKind = "spelling" | "context" | "accents";

/** One underlined autocorrect fix. `from` and `to` are text offsets in `block` (UTF-16, as yellowmist uses). 
 *
 * @category Types
 */
export interface EditorFix {
  /** identifies the fix while it is underlined */
  id: string;
  /** the block element the fix is in */
  block: HTMLElement;
  /** where the word starts in the block's text */
  from: number;
  /** where the word ends in the block's text */
  to: number;
  /** the text as typed */
  before: string;
  /** the suggested text */
  after: string;
  /** what kind of fix it is (when the client has `check`) */
  kind?: FixKind;
}

/** Where the models run: the functions of the yellowmist package, or an object that forwards them to a Web Worker. 
 *
 * @category Types
 */
export interface YellowMistClient {
  /** next word or phrase after `text` */
  suggest(text: string, lang: string, opts?: { eagerness?: number; fallback?: boolean }): Promise<{ text: string; source: string; score: number }>;
  /** the corrected text; used for the underlines when there is no `check` */
  mend(text: string, lang: string, opts?: { eagerness?: number }): Promise<{ text: string; suggestion: string; mode: string }>;
  /** text with punctuation and capitals put back */
  punct(text: string, lang: string): Promise<string>;
  /** positioned fixes (yellowmist 0.1.24+); used for the underlines when present */
  check?(text: string, lang: string, opts?: { eagerness?: number; kinds?: FixKind[] }): Promise<{ start: number; end: number; before: string; after: string; kind: FixKind }[]>;
  /** keep a word as typed from now on (yellowmist 0.1.24+) */
  ignore?(word: string, lang?: string): unknown;
  /** translation (yellowmist 0.3.0+); used by translateSelection */
  translate?(text: string, opts: TranslateRequest & { from: string }): Promise<string>;
}

/** What translateSelection translates into, and how (the yellowmist translate options). 
 *
 * @category Types
 */
export interface TranslateRequest {
  /** the language to translate into, e.g. "fra_Latn" */
  to: string;
  /** the text's language; default the document's (the `lang` option) */
  from?: string;
  /** "auto" (default), "standard" or "mini" (smaller, faster) */
  size?: "auto" | "standard" | "mini";
  /** also use opt-in models (low quality, or unclear training-data licence) */
  allowOptIn?: boolean;
  /** with no model for the pair, go through English (default true) */
  pivot?: boolean;
}

/** A screen rectangle in the page's viewport coordinates (outside the editor's iframe). 
 *
 * @category Types
 */
export interface FixRect { left: number; right: number; top: number; bottom: number }

/** One entry of the translate menu. 
 *
 * @category Types
 */
export interface TranslateTarget {
  /** the menu label, e.g. "French" */
  text: string;
  /** the language label, e.g. "fra_Latn" */
  to: string;
}

/** The `yellowmist` editor option. 
 *
 * @category Types
 */
export interface YellowMistOptions {
  /** FLORES-style language label of the document, e.g. "yor_Latn", or a function returning it per call
   * (default "eng_Latn") */
  lang?: string | (() => string);
  /** where the models run; default: the yellowmist package on the main thread */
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
  /** ms after typing stops before checking the block (default 800) */
  correctDelay?: number;
  /** called with any model error (download failed, unsupported language...); default console.warn */
  onError?: (e: unknown) => void;
  /** which autocorrect fixes to underline (default all): "spelling", "context", "accents" */
  kinds?: FixKind[] | (() => FixKind[]);
  /** the word-list fallback for ghost text (default true) */
  fallback?: boolean | (() => boolean);
  /** called when an underlined word is clicked, with the fix and where it is on the page (e.g. to show a menu with
   * acceptFix / ignoreFix) */
  onFixClick?: (fix: EditorFix, rect: FixRect, editor: Editor) => void;
  /** the languages in the translate toolbar button and menu (default English and French) */
  translateTargets?: TranslateTarget[];
}

interface State {
  o: YellowMistOptions;
  ghost: HTMLElement | null;
  ghostText: string;
  ghostSeq: number;
  ghostTimer: ReturnType<typeof setTimeout> | null;
  caretKey: string;
  caretBlock: Element | null;
  mendSeq: number;
  mendTimer: ReturnType<typeof setTimeout> | null;
  composing: boolean;
  nextId: number;
  /** underlines taken out while TinyMCE stores an undo level, to put back right after */
  pending: { block: HTMLElement; text: string; fixes: FixSpec[] }[] | null;
}

/** A fix in text offsets of its block, as check() returns them. */
interface FixSpec { start: number; end: number; before: string; after: string; kind?: FixKind; id?: string }

const states = new WeakMap<Editor, State>();

/** The defaults of the `yellowmist` option. 
 *
 * @category Types
 */
export const defaultOptions: Readonly<YellowMistOptions> = {
  lang: "eng_Latn", ghostText: true, autocorrect: true, eagerness: 0.5, suggestDelay: 300, correctDelay: 800,
  translateTargets: [{ text: "English", to: "eng_Latn" }, { text: "French", to: "fra_Latn" }],
};

const val = <T,>(v: T | (() => T) | undefined): T | undefined => (typeof v === "function" ? (v as () => T)() : v);
const langOf = (o: YellowMistOptions) => val(o.lang) ?? "eng_Latn";
function eagerOf(o: YellowMistOptions): { eagerness?: number } {
  const e = val(o.eagerness);
  return e === undefined || e === null ? {} : { eagerness: e };
}
const report = (o: YellowMistOptions, e: unknown) => (o.onError ?? console.warn)(e);

let defaultClient: Promise<YellowMistClient> | null = null;
function loadDefault(): Promise<YellowMistClient> {
  if (!defaultClient) {
    defaultClient = import("yellowmist").then((ym: any) => ({ suggest: ym.suggest, mend: ym.mend, punct: ym.punct, check: ym.check, ignore: ym.ignore, translate: ym.translate }));
    defaultClient.catch(() => { defaultClient = null; });
  }
  return defaultClient;
}
const clientOf = (o: YellowMistOptions) => (o.client ? Promise.resolve(o.client) : loadDefault());

/** The options in use for an editor: the `yellowmist` editor option over the defaults. 
 * @param editor - a TinyMCE editor with the plugin
 * @returns the options in use
 *
 * @category Functions
 */
export function optionsOf(editor: Editor): YellowMistOptions {
  const st = states.get(editor);
  if (st) return st.o;
  const raw = (editor.options.isRegistered("yellowmist") ? editor.options.get("yellowmist") : undefined) ?? {};
  return { ...defaultOptions, ...raw };
}

// ---------------------------------------------------------------------------------------------------------------
// DOM helpers

const isBlockOf = (editor: Editor) => (e: Element) => editor.dom.isBlock(e);

/** The innermost block element around `node`, inside the editor body. */
function blockOf(editor: Editor, node: Node | null): HTMLElement | null {
  const body = editor.getBody();
  if (!node || !body.contains(node)) return null;
  const b = editor.dom.getParent(node, (n: Node) => n !== body && n.nodeType === 1 && editor.dom.isBlock(n as Element), body);
  return (b as HTMLElement | null) ?? null;
}

function nativeSel(editor: Editor): Selection | null {
  const s = editor.selection?.getSel?.() ?? null;
  return s && s.rangeCount ? s : null;
}

interface Saved { s: number; e: number; collapsed: boolean }

/** The selection as text offsets in `block`, or null when it is not inside the block. */
function saveSel(editor: Editor, block: Element): Saved | null {
  const sel = nativeSel(editor);
  if (!sel) return null;
  const r = sel.getRangeAt(0);
  if (!block.contains(r.startContainer) || !block.contains(r.endContainer)) return null;
  const m = textMap(block, isBlockOf(editor));
  const s = offsetOf(m, r.startContainer, r.startOffset);
  return { s, e: r.collapsed ? s : offsetOf(m, r.endContainer, r.endOffset), collapsed: r.collapsed };
}

function restoreSel(editor: Editor, block: Element, saved: Saved | null): void {
  if (!saved || !block.isConnected) return;
  const sel = nativeSel(editor) ?? editor.selection?.getSel?.();
  if (!sel) return;
  const m = textMap(block, isBlockOf(editor));
  const len = m.text.length;
  const e = endPoint(m, block, Math.min(saved.e, len));
  if (saved.collapsed) { sel.collapse(e[0], e[1]); return; }
  const s = startPoint(m, block, Math.min(saved.s, len));
  sel.setBaseAndExtent(s[0], s[1], e[0], e[1]);
}

/** Run a DOM change in `block`, keeping the caret at the same text offset. */
function keepSel(editor: Editor, block: Element, fn: () => void): void {
  const saved = saveSel(editor, block);
  fn();
  restoreSel(editor, block, saved);
}

/** Replace text offsets [s, e) of the block with plain text. */
function replaceText(editor: Editor, block: Element, s: number, e: number, text: string): void {
  const m = textMap(block, isBlockOf(editor));
  const r = rangeOf(m, block, s, e);
  r.deleteContents();
  if (text) r.insertNode(block.ownerDocument.createTextNode(text));
  block.normalize();
}

// ---------------------------------------------------------------------------------------------------------------
// ghost text

function clearGhost(st: State): void {
  if (st.ghost) { st.ghost.remove(); st.ghost = null; st.ghostText = ""; }
}

interface CaretContext { block: HTMLElement; map: TextMap; off: number; atEnd: boolean }

/** The block and text offset of a collapsed caret. */
function caretContext(editor: Editor): CaretContext | null {
  const sel = nativeSel(editor);
  if (!sel || !sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  const block = blockOf(editor, r.startContainer);
  if (!block) return null;
  const map = textMap(block, isBlockOf(editor));
  const off = offsetOf(map, r.startContainer, r.startOffset);
  return { block, map, off, atEnd: !map.text.slice(off).trim() };
}

function showGhost(editor: Editor, st: State, text: string): void {
  const sel = nativeSel(editor);
  if (!sel || !sel.isCollapsed) return;
  const r = sel.getRangeAt(0);
  const doc = editor.getDoc();
  const span = doc.createElement("span");
  span.className = "ym-ghost";
  span.setAttribute("data-mce-bogus", "all");
  span.setAttribute(GHOST_ATTR, "");
  span.setAttribute("aria-hidden", "true");
  span.textContent = text;
  const c = r.startContainer, o = r.startOffset;
  if (c.nodeType === 3) {
    const t = c as Text;
    if (o >= t.length) t.parentNode!.insertBefore(span, t.nextSibling);
    else if (o === 0) t.parentNode!.insertBefore(span, t);
    else r.insertNode(span);
  } else {
    c.insertBefore(span, c.childNodes[o] ?? null);
  }
  sel.collapse(c, o);
  st.ghost = span;
  st.ghostText = text;
}

/** Insert plain text at a collapsed caret and put the caret after it. */
function insertAtCaret(editor: Editor, text: string): void {
  const sel = nativeSel(editor);
  if (!sel) return;
  const r = sel.getRangeAt(0);
  let t: Text, at: number;
  if (r.startContainer.nodeType === 3) {
    t = r.startContainer as Text; at = r.startOffset;
    t.insertData(at, text);
  } else {
    t = editor.getDoc().createTextNode(text); at = 0;
    r.startContainer.insertBefore(t, r.startContainer.childNodes[r.startOffset] ?? null);
  }
  const end = at + text.length;
  // a non-breaking space typed before the insertion is an ordinary space now; a space left at the end must not
  // collapse
  if (at > 0 && t.data[at - 1] === "\u00a0" && text[0] && !/\s/.test(text[0])) t.replaceData(at - 1, 1, " ");
  if (end === t.length && t.data[end - 1] === " ") t.replaceData(end - 1, 1, "\u00a0");
  sel.collapse(t, end);
}

function acceptGhost(editor: Editor, st: State): void {
  const text = st.ghostText;
  clearGhost(st);
  if (!text) return;
  editor.undoManager.transact(() => insertAtCaret(editor, text));
  editor.nodeChanged();
  onCaret(editor, st);
  scheduleMend(editor, st);
}

/** Called whenever the caret may have moved or the text changed: clears the ghost text and asks for a new
 * suggestion when the caret is at the end of a block. */
function onCaret(editor: Editor, st: State): void {
  const c = caretContext(editor);
  const key = c ? `${c.off}\u0000${c.map.text}` : "";
  if (key === st.caretKey && c?.block === st.caretBlock) return;
  st.caretKey = key; st.caretBlock = c?.block ?? null;
  clearGhost(st);
  if (st.ghostTimer) clearTimeout(st.ghostTimer);
  const my = ++st.ghostSeq;
  if (!(st.o.ghostText ?? true) || !c || !c.atEnd) return;
  const before = c.map.text.slice(0, c.off);
  if (!before.trim()) return;
  st.ghostTimer = setTimeout(async () => {
    try {
      const cl = await clientOf(st.o);
      const fb = val(st.o.fallback);
      const r = await cl.suggest(before, langOf(st.o), { ...eagerOf(st.o), ...(fb === false ? { fallback: false } : {}) });
      if (my !== st.ghostSeq || !r?.text || st.composing || editor.removed || editor.mode.isReadOnly()) return;
      const now = caretContext(editor);
      if (!now || now.block !== c.block || now.off !== c.off || now.map.text !== c.map.text) return;
      clearGhost(st);
      showGhost(editor, st, r.text);
    } catch (e) { report(st.o, e); }
  }, st.o.suggestDelay ?? 300);
}

// ---------------------------------------------------------------------------------------------------------------
// autocorrect underlines

const FIX_SEL = `[${FIX_ATTR}]`;

/** Word spans of a string split on single spaces. */
function words(s: string): { w: string; at: number }[] {
  const out: { w: string; at: number }[] = [];
  let at = 0;
  for (const w of s.split(" ")) { out.push({ w, at }); at += w.length + 1; }
  return out;
}

function fixSpan(doc: Document, id: string, f: { before: string; after: string; kind?: FixKind }): HTMLElement {
  const s = doc.createElement("span");
  s.className = `ym-mend${f.kind ? " ym-" + f.kind : ""}`;
  s.setAttribute("data-mce-bogus", "1");
  s.setAttribute(FIX_ATTR, id);
  s.setAttribute("data-ym-before", f.before);
  s.setAttribute("data-ym-after", f.after);
  if (f.kind) s.setAttribute("data-ym-kind", f.kind);
  s.title = `${f.kind ?? "YellowMIST"}: ${f.after}`;
  return s;
}

/** Remove the underlines in the caret's block (before an edit there), keeping the caret. */
function stripCaretBlock(editor: Editor): boolean {
  const sel = nativeSel(editor);
  if (!sel) return false;
  const r = sel.getRangeAt(0);
  const blocks = new Set([blockOf(editor, r.startContainer), blockOf(editor, r.endContainer)]);
  let n = 0;
  for (const b of blocks) if (b && b.querySelector(FIX_SEL)) keepSel(editor, b, () => { n += unwrapAll(b, FIX_SEL); });
  return n > 0;
}

function scheduleMend(editor: Editor, st: State): void {
  if (!(st.o.autocorrect ?? true)) return;
  if (st.mendTimer) clearTimeout(st.mendTimer);
  const my = ++st.mendSeq;
  st.mendTimer = setTimeout(() => { void runMend(editor, st, my); }, st.o.correctDelay ?? 800);
}

async function runMend(editor: Editor, st: State, my: number): Promise<void> {
  if (editor.removed) return;
  const sel = nativeSel(editor);
  const block = sel ? blockOf(editor, sel.getRangeAt(0).startContainer) : null;
  if (!block) return;
  const text = textMap(block, isBlockOf(editor)).text;
  if (!text.trim()) { if (block.querySelector(FIX_SEL)) keepSel(editor, block, () => unwrapAll(block, FIX_SEL)); return; }
  const o = st.o;
  try {
    const c = await clientOf(o);
    let fixes: FixSpec[] = [];
    if (c.check) {                                    // positioned fixes with their kind
      const kinds = val(o.kinds);
      fixes = await c.check(text, langOf(o), { ...eagerOf(o), ...(kinds ? { kinds } : {}) });
    } else {
      const r = await c.mend(text, langOf(o), eagerOf(o));
      const a = words(text), b = r.suggestion.split(" ");
      if (a.length === b.length) a.forEach((x, i) => {
        if (x.w && b[i] !== x.w) fixes.push({ start: x.at, end: x.at + x.w.length, before: x.w, after: b[i] });
      });
    }
    if (my !== st.mendSeq || !block.isConnected || editor.removed) return;
    if (st.composing) { scheduleMend(editor, st); return; }
    if (textMap(block, isBlockOf(editor)).text !== text) return;          // changed meanwhile: a newer check follows
    setFixes(editor, st, block, fixes);
  } catch (e) { report(o, e); }
}

function setFixes(editor: Editor, st: State, block: HTMLElement, fixes: FixSpec[]): void {
  const doc = editor.getDoc();
  keepSel(editor, block, () => {
    unwrapAll(block, FIX_SEL);
    const m = textMap(block, isBlockOf(editor));
    let limit = m.text.length;
    for (const f of [...fixes].sort((x, y) => y.start - x.start)) {
      if (!(f.start >= 0 && f.end > f.start && f.end <= limit) || f.after === f.before) continue;
      const id = f.id ?? String(++st.nextId);
      wrap(m, f.start, f.end, () => fixSpan(doc, id, f));
      limit = f.start;
    }
  });
}

const specOf = (f: EditorFix): FixSpec => ({ start: f.from, end: f.to, before: f.before, after: f.after, id: f.id, ...(f.kind ? { kind: f.kind } : {}) });

/** Take the underlines out of the selection's blocks while TinyMCE stores an undo level (so its caret bookmark matches
 * the stored, underline-free content); putBack restores them. */
function takeOut(editor: Editor, st: State): void {
  putBack(editor, st);
  const sel = nativeSel(editor);
  if (!sel) return;
  const r = sel.getRangeAt(0);
  const blocks = new Set([blockOf(editor, r.startContainer), blockOf(editor, r.endContainer)]);
  const all = listFixes(editor);
  const pending: NonNullable<State["pending"]> = [];
  for (const b of blocks) {
    if (!b || !b.querySelector(FIX_SEL)) continue;
    const fixes = all.filter(f => f.block === b).map(specOf);
    keepSel(editor, b, () => unwrapAll(b, FIX_SEL));
    pending.push({ block: b, text: textMap(b, isBlockOf(editor)).text, fixes });
  }
  if (pending.length) { st.pending = pending; queueMicrotask(() => putBack(editor, st)); }
}

function putBack(editor: Editor, st: State): void {
  const p = st.pending;
  st.pending = null;
  if (!p) return;
  for (const { block, text, fixes } of p) {
    if (block.isConnected && textMap(block, isBlockOf(editor)).text === text) setFixes(editor, st, block, fixes);
  }
}

/** Every underlined autocorrect fix in the editor, in document order. 
 * @param editor - a TinyMCE editor with the plugin
 * @returns one {@link EditorFix} per underlined word
 *
 * @category Functions
 */
export function listFixes(editor: Editor): EditorFix[] {
  const st = states.get(editor);
  if (st?.pending) putBack(editor, st);
  const body = editor.getBody();
  if (!body) return [];
  const byId = new Map<string, HTMLElement[]>();
  for (const el of Array.from(body.querySelectorAll<HTMLElement>(FIX_SEL))) {
    const id = el.getAttribute(FIX_ATTR)!;
    (byId.get(id) ?? byId.set(id, []).get(id)!).push(el);
  }
  const out: EditorFix[] = [];
  for (const [id, els] of byId) {
    const block = blockOf(editor, els[0]);
    if (!block) continue;
    const m = textMap(block, isBlockOf(editor));
    const first = els[0], last = els[els.length - 1];
    const idx = (n: Node) => Array.prototype.indexOf.call(n.parentNode!.childNodes, n);
    const from = offsetOf(m, first.parentNode!, idx(first));
    const to = offsetOf(m, last.parentNode!, idx(last) + 1);
    const kind = (first.getAttribute("data-ym-kind") || undefined) as FixKind | undefined;
    out.push({ id, block, from, to, before: m.text.slice(from, to), after: first.getAttribute("data-ym-after") ?? "", ...(kind ? { kind } : {}) });
  }
  return out;
}

/** How many autocorrect suggestions are underlined. 
 * @param editor - a TinyMCE editor with the plugin
 *
 * @category Functions
 */
export function mendHas(editor: Editor): number { return listFixes(editor).length; }

/** Make the given fixes (all in one undo level), keeping the caret where it was in the text and the other
 * underlines of those blocks. */
function applyFixes(editor: Editor, fixes: EditorFix[]): number {
  const st = states.get(editor);
  if (st) clearGhost(st);
  const live = fixes.filter(f => f.block.isConnected && f.after);
  if (!live.length) return 0;
  const blocks = new Map<HTMLElement, EditorFix[]>();
  for (const f of live) (blocks.get(f.block) ?? blocks.set(f.block, []).get(f.block)!).push(f);
  const ids = new Set(live.map(f => f.id));
  const rest = new Map<HTMLElement, FixSpec[]>();
  for (const f of listFixes(editor)) if (blocks.has(f.block) && !ids.has(f.id)) (rest.get(f.block) ?? rest.set(f.block, []).get(f.block)!).push(specOf(f));
  // underline-free blocks before the undo level starts, so TinyMCE's caret bookmarks match the stored levels
  for (const block of blocks.keys()) keepSel(editor, block, () => unwrapAll(block, FIX_SEL));
  editor.undoManager.transact(() => {
    for (const [block, fs] of blocks) {
      const saved = saveSel(editor, block);
      const others = rest.get(block) ?? [];
      for (const f of fs.sort((x, y) => y.from - x.from)) {
        replaceText(editor, block, f.from, f.to, f.after);
        const delta = f.after.length - (f.to - f.from);
        if (saved) for (const k of ["s", "e"] as const) {
          if (saved[k] >= f.to) saved[k] += delta;
          else if (saved[k] > f.from) saved[k] = f.from + f.after.length;
        }
        for (const o of others) if (o.start >= f.to) { o.start += delta; o.end += delta; }
      }
      restoreSel(editor, block, saved);
    }
  });
  if (st) for (const [block, specs] of rest) setFixes(editor, st, block, specs);
  editor.nodeChanged();
  return live.length;
}

/** Make one underlined fix (e.g. from onFixClick). Returns false when it is no longer underlined. 
 * @param editor - the editor the fix is in
 * @param fix - the fix, e.g. from `onFixClick` or {@link listFixes}
 *
 * @category Functions
 */
export function acceptFix(editor: Editor, fix: EditorFix): boolean {
  const now = listFixes(editor).find(f => f.id === fix.id);
  if (!now || now.before !== fix.before) return false;
  return applyFixes(editor, [now]) > 0;
}

/** Apply every underlined autocorrect suggestion in the editor, as one undo level. Returns how many words changed. 
 * @param editor - a TinyMCE editor with the plugin
 *
 * @category Functions
 */
export function applyCorrections(editor: Editor): number {
  return applyFixes(editor, listFixes(editor));
}

/** Keep this word as typed from now on (the client's ignore()) and remove its underlines. 
 * @param editor - the editor the fix is in
 * @param fix - the fix, e.g. from `onFixClick` or {@link listFixes}
 *
 * @category Functions
 */
export async function ignoreFix(editor: Editor, fix: EditorFix): Promise<void> {
  const o = optionsOf(editor);
  const c = await clientOf(o);
  await c.ignore?.(fix.before, langOf(o));
  const word = fix.before.toLowerCase();
  for (const f of listFixes(editor)) {
    if (f.before.toLowerCase() !== word) continue;
    keepSel(editor, f.block, () => unwrapAll(f.block, `[${FIX_ATTR}="${f.id}"]`));
  }
}

// ---------------------------------------------------------------------------------------------------------------
// punctuation and translation

interface Part { block: HTMLElement; s: number; e: number; text: string }

/** The text to work on: the selected part of every selected block, or the caret's whole block. */
function selectedParts(editor: Editor): Part[] {
  const sel = nativeSel(editor);
  if (!sel) return [];
  const r = sel.getRangeAt(0);
  const isBlock = isBlockOf(editor);
  let blocks: HTMLElement[];
  if (r.collapsed) {
    const b = blockOf(editor, r.startContainer);
    blocks = b ? [b] : [];
  } else {
    const body = editor.getBody();
    blocks = (editor.selection.getSelectedBlocks() as HTMLElement[]).filter(b => b !== body && body.contains(b) && r.intersectsNode(b));
    if (!blocks.length) { const b = blockOf(editor, r.startContainer); blocks = b ? [b] : []; }
  }
  const parts: Part[] = [];
  for (const block of new Set(blocks)) {
    const m = textMap(block, isBlock);
    let s = 0, e = m.text.length;
    if (!r.collapsed) {
      if (block.contains(r.startContainer)) s = offsetOf(m, r.startContainer, r.startOffset);
      if (block.contains(r.endContainer)) e = offsetOf(m, r.endContainer, r.endOffset);
    }
    const text = m.text.slice(s, e);
    if (s < e && text.trim()) parts.push({ block, s, e, text });
  }
  return parts;
}

/** Replace each part with its new text in one undo level, unless the editor content changed since `snapshot`. */
function replaceParts(editor: Editor, parts: Part[], outs: string[], snapshot: string): boolean {
  if (editor.removed || editor.getContent() !== snapshot) return false;   // edited meanwhile: do not overwrite
  const isBlock = isBlockOf(editor);
  if (parts.some(p => !p.block.isConnected || textMap(p.block, isBlock).text.slice(p.s, p.e) !== p.text)) return false;
  const st = states.get(editor);
  if (st) { clearGhost(st); putBack(editor, st); }
  // underline-free blocks before the undo level starts, so TinyMCE's caret bookmarks match the stored levels
  for (const p of new Set(parts.map(p => p.block))) keepSel(editor, p, () => unwrapAll(p, FIX_SEL));
  editor.undoManager.transact(() => {
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      unwrapAll(p.block, FIX_SEL);
      replaceText(editor, p.block, p.s, p.e, outs[i]);
    }
    const last = parts[parts.length - 1];
    restoreSel(editor, last.block, { s: last.s + outs[outs.length - 1].length, e: 0, collapsed: true });
  });
  editor.nodeChanged();
  if (st) scheduleMend(editor, st);
  return true;
}

/** Put back punctuation and capitals in the selection, or in the current block when nothing is selected. Each block
 * is done on its own; inline formatting inside the changed text is replaced by plain text. Nothing changes if the
 * content is edited while the model runs. Returns whether the text was changed. 
 * @param editor - a TinyMCE editor with the plugin
 *
 * @category Functions
 */
export async function restorePunctuation(editor: Editor): Promise<boolean> {
  const o = optionsOf(editor);
  const parts = selectedParts(editor);
  if (!parts.length) return false;
  const snapshot = editor.getContent();
  try {
    const c = await clientOf(o);
    const outs: string[] = [];
    for (const p of parts) outs.push(await c.punct(p.text, langOf(o)));
    return replaceParts(editor, parts, outs, snapshot);
  } catch (e) { report(o, e); return false; }
}

/** Replace the selection, or the current block when nothing is selected, with its translation. Each block in the
 * range is translated on its own and keeps its place; inline formatting inside a translated block is replaced by
 * plain text. Nothing changes if the content is edited while the translation runs. All of it is one undo level.
 * Returns whether the text was changed. 
 * @param editor - a TinyMCE editor with the plugin
 * @param req - the target language and translate options, e.g. `{ to: "fra_Latn" }`
 *
 * @category Functions
 */
export async function translateSelection(editor: Editor, req: TranslateRequest): Promise<boolean> {
  const o = optionsOf(editor);
  const parts = selectedParts(editor);
  if (!parts.length) return false;
  const snapshot = editor.getContent();
  try {
    if (!req || !req.to) throw new Error("yellowmistTranslate needs { to }, e.g. { to: \"fra_Latn\" }");
    const c = await clientOf(o);
    if (!c.translate) throw new Error("this client has no translate(); yellowmist 0.3.0 or later is needed");
    const src = req.from ?? langOf(o);
    const outs: string[] = [];
    for (const p of parts) outs.push(await c.translate(p.text, { ...req, from: src }));   // one at a time: one model in use
    return replaceParts(editor, parts, outs, snapshot);
  } catch (e) { report(o, e); return false; }
}

// ---------------------------------------------------------------------------------------------------------------
// wiring

function stripHtml(html: string, doc: Document): string {
  if (!html || !html.includes(FIX_ATTR)) return html;
  const d = doc.implementation.createHTMLDocument("");
  d.body.innerHTML = html;
  unwrapAll(d.body, FIX_SEL);
  return d.body.innerHTML;
}

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "AltGraph", "Fn", "OS"]);
const NON_CONTENT_COMMANDS = /^(mceFocus|SelectAll|mceRepaint|mceAddUndoLevel|mceEndUndoLevel|mceBeginUndoLevel|Undo|Redo|mceToggleVisualAid|Copy|yellowmist)/i;

const changesText = (e: KeyboardEvent) =>
  (e.key.length === 1 && !e.ctrlKey && !e.metaKey) || ["Backspace", "Delete", "Enter", "Process", "Unidentified"].includes(e.key);

/** Set up YellowMIST on one editor (the plugin calls this).
 * @internal */
export function setup(editor: Editor): void {
  const st: State = {
    o: optionsOf(editor), ghost: null, ghostText: "", ghostSeq: 0, ghostTimer: null, caretKey: "", caretBlock: null,
    mendSeq: 0, mendTimer: null, composing: false, nextId: 0, pending: null,
  };
  states.set(editor, st);
  editor.contentStyles.push(yellowMistContentCss);   // defaults; content_css and content_style load later and win

  editor.on("keydown", (e: any) => {
    if (st.ghost && !st.ghost.isConnected) clearGhost(st);
    if (st.ghost) {
      const plain = !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
      if (e.key === "Tab" && plain) { e.preventDefault(); e.stopImmediatePropagation(); acceptGhost(editor, st); return; }
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); clearGhost(st); return; }
      if (!MODIFIERS.has(e.key)) clearGhost(st);
    }
    if (changesText(e)) { putBack(editor, st); stripCaretBlock(editor); }
  }, true);
  editor.on("mousedown blur", () => clearGhost(st));
  editor.on("compositionstart", () => { st.composing = true; clearGhost(st); });
  editor.on("compositionend", () => { st.composing = false; onCaret(editor, st); scheduleMend(editor, st); });
  editor.on("input keyup mouseup SelectionChange NodeChange", () => { if (!st.composing) onCaret(editor, st); });

  editor.on("input Undo Redo SetContent", () => scheduleMend(editor, st));
  editor.on("BeforeExecCommand", (e: any) => { if (!NON_CONTENT_COMMANDS.test(e.command)) { clearGhost(st); putBack(editor, st); stripCaretBlock(editor); } }, true);
  editor.on("ExecCommand", (e: any) => { if (!NON_CONTENT_COMMANDS.test(e.command)) scheduleMend(editor, st); });

  // undo levels never keep underlines. When a new level is about to be stored, the selection's blocks lose their
  // underlines for that moment, so the caret bookmark TinyMCE takes matches the stored content; they come back as
  // soon as the level is stored (AddUndo), or in a microtask when no level was added.
  editor.on("BeforeAddUndo", (e: any) => {
    const lv = e.level, doc = editor.getDoc();
    if (Array.isArray(lv.fragments)) lv.fragments = lv.fragments.map((f: string) => stripHtml(f, doc));
    if (typeof lv.content === "string") lv.content = stripHtml(lv.content, doc);
    const text = (l: any) => (l ? (Array.isArray(l.fragments) ? l.fragments.join("") : l.content) : null);
    if (text(e.lastLevel) !== text(lv)) takeOut(editor, st);
  });
  editor.on("AddUndo", () => putBack(editor, st));

  editor.on("click", (e: any) => {
    const target = e.target as Element | null;
    const el = target?.closest?.(FIX_SEL);
    if (!el || !st.o.onFixClick) return;
    const id = el.getAttribute(FIX_ATTR);
    const fix = listFixes(editor).find(f => f.id === id);
    if (!fix) return;
    const els = Array.from(editor.getBody().querySelectorAll(`[${FIX_ATTR}="${id}"]`));
    const rects = els.map(x => x.getBoundingClientRect());
    const frame = editor.inline ? null : editor.iframeElement?.getBoundingClientRect();
    const dx = frame ? frame.left + (editor.iframeElement!.clientLeft || 0) : 0, dy = frame ? frame.top + (editor.iframeElement!.clientTop || 0) : 0;
    st.o.onFixClick(fix, {
      left: Math.min(...rects.map(r => r.left)) + dx, right: Math.max(...rects.map(r => r.right)) + dx,
      top: Math.min(...rects.map(r => r.top)) + dy, bottom: Math.max(...rects.map(r => r.bottom)) + dy,
    }, editor);
  });

  editor.on("remove", () => {
    if (st.ghostTimer) clearTimeout(st.ghostTimer);
    if (st.mendTimer) clearTimeout(st.mendTimer);
    st.ghostSeq++; st.mendSeq++;
  });
}
