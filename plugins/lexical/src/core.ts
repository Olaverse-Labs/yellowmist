/**
 * YellowMIST for Lexical: on-device writing help in 100+ languages.
 *
 *   ghost text   next-word / phrase suggestion at the caret while typing; Tab accepts, Escape dismisses
 *   autocorrect  after a pause, words YellowMIST Mend would change are underlined, coloured by kind (ym-spelling,
 *                ym-context, ym-accents); hover shows the fix, onFixClick lets you show a menu (acceptFix,
 *                ignoreFix); applyCorrections() applies them all. Nothing is changed silently while you type.
 *   punctuation  restorePunctuation() puts back punctuation and capitals in the selection or current paragraph
 *   translation  translateSelection({ to: "fra_Latn" }) replaces the selection or current paragraph with its
 *                translation (from the document's language; each paragraph translated on its own)
 *
 * Ghost text and underlines are drawn in an overlay layer outside the contenteditable, positioned from DOM ranges.
 * They are never Lexical nodes, so they never reach the editor state, its JSON, HTML export, undo history or
 * collaboration.
 */
import {
  $createRangeSelection, $getNodeByKey, $getSelection, $isElementNode, $isRangeSelection, $isRootOrShadowRoot,
  $isTextNode, $setSelection, COMMAND_PRIORITY_EDITOR, COMMAND_PRIORITY_HIGH, createCommand, KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  type EditorState, type ElementNode, type LexicalCommand, type LexicalEditor, type LexicalNode, type NodeKey,
  type PointType,
} from "lexical";

/**
 * The kinds of autocorrect fix: `"spelling"` (a typo), `"context"` (a real word used wrongly), `"accents"`
 * (missing tone marks or accents).
 *
 * @category Types
 */
export type FixKind = "spelling" | "context" | "accents";

/**
 * One underlined autocorrect fix. Offsets count UTF-16 code units in the text of one block (paragraph, heading,
 * list item...), the way `node.getTextContent()` reads it.
 *
 * @category Types
 */
export interface EditorFix {
  /** the Lexical key of the block (paragraph, heading, list item...) the fix is in */
  key: NodeKey;
  /** where the word starts in the block's text */
  from: number;
  /** where the word ends in the block's text (exclusive) */
  to: number;
  /** the text as typed */
  before: string;
  /** the suggested text */
  after: string;
  /** what kind of fix it is, when the client says */
  kind?: FixKind;
}

/**
 * A next-word suggestion, as the client's `suggest` returns it.
 *
 * @category Types
 */
export interface ClientSuggestion {
  /** the suggested text, inserted as is after the caret ("" for none) */
  text: string;
  /** where it came from (the model, or the word-list fallback) */
  source: string;
  /** how sure the model is */
  score: number;
}

/**
 * A whole-text autocorrect result, as the client's `mend` returns it.
 *
 * @category Types
 */
export interface ClientMendResult {
  /** the text after the changes the model is sure of */
  text: string;
  /** the text with every suggested change; compared word by word for the underlines */
  suggestion: string;
  /** how the text was handled */
  mode: string;
}

/**
 * One positioned fix, as the client's `check` returns it. Offsets count UTF-16 code units in the checked text.
 *
 * @category Types
 */
export interface ClientFix {
  /** where the word starts */
  start: number;
  /** where the word ends (exclusive) */
  end: number;
  /** the text as typed */
  before: string;
  /** the suggested text */
  after: string;
  /** what kind of fix it is */
  kind: FixKind;
}

/**
 * Where the models run: the `yellowmist` package by default, or an object with the same functions that forwards
 * to a Web Worker.
 *
 * @category Types
 */
export interface YellowMistClient {
  /** next-word suggestion for the text before the caret */
  suggest(text: string, lang: string, opts?: { eagerness?: number; fallback?: boolean }): Promise<ClientSuggestion>;
  /** the whole-text autocorrect; used for the underlines when `check` is missing */
  mend(text: string, lang: string, opts?: { eagerness?: number }): Promise<ClientMendResult>;
  /** punctuation and capitals; used by restorePunctuation */
  punct(text: string, lang: string): Promise<string>;
  /** positioned fixes (yellowmist 0.1.24+); used for the underlines when present */
  check?(text: string, lang: string, opts?: { eagerness?: number; kinds?: FixKind[] }): Promise<ClientFix[]>;
  /** keep a word as typed from now on (yellowmist 0.1.24+); used by ignoreFix */
  ignore?(word: string, lang?: string): unknown;
  /** translation (yellowmist 0.3.0+); used by translateSelection */
  translate?(text: string, opts: TranslateRequest & { from: string }): Promise<string>;
}

/**
 * What translateSelection translates into, and how (the yellowmist translate options).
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

/**
 * Where an underlined word is on screen, in viewport (client) coordinates.
 *
 * @category Types
 */
export interface FixRect {
  /** left edge */
  left: number;
  /** right edge */
  right: number;
  /** top edge */
  top: number;
  /** bottom edge */
  bottom: number;
}

/**
 * Settings for {@link registerYellowMist} and `<YellowMistPlugin />`.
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
  /** ms after typing stops before checking the paragraph (default 800) */
  correctDelay?: number;
  /** called with any model error (download failed, unsupported language...); default console.warn */
  onError?: (e: unknown) => void;
  /** which autocorrect fixes to underline (default all): "spelling", "context", "accents" */
  kinds?: FixKind[] | (() => FixKind[]);
  /** the word-list fallback for ghost text (default true) */
  fallback?: boolean | (() => boolean);
  /** called when an underlined word is clicked, with the fix and where it is on screen (e.g. to show a menu with
   * acceptFix / ignoreFix) */
  onFixClick?: (fix: EditorFix, rect: FixRect, editor: LexicalEditor) => void;
}

/**
 * Put every underlined fix in. Payload: none. Handled while {@link registerYellowMist} is active.
 *
 * @category Commands
 */
export const APPLY_CORRECTIONS_COMMAND: LexicalCommand<void> = createCommand("YELLOWMIST_APPLY_CORRECTIONS");
/**
 * Restore punctuation in the selection or current paragraph (asynchronous). Payload: none.
 *
 * @category Commands
 */
export const RESTORE_PUNCTUATION_COMMAND: LexicalCommand<void> = createCommand("YELLOWMIST_RESTORE_PUNCTUATION");
/**
 * Translate the selection or current paragraph (asynchronous). Payload: a {@link TranslateRequest}.
 *
 * @category Commands
 */
export const TRANSLATE_SELECTION_COMMAND: LexicalCommand<TranslateRequest> = createCommand("YELLOWMIST_TRANSLATE_SELECTION");

// ---------------------------------------------------------------------------------------------------------------
// option helpers

const val = <T,>(v: T | (() => T) | undefined): T | undefined => (typeof v === "function" ? (v as () => T)() : v);
const langOf = (o: YellowMistOptions): string => val(o.lang) ?? "eng_Latn";
const report = (o: YellowMistOptions, e: unknown): void => { (o.onError ?? console.warn)(e); };

function eagerOf(o: YellowMistOptions): { eagerness?: number } {
  const e = val(o.eagerness) ?? 0.5;
  return e === null ? {} : { eagerness: e };
}

let defaultClient: Promise<YellowMistClient> | null = null;
function loadDefault(): Promise<YellowMistClient> {
  if (!defaultClient) defaultClient = import("yellowmist").then((ym: any) => ({ suggest: ym.suggest, mend: ym.mend, punct: ym.punct, check: ym.check, ignore: ym.ignore, translate: ym.translate }));
  return defaultClient;
}
const clientOf = async (o: YellowMistOptions): Promise<YellowMistClient> => o.client ?? (await loadDefault());

/** Hard line breaks read as "\n" in Lexical; the models get a space there (as the TipTap plugin sends). */
const plain = (s: string): string => s.replace(/\n/g, " ");

// ---------------------------------------------------------------------------------------------------------------
// block text and offsets (call inside editor.read / editor.update)

interface Seg { key: NodeKey; start: number; end: number; text: boolean }
interface BlockMap { text: string; segs: Seg[]; spans: Map<NodeKey, [number, number]> }

function $isLeafBlock(n: LexicalNode | null): n is ElementNode {
  return $isElementNode(n) && !n.isInline() && !$isRootOrShadowRoot(n)
    && n.getChildren().every(c => !($isElementNode(c) && !c.isInline()));
}

const isLeaf = (x: LexicalNode | null): boolean => $isLeafBlock(x);   // no narrowing to never when negated

function $blockOf(n: LexicalNode | null): ElementNode | null {
  let x = n;
  while (x && !($isElementNode(x) && !x.isInline())) x = x.getParent();
  return $isLeafBlock(x) ? x : null;
}

function $pointBlock(p: PointType): ElementNode | null {
  let n: LexicalNode | null = p.getNode();
  if (p.type === "element" && $isElementNode(n) && !n.isInline() && !isLeaf(n)) {
    const kids = n.getChildren();
    n = kids[Math.min(p.offset, kids.length - 1)] ?? null;
    while ($isElementNode(n) && !n.isInline() && !isLeaf(n)) n = n.getFirstChild();
  }
  return $blockOf(n);
}

/** The block's text (leaf nodes in order) with where each node's text starts and ends. */
function $map(block: ElementNode): BlockMap {
  let text = "";
  const segs: Seg[] = [];
  const spans = new Map<NodeKey, [number, number]>();
  const walk = (n: LexicalNode): void => {
    const s = text.length;
    if ($isElementNode(n)) for (const c of n.getChildren()) walk(c);
    else {
      text += n.getTextContent();
      segs.push({ key: n.getKey(), start: s, end: text.length, text: $isTextNode(n) });
    }
    spans.set(n.getKey(), [s, text.length]);
  };
  for (const c of block.getChildren()) walk(c);
  spans.set(block.getKey(), [0, text.length]);
  return { text, segs, spans };
}

function $offsetOf(m: BlockMap, p: PointType): number | null {
  const sp = m.spans.get(p.key);
  if (!sp) return null;
  if (p.type === "text") return sp[0] + p.offset;
  const n = p.getNode();
  if (!$isElementNode(n)) return p.offset === 0 ? sp[0] : sp[1];
  const c = n.getChildAtIndex(p.offset);
  return c ? (m.spans.get(c.getKey())?.[0] ?? sp[1]) : sp[1];
}

/** Point `p` at offset `off` of the block's text. At a boundary between two text nodes, a start point goes into
 * the next node and an end point stays in the previous one. */
function $setPoint(m: BlockMap, block: ElementNode, p: PointType, off: number, isEnd: boolean): void {
  const hits = m.segs.filter(s => s.text && s.start <= off && off <= s.end);
  const t = isEnd ? hits[0] : hits[hits.length - 1];
  if (t) { p.set(t.key, off - t.start, "text"); return; }
  const s = m.segs.find(x => x.start <= off && off <= x.end);
  const node = s ? $getNodeByKey(s.key) : null;
  const parent = node?.getParent();
  if (node && parent) { p.set(parent.getKey(), node.getIndexWithinParent() + (s && off >= s.end && s.end > s.start ? 1 : 0), "element"); return; }
  p.set(block.getKey(), off > 0 ? block.getChildrenSize() : 0, "element");
}

/** Replace [from, to) of a block's text with `text`, keeping the formatting of the first replaced character. */
function $replace(key: NodeKey, from: number, to: number, text: string): boolean {
  const block = $getNodeByKey(key);
  if (!$isLeafBlock(block)) return false;
  const m = $map(block);
  const sel = $createRangeSelection();
  $setPoint(m, block, sel.anchor, from, false);
  $setPoint(m, block, sel.focus, to, true);
  const an = sel.anchor.getNode();
  if ($isTextNode(an)) { sel.format = an.getFormat(); sel.style = an.getStyle(); }
  $setSelection(sel);
  sel.insertText(text);
  return true;
}

function $collapseAt(key: NodeKey, off: number): void {
  const block = $getNodeByKey(key);
  if (!$isLeafBlock(block)) return;
  const m = $map(block);
  const sel = $createRangeSelection();
  $setPoint(m, block, sel.anchor, off, true);
  $setPoint(m, block, sel.focus, off, true);
  $setSelection(sel);
}

interface Spot { key: NodeKey; off: number }

function $spot(p: PointType): Spot | null {
  const b = $pointBlock(p);
  if (!b) return null;
  const off = $offsetOf($map(b), p);
  return off === null ? null : { key: b.getKey(), off };
}

/** The caret block, its text before the caret, when the caret is collapsed at the end of the block's text. */
function $caretAtEnd(): { key: NodeKey; off: number; before: string } | null {
  const sel = $getSelection();
  if (!$isRangeSelection(sel) || !sel.isCollapsed()) return null;
  const b = $pointBlock(sel.anchor);
  if (!b) return null;
  const m = $map(b);
  const off = $offsetOf(m, sel.anchor);
  if (off === null || m.text.slice(off).trim()) return null;     // only suggest at the end of the line
  return { key: b.getKey(), off, before: m.text.slice(0, off) };
}

interface Part { key: NodeKey; from: number; to: number; text: string }

/** The selected part of each block in the selection; the whole caret block when nothing is selected. */
function $parts(): Part[] {
  const sel = $getSelection();
  if (!$isRangeSelection(sel)) return [];
  if (sel.isCollapsed()) {
    const b = $pointBlock(sel.anchor);
    if (!b) return [];
    const t = $map(b).text;
    return t.trim() ? [{ key: b.getKey(), from: 0, to: t.length, text: t }] : [];
  }
  const [start, end] = sel.isBackward() ? [sel.focus, sel.anchor] : [sel.anchor, sel.focus];
  const sb = $pointBlock(start), eb = $pointBlock(end);
  const blocks: ElementNode[] = [];
  const seen = new Set<NodeKey>();
  const add = (b: ElementNode | null, front = false) => {
    if (!b || seen.has(b.getKey())) return;
    seen.add(b.getKey());
    if (front) blocks.unshift(b); else blocks.push(b);
  };
  for (const n of sel.getNodes()) add($isLeafBlock(n) ? n : $blockOf(n));
  add(sb, true); add(eb);
  const out: Part[] = [];
  for (const b of blocks) {
    const m = $map(b);
    const from = sb && b.is(sb) ? ($offsetOf(m, start) ?? 0) : 0;
    const to = eb && b.is(eb) ? ($offsetOf(m, end) ?? m.text.length) : m.text.length;
    const text = m.text.slice(from, to);
    if (from < to && text.trim()) out.push({ key: b.getKey(), from, to, text });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// per-editor state

interface StoredFix { from: number; to: number; before: string; after: string; kind?: FixKind }
interface Ghost { key: NodeKey; off: number; text: string }
interface Instance {
  o: YellowMistOptions;
  fixes: Map<NodeKey, { text: string; list: StoredFix[] }>;
  ghost: Ghost | null;
  render: () => void;
}

const instances = new WeakMap<LexicalEditor, Instance>();

/** Is the content of the editor changed by this update (not only the selection)? */
const contentChanged = (p: { dirtyElements: Map<NodeKey, unknown>; dirtyLeaves: Set<NodeKey> }): boolean =>
  p.dirtyElements.size > 0 || p.dirtyLeaves.size > 0;

/** Keep fixes in step with edits: shift those after the changed text, drop those inside it. */
function remapFixes(inst: Instance, state: EditorState): void {
  state.read(() => {
    for (const [key, e] of [...inst.fixes]) {
      const b = $getNodeByKey(key);
      if (!$isLeafBlock(b) || !b.isAttached()) { inst.fixes.delete(key); continue; }
      const t = $map(b).text;
      if (t === e.text) continue;
      const n = Math.min(t.length, e.text.length);
      let p = 0;
      while (p < n && t[p] === e.text[p]) p++;
      let s = 0;
      while (s < n - p && t[t.length - 1 - s] === e.text[e.text.length - 1 - s]) s++;
      const oldEnd = e.text.length - s, d = t.length - e.text.length;
      e.list = e.list.filter(f => f.to <= p || f.from >= oldEnd).map(f => (f.from >= oldEnd ? { ...f, from: f.from + d, to: f.to + d } : f));
      e.text = t;
      if (!e.list.length) inst.fixes.delete(key);
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// overlay drawing

interface Box { left: number; top: number; right: number; bottom: number; text: string; el: Element }

const CLUSTER = /\P{M}\p{M}*|\p{M}+/gu;

/** On-screen boxes (one per line) of [a, b) of a DOM text node, with the characters on each line. */
function textBoxes(tn: Text, a: number, b: number, el: Element): Box[] {
  const doc = tn.ownerDocument;
  const r = doc.createRange();
  const out: Box[] = [];
  let cur: Box | null = null;
  const piece = tn.data.slice(a, b);
  for (const m of piece.matchAll(CLUSTER)) {
    const i = a + (m.index ?? 0);
    r.setStart(tn, i); r.setEnd(tn, i + m[0].length);
    const q = r.getBoundingClientRect();
    if (!q.width && !q.height) continue;
    if (cur && Math.abs(q.top - cur.top) < Math.max(2, (cur.bottom - cur.top) / 2)) {
      cur.left = Math.min(cur.left, q.left); cur.right = Math.max(cur.right, q.right);
      cur.bottom = Math.max(cur.bottom, q.bottom); cur.text += m[0];
    } else {
      cur = { left: q.left, right: q.right, top: q.top, bottom: q.bottom, text: m[0], el };
      out.push(cur);
    }
  }
  return out;
}

function firstText(el: Node): Text | null {
  if (el.nodeType === 3) return el as Text;
  const w = (el.ownerDocument ?? document).createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  return w.nextNode() as Text | null;
}

function copyFont(from: Element, s: CSSStyleDeclaration): void {
  const cs = (from.ownerDocument.defaultView ?? window).getComputedStyle(from);
  s.fontFamily = cs.fontFamily; s.fontSize = cs.fontSize; s.fontWeight = cs.fontWeight; s.fontStyle = cs.fontStyle;
  s.letterSpacing = cs.letterSpacing; s.fontVariant = cs.fontVariant; s.direction = cs.direction;
}

/** The part of the viewport where the editor's text can be seen (inside every scrolling ancestor). */
function visibleArea(root: HTMLElement): { left: number; top: number; right: number; bottom: number } {
  const r = root.getBoundingClientRect();
  let { left, top, right, bottom } = r;
  const win = root.ownerDocument.defaultView ?? window;
  for (let p = root.parentElement; p && p !== root.ownerDocument.body; p = p.parentElement) {
    const cs = win.getComputedStyle(p);
    if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
    const q = p.getBoundingClientRect();
    left = Math.max(left, q.left); top = Math.max(top, q.top); right = Math.min(right, q.right); bottom = Math.min(bottom, q.bottom);
  }
  return { left, top, right, bottom };
}

// ---------------------------------------------------------------------------------------------------------------
// registration

/**
 * Turn on YellowMIST in a Lexical editor: ghost text, autocorrect underlines and the YellowMIST commands. Works
 * with any Lexical setup (rich text or plain text). Import `yellowmist-lexical/style.css` for the default look.
 *
 * @param editor - the Lexical editor
 * @param options - the settings; functions (`lang`, `eagerness`, `kinds`, `fallback`) are read on every call
 * @returns a function that turns it off again and removes everything it drew
 *
 * @example
 * ```js
 * const unregister = registerYellowMist(editor, { lang: "yor_Latn" });
 * ```
 *
 * @category Setup
 */
export function registerYellowMist(editor: LexicalEditor, options: YellowMistOptions = {}): () => void {
  const o = options;
  const wantGhost = o.ghostText ?? true, wantMend = o.autocorrect ?? true;
  let root: HTMLElement | null = null;
  let layer: HTMLElement | null = null;
  let boxes: { fix: EditorFix; left: number; top: number; right: number; bottom: number }[] = [];
  let frame = 0, sTimer: ReturnType<typeof setTimeout> | null = null, mTimer: ReturnType<typeof setTimeout> | null = null;
  let sSeq = 0, mSeq = 0, version = 0;
  let titleSaved = false, titleBefore: string | null = null;

  const draw = (): void => {
    frame = 0;
    if (!layer || !root || !root.isConnected) return;
    const doc = root.ownerDocument, win = doc.defaultView ?? window;
    const sx = win.scrollX, sy = win.scrollY;
    const area = visibleArea(root);
    const seen = (b: { left: number; top: number; right: number; bottom: number }) =>
      b.right >= area.left && b.left <= area.right && b.bottom >= area.top && b.top <= area.bottom;
    layer.textContent = "";
    boxes = [];
    const place = (s: HTMLElement, b: Box) => {
      copyFont(b.el, s.style);
      const h = b.bottom - b.top;
      Object.assign(s.style, { position: "absolute", left: `${b.left + sx}px`, top: `${b.top + sy}px`, height: `${h}px`,
                               lineHeight: `${h}px`, whiteSpace: "pre", margin: "0", padding: "0" });
      s.setAttribute("aria-hidden", "true");
      layer!.appendChild(s);
    };
    editor.getEditorState().read(() => {
      for (const [key, e] of inst.fixes) {
        const block = $getNodeByKey(key);
        if (!$isLeafBlock(block)) continue;
        const m = $map(block);
        if (m.text !== e.text) continue;
        for (const f of e.list) {
          if (m.text.slice(f.from, f.to) !== f.before) continue;
          const fix: EditorFix = { key, ...f };
          for (const sg of m.segs) {
            if (!sg.text || sg.end <= f.from || sg.start >= f.to) continue;
            const el = editor.getElementByKey(sg.key);
            const tn = el && firstText(el);
            if (!el || !tn) continue;
            const a = Math.max(f.from, sg.start) - sg.start, b = Math.min(f.to, sg.end) - sg.start;
            if (tn.data.length < b) continue;
            for (const bx of textBoxes(tn, a, b, tn.parentElement ?? el)) {
              if (!seen(bx)) continue;
              const s = doc.createElement("span");
              s.className = `ym-mend${f.kind ? " ym-" + f.kind : ""}`;
              s.title = `${f.kind ?? "YellowMIST"}: ${f.after}`;
              s.textContent = bx.text;
              s.style.color = "transparent";
              place(s, bx);
              boxes.push({ fix, left: bx.left + sx, top: bx.top + sy, right: bx.right + sx, bottom: bx.bottom + sy });
            }
          }
        }
      }
      const g = inst.ghost;
      if (!g) return;
      const block = $getNodeByKey(g.key);
      if (!$isLeafBlock(block)) return;
      const m = $map(block);
      let at: Box | null = null;
      const ds = doc.getSelection();
      if (ds && ds.rangeCount && ds.isCollapsed && ds.anchorNode && root!.contains(ds.anchorNode)) {
        const rs = ds.getRangeAt(0).getClientRects();
        const q = rs[rs.length - 1];
        const host = ds.anchorNode.nodeType === 3 ? ds.anchorNode.parentElement : (ds.anchorNode as Element);
        if (q && host && q.height) at = { left: q.right, right: q.right, top: q.top, bottom: q.bottom, text: "", el: host };
      }
      if (!at) {                                    // from the last character before the caret
        const sg = [...m.segs].reverse().find(x => x.text && x.start < g.off);
        const el = sg && editor.getElementByKey(sg.key);
        const tn = el && firstText(el);
        if (sg && el && tn) {
          const bs = textBoxes(tn, 0, Math.min(tn.data.length, g.off - sg.start), tn.parentElement ?? el);
          const last = bs[bs.length - 1];
          if (last) at = { ...last, left: last.right, text: "" };
        }
      }
      if (!at || !seen(at)) return;
      const s = doc.createElement("span");
      s.className = "ym-ghost";
      s.textContent = g.text;
      place(s, at);
    });
  };
  const render = (): void => {
    if (frame || !root) return;
    const win = root.ownerDocument.defaultView ?? window;
    frame = win.requestAnimationFrame(draw);
  };

  const inst: Instance = { o, fixes: new Map(), ghost: null, render };
  instances.set(editor, inst);

  const hit = (e: MouseEvent) => boxes.find(b => e.pageX >= b.left && e.pageX <= b.right && e.pageY >= b.top && e.pageY <= b.bottom);
  const onMove = (e: MouseEvent): void => {
    if (!root) return;
    const h = hit(e);
    if (h) {
      if (!titleSaved) { titleBefore = root.getAttribute("title"); titleSaved = true; }
      root.title = `${h.fix.kind ?? "YellowMIST"}: ${h.fix.after}`;
    } else restoreTitle();
  };
  const restoreTitle = (): void => {
    if (!titleSaved || !root) return;
    if (titleBefore === null) root.removeAttribute("title"); else root.setAttribute("title", titleBefore);
    titleSaved = false;
  };
  const onClick = (e: MouseEvent): void => {
    const h = hit(e);
    if (!h || !o.onFixClick) return;
    const win = root?.ownerDocument.defaultView ?? window;
    const same = boxes.filter(b => b.fix === h.fix);
    o.onFixClick(h.fix, { left: Math.min(...same.map(b => b.left)) - win.scrollX, right: Math.max(...same.map(b => b.right)) - win.scrollX,
                          top: Math.min(...same.map(b => b.top)) - win.scrollY, bottom: Math.max(...same.map(b => b.bottom)) - win.scrollY }, editor);
  };
  let ro: ResizeObserver | null = null;
  const detach = (): void => {
    if (!root) return;
    const win = root.ownerDocument.defaultView ?? window;
    root.removeEventListener("mousemove", onMove);
    root.removeEventListener("mouseleave", restoreTitle);
    root.removeEventListener("click", onClick);
    win.removeEventListener("scroll", render, true);
    win.removeEventListener("resize", render);
    ro?.disconnect(); ro = null;
    restoreTitle();
    if (frame) win.cancelAnimationFrame(frame);
    frame = 0;
    layer?.remove(); layer = null; root = null;
  };
  const attach = (r: HTMLElement): void => {
    root = r;
    const doc = r.ownerDocument, win = doc.defaultView ?? window;
    layer = doc.createElement("div");
    layer.className = "ym-layer";
    layer.setAttribute("aria-hidden", "true");
    Object.assign(layer.style, { position: "absolute", left: "0", top: "0", width: "0", height: "0", overflow: "visible", pointerEvents: "none" });
    doc.body.appendChild(layer);
    r.addEventListener("mousemove", onMove);
    r.addEventListener("mouseleave", restoreTitle);
    r.addEventListener("click", onClick);
    win.addEventListener("scroll", render, true);
    win.addEventListener("resize", render);
    if (typeof ResizeObserver !== "undefined") { ro = new ResizeObserver(() => render()); ro.observe(r); }
    render();
  };

  const suggestLater = (state: EditorState): void => {
    const my = ++sSeq;
    if (sTimer) clearTimeout(sTimer);
    sTimer = null;
    if (!wantGhost) return;
    const at = state.read($caretAtEnd);
    if (!at || !at.before.trim()) return;
    sTimer = setTimeout(async () => {
      try {
        const c = await clientOf(o);
        const fb = val(o.fallback);
        const r = await c.suggest(plain(at.before), langOf(o), { ...eagerOf(o), ...(fb === false ? { fallback: false } : {}) });
        if (my !== sSeq || editor.getEditorState() !== state || !r?.text) return;   // stale: dropped
        inst.ghost = { key: at.key, off: at.off, text: r.text };
        render();
      } catch (e) { report(o, e); }
    }, o.suggestDelay ?? 300);
  };

  const checkLater = (): void => {
    if (mTimer) clearTimeout(mTimer);
    const my = ++mSeq;
    mTimer = setTimeout(async () => {
      const at = editor.getEditorState().read(() => {
        const sel = $getSelection();
        const b = $isRangeSelection(sel) ? $pointBlock(sel.anchor) : null;
        return b ? { key: b.getKey(), text: $map(b).text } : null;
      });
      if (!at || !at.text.trim()) return;
      const v = version;
      try {
        const c = await clientOf(o);
        const text = plain(at.text);
        let list: StoredFix[] = [];
        if (c.check) {                                    // positioned fixes with their kind
          const kinds = val(o.kinds);
          const fixes = await c.check(text, langOf(o), { ...eagerOf(o), ...(kinds ? { kinds } : {}) });
          if (my !== mSeq || version !== v) return;       // stale: dropped
          list = fixes.map(f => ({ from: f.start, to: f.end, before: at.text.slice(f.start, f.end), after: f.after, kind: f.kind }));
        } else {
          const r = await c.mend(text, langOf(o), eagerOf(o));
          if (my !== mSeq || version !== v) return;
          const a: { w: string; at: number }[] = [];
          let p = 0;
          for (const w of text.split(" ")) { a.push({ w, at: p }); p += w.length + 1; }
          const b = r.suggestion.split(" ");
          if (a.length === b.length) a.forEach((x, i) => { if (x.w && b[i] !== x.w) list.push({ from: x.at, to: x.at + x.w.length, before: x.w, after: b[i] }); });
        }
        if (list.length) inst.fixes.set(at.key, { text: at.text, list }); else inst.fixes.delete(at.key);
        render();
      } catch (e) { report(o, e); }
    }, o.correctDelay ?? 800);
  };

  const unRoot = editor.registerRootListener((r) => { detach(); if (r) attach(r); });
  const unUpdate = editor.registerUpdateListener((p) => {
    const changed = contentChanged(p);
    if (changed) { version++; remapFixes(inst, p.editorState); }
    let moved = changed;
    if (!moved) {
      const a = p.prevEditorState.read($getSelection), b = p.editorState.read($getSelection);
      moved = a && b ? !a.is(b) : a !== b;
    }
    if (moved) { inst.ghost = null; suggestLater(p.editorState); }
    if (changed && wantMend) checkLater();
    render();
  });
  const unTab = editor.registerCommand(KEY_TAB_COMMAND, (e) => {
    const g = inst.ghost;
    if (!g || e?.shiftKey) return false;
    e?.preventDefault();
    inst.ghost = null; sSeq++;
    editor.update(() => {
      const sel = $getSelection();
      if ($isRangeSelection(sel) && sel.isCollapsed()) sel.insertText(g.text);
    });
    render();
    return true;
  }, COMMAND_PRIORITY_HIGH);
  const unEsc = editor.registerCommand(KEY_ESCAPE_COMMAND, (e) => {
    if (!inst.ghost) return false;
    e?.preventDefault();
    inst.ghost = null; sSeq++;
    render();
    return true;
  }, COMMAND_PRIORITY_HIGH);
  const unApply = editor.registerCommand(APPLY_CORRECTIONS_COMMAND, () => applyCorrections(editor) > 0, COMMAND_PRIORITY_EDITOR);
  const unPunct = editor.registerCommand(RESTORE_PUNCTUATION_COMMAND, () => { void Promise.resolve().then(() => restorePunctuation(editor, o)); return true; }, COMMAND_PRIORITY_EDITOR);
  const unTr = editor.registerCommand(TRANSLATE_SELECTION_COMMAND, (req) => { void Promise.resolve().then(() => translateSelection(editor, o, req)); return true; }, COMMAND_PRIORITY_EDITOR);

  return () => {
    for (const f of [unRoot, unUpdate, unTab, unEsc, unApply, unPunct, unTr]) f();
    if (sTimer) clearTimeout(sTimer);
    if (mTimer) clearTimeout(mTimer);
    sSeq++; mSeq++;
    detach();
    if (instances.get(editor) === inst) instances.delete(editor);
  };
}

// ---------------------------------------------------------------------------------------------------------------
// fixes

/**
 * The autocorrect fixes underlined now.
 *
 * @param editor - an editor with {@link registerYellowMist} active
 * @returns every fix, block by block
 *
 * @category Autocorrect
 */
export function getFixes(editor: LexicalEditor): EditorFix[] {
  const inst = instances.get(editor);
  if (!inst) return [];
  const out: EditorFix[] = [];
  for (const [key, e] of inst.fixes) for (const f of e.list) out.push({ key, ...f });
  return out;
}

/**
 * How many autocorrect suggestions are underlined.
 *
 * @param editor - an editor with {@link registerYellowMist} active
 * @returns the number of underlined fixes
 *
 * @category Autocorrect
 */
export function mendHas(editor: LexicalEditor): number {
  return getFixes(editor).length;
}

/** Apply fixes (each still matching the text) in one update; the caret keeps its place in the text. */
function applyList(editor: LexicalEditor, inst: Instance | undefined, pick: (key: NodeKey, f: StoredFix) => boolean): number {
  let n = 0;
  const live = (): boolean => {
    const r = editor.getRootElement();
    const a = r?.ownerDocument.activeElement;
    return !!(r && a && (r === a || r.contains(a)));
  };
  const todo = new Map<NodeKey, StoredFix[]>();
  editor.getEditorState().read(() => {
    for (const [key, e] of inst?.fixes ?? []) {
      const b = $getNodeByKey(key);
      if (!$isLeafBlock(b)) continue;
      const t = $map(b).text;
      const ok = e.list.filter(f => pick(key, f) && f.after !== f.before && t.slice(f.from, f.to) === f.before);
      const clean = ok.filter((f, i) => ok.slice(0, i).every(g => g.to <= f.from || g.from >= f.to));   // no overlaps
      if (clean.length) { todo.set(key, clean); n += clean.length; }
    }
  });
  if (!n || !inst) return 0;
  editor.update(() => {
    const sel = $getSelection();
    const spots = $isRangeSelection(sel) ? [$spot(sel.anchor), $spot(sel.focus)] : null;
    const other = sel && !$isRangeSelection(sel) ? sel.clone() : null;
    for (const [key, fs] of todo) {
      for (const f of [...fs].sort((x, y) => y.from - x.from)) {
        $replace(key, f.from, f.to, f.after);
        const d = f.after.length - (f.to - f.from);
        for (const s of spots ?? []) {
          if (!s || s.key !== key) continue;
          if (s.off >= f.to) s.off += d; else if (s.off > f.from) s.off = f.from + f.after.length;
        }
      }
      const e = inst.fixes.get(key);
      const b = $getNodeByKey(key);
      if (!e || !$isLeafBlock(b)) continue;
      const done = new Set(fs);
      e.list = e.list.filter(f => !done.has(f)).map(f => {      // shift the fixes left in this block
        let shift = 0;
        for (const g of fs) if (g.to <= f.from) shift += g.after.length - (g.to - g.from);
        return { ...f, from: f.from + shift, to: f.to + shift };
      });
      e.text = $map(b).text;
      e.list = e.list.filter(f => e.text.slice(f.from, f.to) === f.before);
      if (!e.list.length) inst.fixes.delete(key);
    }
    if (spots && spots[0] && spots[1]) {
      const [a, f] = spots;
      const ab = $getNodeByKey(a.key), fb = $getNodeByKey(f.key);
      if ($isLeafBlock(ab) && $isLeafBlock(fb)) {
        const s2 = $createRangeSelection();
        $setPoint($map(ab), ab, s2.anchor, a.off, true);
        $setPoint($map(fb), fb, s2.focus, f.off, true);
        $setSelection(s2);
      }
    } else $setSelection(other);
  }, { discrete: true, ...(live() ? {} : { tag: "skip-dom-selection" }) });
  inst.render();
  return n;
}

/**
 * Apply every underlined autocorrect suggestion in the editor.
 *
 * @param editor - an editor with {@link registerYellowMist} active
 * @returns how many words changed (0 when nothing is underlined)
 *
 * @category Autocorrect
 */
export function applyCorrections(editor: LexicalEditor): number {
  return applyList(editor, instances.get(editor), () => true);
}

/**
 * Make one underlined fix (e.g. from onFixClick). Nothing changes if the word was edited since.
 *
 * @param editor - the editor the fix is in
 * @param fix - the fix, as given to onFixClick or returned by {@link getFixes}
 *
 * @category Autocorrect
 */
export function acceptFix(editor: LexicalEditor, fix: EditorFix): void {
  applyList(editor, instances.get(editor), (key, f) => key === fix.key && f.from === fix.from && f.to === fix.to && f.after === fix.after);
}

/**
 * Keep this word as typed from now on (the client's `ignore`) and remove its underlines everywhere.
 *
 * @param editor - the editor the fix is in
 * @param fix - the fix, as given to onFixClick or returned by {@link getFixes}
 * @param opts - the settings (for `client` and `lang`); default the ones given to {@link registerYellowMist}
 *
 * @category Autocorrect
 */
export async function ignoreFix(editor: LexicalEditor, fix: EditorFix, opts?: YellowMistOptions): Promise<void> {
  const inst = instances.get(editor);
  const o = opts ?? inst?.o ?? {};
  try {
    const c = await clientOf(o);
    await c.ignore?.(fix.before, langOf(o));
  } catch (e) { report(o, e); }
  if (!inst) return;
  const word = fix.before.toLowerCase();
  for (const [key, e] of [...inst.fixes]) {
    e.list = e.list.filter(f => f.before.toLowerCase() !== word);
    if (!e.list.length) inst.fixes.delete(key);
  }
  inst.render();
}

// ---------------------------------------------------------------------------------------------------------------
// punctuation and translation

/** Run `work` on each part; replace the parts with the results unless the editor's content changed meanwhile. */
async function replaceParts(editor: LexicalEditor, o: YellowMistOptions, work: (c: YellowMistClient, p: Part) => Promise<string>): Promise<boolean> {
  const parts = editor.getEditorState().read($parts);
  if (!parts.length) return false;
  let changed = false;
  const stop = editor.registerUpdateListener((p) => { if (contentChanged(p)) changed = true; });
  let outs: string[];
  try {
    const c = await clientOf(o);
    outs = [];
    for (const p of parts) outs.push(await work(c, p));     // one at a time: one model in use
  } catch (e) { stop(); report(o, e); return false; }
  stop();
  if (changed) return false;                                 // the text changed meanwhile: do not overwrite it
  let done = false;
  editor.update(() => {
    for (const p of parts) {                                 // still the same text?
      const b = $getNodeByKey(p.key);
      if (!$isLeafBlock(b) || $map(b).text.slice(p.from, p.to) !== p.text) return;
    }
    for (let i = parts.length - 1; i >= 0; i--) $replace(parts[i].key, parts[i].from, parts[i].to, outs[i]);
    const last = parts[parts.length - 1];
    $collapseAt(last.key, last.from + outs[outs.length - 1].length);
    done = true;
  }, { discrete: true });
  return done;
}

/**
 * Put back punctuation and capitals in the selection, or in the current paragraph when nothing is selected. Each
 * paragraph is done on its own. Inline formatting inside a changed range becomes the formatting of its first
 * character. Nothing changes if the text is edited while the model runs.
 *
 * @param editor - the Lexical editor
 * @param opts - the settings (for `client`, `lang`, `onError`); default the ones given to {@link registerYellowMist}
 * @returns true when the text was changed
 *
 * @category Punctuation and translation
 */
export async function restorePunctuation(editor: LexicalEditor, opts?: YellowMistOptions): Promise<boolean> {
  const o = opts ?? instances.get(editor)?.o ?? {};
  return replaceParts(editor, o, (c, p) => c.punct(plain(p.text), langOf(o)));
}

/**
 * Replace the selection, or the current paragraph when nothing is selected, with its translation. Each paragraph
 * in the range is translated on its own and keeps its place. Nothing changes if the text is edited while the
 * translation runs; errors (including a client without `translate`) go to `onError`.
 *
 * @param editor - the Lexical editor
 * @param opts - the settings (for `client`, `lang`, `onError`); default the ones given to {@link registerYellowMist}
 * @param req - the target language and translate options, e.g. `{ to: "fra_Latn" }`
 * @returns true when the text was changed
 *
 * @category Punctuation and translation
 */
export async function translateSelection(editor: LexicalEditor, opts: YellowMistOptions | undefined, req: TranslateRequest): Promise<boolean> {
  const o = opts ?? instances.get(editor)?.o ?? {};
  const src = req.from ?? langOf(o);
  return replaceParts(editor, o, async (c, p) => {
    if (!c.translate) throw new Error("this client has no translate(); yellowmist 0.3.0 or later is needed");
    return c.translate(plain(p.text), { ...req, from: src });
  });
}
