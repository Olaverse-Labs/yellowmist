/**
 * YellowMIST for Quill 2: on-device writing help in 100+ languages.
 *
 * - **Ghost text**: a next-word / phrase suggestion at the caret while typing. Tab accepts, Escape dismisses.
 * - **Autocorrect**: after a pause, words YellowMIST Mend would change are underlined, coloured by kind
 *   (`ym-spelling`, `ym-context`, `ym-accents`). Hovering shows the fix; `onFixClick` lets you show a menu
 *   ({@link YellowMist.acceptFix}, {@link YellowMist.ignoreFix}); {@link YellowMist.applyCorrections} makes them all.
 *   Nothing is changed silently while you type.
 * - **Punctuation**: {@link YellowMist.restorePunctuation} puts back punctuation and capitals in the selection or
 *   current line.
 * - **Translation**: {@link YellowMist.translateSelection} replaces the selection or current line with its
 *   translation.
 *
 * Ghost text and underlines are drawn in an overlay next to the editor text (positioned with `quill.getBounds`),
 * never inside `quill.root`, so they are never part of the Delta, `getContents()`, `getText()` or
 * `getSemanticHTML()`.
 *
 * Styles: `import "yellowmist-quill/style.css"`.
 *
 * @example
 * ```js
 * import Quill from "quill";
 * import { YellowMist } from "yellowmist-quill";
 * import "yellowmist-quill/style.css";
 *
 * Quill.register("modules/yellowmist", YellowMist);
 * const quill = new Quill("#editor", { theme: "snow", modules: { yellowmist: { lang: "yor_Latn" } } });
 * const ym = quill.getModule("yellowmist");
 * ym.applyCorrections();
 * await ym.restorePunctuation();
 * await ym.translateSelection({ to: "fra_Latn" });
 * ```
 *
 * @packageDocumentation
 */
import type Quill from "quill";
import type { Delta, Op } from "quill";

/**
 * A kind of autocorrect fix: `"spelling"` (not a word), `"context"` (a real word used wrongly) or `"accents"` (tone
 * marks or accents put back). Each underline gets the class `ym-<kind>`.
 *
 * @category Types
 */
export type FixKind = "spelling" | "context" | "accents";

/**
 * One underlined autocorrect fix, in Quill indexes. Passed to `onFixClick`; give it to
 * {@link YellowMist.acceptFix} or {@link YellowMist.ignoreFix}.
 *
 * @category Types
 */
export interface EditorFix {
  /** Quill index where the underlined word starts */
  from: number;
  /** Quill index just after it (the word is `to - from` characters long) */
  to: number;
  /** the text as typed */
  before: string;
  /** the suggested replacement */
  after: string;
  /** what kind of fix it is; missing when the client has no `check()` (only `mend()`) */
  kind?: FixKind;
}

/**
 * Where the models run: an object with the yellowmist functions the module calls, with the same signatures as the
 * `yellowmist` package. The default client is the package itself, on the main thread. For the smoothest typing,
 * pass a client whose methods forward to a Web Worker that runs yellowmist.
 *
 * @category Types
 */
export interface YellowMistClient {
  /**
   * Next-word suggestion for ghost text (yellowmist `suggest`).
   *
   * @param text - the line's text before the caret
   * @param lang - the document's language
   * @param opts - `eagerness` and `fallback`, from the module options
   * @returns the suggestion; `text` `""` shows nothing
   */
  suggest(text: string, lang: string, opts?: { eagerness?: number; fallback?: boolean }): Promise<{ text: string; source: string; score: number }>;
  /**
   * Autocorrect (yellowmist `mend`). Used for the underlines only when the client has no `check()`; words are then
   * compared one by one, and nothing is underlined when the word count changes.
   *
   * @param text - the current line
   * @param lang - the document's language
   * @param opts - `eagerness`, from the module options
   */
  mend(text: string, lang: string, opts?: { eagerness?: number }): Promise<{ text: string; suggestion: string; mode: string }>;
  /**
   * Punctuation and capitals (yellowmist `punct`), used by {@link YellowMist.restorePunctuation}.
   *
   * @param text - one line of the selection, or the current line
   * @param lang - the document's language
   * @returns the text with punctuation and capitals
   */
  punct(text: string, lang: string): Promise<string>;
  /**
   * Positioned fixes (yellowmist `check`, 0.1.24+). Used for the underlines when present.
   *
   * @param text - the current line
   * @param lang - the document's language
   * @param opts - `eagerness` and `kinds`, from the module options
   * @returns the fixes, with offsets into `text`
   */
  check?(text: string, lang: string, opts?: { eagerness?: number; kinds?: FixKind[] }): Promise<{ start: number; end: number; before: string; after: string; kind: FixKind }[]>;
  /**
   * Keep a word as typed from now on (yellowmist `ignore`, 0.1.24+). Used by {@link YellowMist.ignoreFix}.
   *
   * @param word - the word as typed
   * @param lang - the document's language
   */
  ignore?(word: string, lang?: string): unknown;
  /**
   * Translation (yellowmist `translate`, 0.3.0+). Used by {@link YellowMist.translateSelection}.
   *
   * @param text - one line's text
   * @param opts - the {@link TranslateRequest}, with `from` filled in
   * @returns the translation
   */
  translate?(text: string, opts: TranslateRequest & { from: string }): Promise<string>;
}

/**
 * What {@link YellowMist.translateSelection} translates into, and how. The fields are passed on to yellowmist
 * `translate`.
 *
 * @category Types
 */
export interface TranslateRequest {
  /** the language to translate into, e.g. `"fra_Latn"` */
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
 * Where an underlined word is on screen, in viewport pixels (as from `getBoundingClientRect`).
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
 * The module's settings: `new Quill(el, { modules: { yellowmist: { ...these } } })`.
 *
 * Options that take a function are read again on every call, so they can follow app state.
 *
 * @category Types
 */
export interface YellowMistOptions {
  /**
   * FLORES-style language label of the document, e.g. `"yor_Latn"`, or a function returning it per call.
   *
   * @defaultValue `"eng_Latn"`
   */
  lang: string | (() => string);
  /**
   * Where the models run. See {@link YellowMistClient}.
   *
   * @defaultValue the `yellowmist` package on the main thread, imported on first use
   */
  client?: YellowMistClient;
  /**
   * Show a next-word / phrase suggestion at the caret while typing, as ghost text (class `ym-ghost`). Tab accepts,
   * Escape dismisses. Suggestions appear only when the caret is at the end of a line's text.
   *
   * @defaultValue `true`
   */
  ghostText?: boolean;
  /**
   * After a pause in typing, underline the words autocorrect would change in the current line (classes `ym-mend`
   * and `ym-<kind>`). Nothing is changed until a fix is accepted.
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
   * Milliseconds after typing or moving the caret stops before asking for a suggestion.
   *
   * @defaultValue `300`
   */
  suggestDelay?: number;
  /**
   * Milliseconds after typing stops before checking the current line for underlines.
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
   * editor; e.g. to show a menu with {@link YellowMist.acceptFix} and {@link YellowMist.ignoreFix}. The click is
   * not consumed.
   *
   * @defaultValue `undefined`: clicks do nothing extra (hovering an underline always shows the fix)
   */
  onFixClick?: (fix: EditorFix, rect: FixRect, quill: Quill) => void;
}

const val = <T,>(v: T | (() => T) | undefined): T | undefined => (typeof v === "function" ? (v as () => T)() : v);

let defaultClient: Promise<YellowMistClient> | null = null;
function loadDefault(): Promise<YellowMistClient> {
  if (!defaultClient) defaultClient = import("yellowmist").then((ym: any) => ({ suggest: ym.suggest, mend: ym.mend, punct: ym.punct, check: ym.check, ignore: ym.ignore, translate: ym.translate }));
  return defaultClient;
}

/** Word spans of a string split on single spaces. */
function words(s: string): { w: string; at: number }[] {
  const out: { w: string; at: number }[] = [];
  let at = 0;
  for (const w of s.split(" ")) { out.push({ w, at }); at += w.length + 1; }
  return out;
}

interface Part { a: number; b: number; text: string }
interface Shown { fix: EditorFix; el: HTMLElement }
interface KeyBinding { key: string; shiftKey?: boolean; handler: () => boolean }

/**
 * The Quill module: ghost text, autocorrect underlines, punctuation and translation. Register it once (or call
 * {@link registerYellowMist}), then turn it on in the editor's `modules`. Quill creates the instance;
 * `quill.getModule("yellowmist")` returns it.
 *
 * Tab and Escape are added as Quill keyboard bindings ahead of Quill's own, and act only while ghost text shows.
 *
 * @example
 * ```js
 * Quill.register("modules/yellowmist", YellowMist);
 * const quill = new Quill("#editor", { theme: "snow", modules: { yellowmist: { lang: "yor_Latn" } } });
 * const ym = quill.getModule("yellowmist");
 * ym.applyCorrections();
 * ```
 *
 * @category Quill
 */
export class YellowMist {
  /** the editor this module belongs to */
  readonly quill: Quill;
  /** the settings, with defaults filled in */
  readonly options: YellowMistOptions;

  private version = 0;
  private gSeq = 0;
  private cSeq = 0;
  private gTimer: ReturnType<typeof setTimeout> | null = null;
  private cTimer: ReturnType<typeof setTimeout> | null = null;
  private ghost: { index: number; text: string } | null = null;
  private fixes: EditorFix[] = [];
  private shown: Shown[] = [];
  private lastRange: { index: number; length: number } | null = null;
  private layer: HTMLDivElement;
  private ghostEl: HTMLSpanElement;
  private tipEl: HTMLDivElement;
  private bindings: KeyBinding[] = [];
  private resizeObs: ResizeObserver | null = null;
  private frame = 0;
  private destroyed = false;

  /**
   * Called by Quill with the editor and the `modules.yellowmist` settings; you do not call it yourself.
   *
   * @param quill - the editor
   * @param options - the {@link YellowMistOptions}; missing ones get their defaults
   */
  constructor(quill: Quill, options: Partial<YellowMistOptions> = {}) {
    this.quill = quill;
    this.options = { lang: "eng_Latn", ghostText: true, autocorrect: true, eagerness: 0.5, suggestDelay: 300, correctDelay: 800, ...options } as YellowMistOptions;

    const container = quill.container;
    if (getComputedStyle(container).position === "static") container.style.position = "relative";
    this.layer = document.createElement("div");
    this.layer.className = "ym-layer";
    this.layer.setAttribute("aria-hidden", "true");
    // inline so the layer never takes space or catches the mouse, even without style.css
    Object.assign(this.layer.style, { position: "absolute", left: "0", top: "0", right: "0", bottom: "0", overflow: "hidden", pointerEvents: "none" });
    this.ghostEl = document.createElement("span");
    this.ghostEl.className = "ym-ghost";
    Object.assign(this.ghostEl.style, { position: "absolute", whiteSpace: "pre", display: "none" });
    this.tipEl = document.createElement("div");
    this.tipEl.className = "ym-tip";
    Object.assign(this.tipEl.style, { position: "absolute", whiteSpace: "nowrap", display: "none" });
    this.layer.append(this.ghostEl, this.tipEl);
    container.insertBefore(this.layer, quill.root.nextSibling);

    quill.on("editor-change" as any, this.onEditorChange as any);
    quill.root.addEventListener("scroll", this.onReflow, { passive: true });
    quill.root.addEventListener("mousemove", this.onMouseMove);
    quill.root.addEventListener("mouseleave", this.onMouseLeave);
    quill.root.addEventListener("click", this.onClick);
    window.addEventListener("resize", this.onReflow);
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObs = new ResizeObserver(this.onReflow);
      this.resizeObs.observe(quill.root);
    }

    // Tab / Escape go first, ahead of Quill's own Tab handler, and only act while ghost text shows
    // (returning true lets Quill's next binding run).
    const kb = (quill as any).keyboard as { bindings: Record<string, KeyBinding[]> } | undefined;
    if (kb?.bindings) {
      const tab: KeyBinding = { key: "Tab", shiftKey: false, handler: () => { if (!this.ghost) return true; this.acceptGhost(); return false; } };
      const esc: KeyBinding = { key: "Escape", handler: () => { if (!this.ghost) return true; this.hideGhost(); return false; } };
      for (const b of [tab, esc]) (kb.bindings[b.key] ??= []).unshift(b as any);
      this.bindings = [tab, esc];
    }
  }

  // ---- public API -------------------------------------------------------------------------------------------

  /**
   * Make every underlined autocorrect fix, in one edit (source `"user"`, so it can be undone).
   *
   * @returns how many words changed; `0` when nothing is underlined
   */
  applyCorrections(): number {
    const live = this.fixes.filter(f => f.after && this.textOf(f.from, f.to) === f.before).sort((x, y) => x.from - y.from);
    const ops: Op[] = [];
    let at = 0, n = 0;
    for (const f of live) {
      if (f.from < at) continue;                                // never overlapping, but be safe
      if (f.from > at) ops.push({ retain: f.from - at });
      ops.push(this.insertOp(f.after, this.attrsAt(f.from, f.to)), { delete: f.to - f.from });
      at = f.to;
      n++;
    }
    this.fixes = [];
    if (n) this.quill.updateContents(ops, "user");
    this.paint();
    return n;
  }

  /**
   * Make one underlined fix, e.g. from `onFixClick`. The word keeps its inline formats.
   *
   * @param fix - the fix, as given to `onFixClick` or returned by {@link YellowMist.getFixes}
   * @returns `false` when the word has changed since it was underlined (nothing is changed then)
   */
  acceptFix(fix: EditorFix): boolean {
    const at = this.locate(fix);
    this.fixes = this.fixes.filter(f => !(f.from === fix.from && f.to === fix.to) && !(at && f.from === at.from && f.to === at.to));
    if (!at) { this.paint(); return false; }
    const ops: Op[] = [];
    if (at.from) ops.push({ retain: at.from });
    ops.push(this.insertOp(fix.after, this.attrsAt(at.from, at.to)), { delete: at.to - at.from });
    this.quill.updateContents(ops, "user");
    this.paint();
    return true;
  }

  /**
   * Keep this word as typed from now on (yellowmist `ignore`) and remove its underlines. The ignore list lives in
   * the client (the `yellowmist` package keeps it in memory).
   *
   * @param fix - the fix whose word to keep
   * @returns resolves when the word is ignored; errors go to `onError`
   */
  async ignoreFix(fix: EditorFix): Promise<void> {
    try {
      const c = this.options.client ?? (await loadDefault());
      await c.ignore?.(fix.before, this.lang());
    } catch (e) { this.error(e); }
    const word = fix.before.toLowerCase();
    this.fixes = this.fixes.filter(f => f.before.toLowerCase() !== word);
    this.paint();
  }

  /**
   * The underlined autocorrect fixes, in document order.
   *
   * @returns copies of the fixes; changing them changes nothing
   */
  getFixes(): EditorFix[] {
    return this.fixes.slice().sort((x, y) => x.from - y.from).map(f => ({ ...f }));
  }

  /**
   * Put back punctuation and capitals (yellowmist `punct`) in the selection, or in the current line when nothing is
   * selected. Each line is done on its own and keeps its line formats (headers, lists...); inline formatting inside
   * the changed text becomes plain text. Nothing changes if the text is edited while the model runs. The edit has
   * source `"api"`.
   *
   * @returns `true` when the text was replaced; `false` when there was no text, the text changed meanwhile, or the
   *   call failed
   *
   * @remarks Never rejects: errors go to `onError` (default `console.warn`) and the result is `false`.
   */
  async restorePunctuation(): Promise<boolean> {
    const parts = this.selectedParts();
    if (!parts.length) return false;
    const v = this.version;
    try {
      const c = this.options.client ?? (await loadDefault());
      const outs: string[] = [];
      for (const p of parts) outs.push(await c.punct(p.text, this.lang()));
      return this.replaceParts(parts, outs, v);
    } catch (e) { this.error(e); return false; }
  }

  /**
   * Replace the selection, or the current line when nothing is selected, with its translation (yellowmist
   * `translate`, from the `lang` setting unless `req.from` is given). Each line is translated on its own, one after
   * another, and keeps its line formats; inline formatting inside a translated line becomes plain text. Nothing
   * changes if the text is edited while the translation runs. The edit has source `"api"`.
   *
   * @param req - the target language and translate options, e.g. `{ to: "fra_Latn" }`
   * @returns `true` when the text was replaced; `false` when there was no text, the text changed meanwhile, or the
   *   call failed
   *
   * @remarks Never rejects: errors go to `onError` (default `console.warn`) and the result is `false`. Errors
   *   include a client with no `translate()` (yellowmist before 0.3.0) and every yellowmist `translate` error, such as
   *   a pair with no model.
   *
   * @example
   * ```js
   * await quill.getModule("yellowmist").translateSelection({ to: "fra_Latn" });
   * ```
   */
  async translateSelection(req: TranslateRequest): Promise<boolean> {
    const parts = this.selectedParts();
    if (!parts.length) return false;
    const v = this.version;
    try {
      const c = this.options.client ?? (await loadDefault());
      if (!c.translate) throw new Error("this client has no translate(); yellowmist 0.3.0 or later is needed");
      const src = req.from ?? this.lang();
      const outs: string[] = [];
      for (const p of parts) outs.push(await c.translate(p.text, { ...req, from: src }));   // one at a time: one model in use
      return this.replaceParts(parts, outs, v);
    } catch (e) { this.error(e); return false; }
  }

  /**
   * Remove the overlay, the key bindings and every listener, and drop pending results. Quill has no module
   * teardown, so call this when you throw the editor away.
   */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.gTimer) clearTimeout(this.gTimer);
    if (this.cTimer) clearTimeout(this.cTimer);
    this.gSeq++; this.cSeq++;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.quill.off("editor-change" as any, this.onEditorChange as any);
    const root = this.quill.root;
    root.removeEventListener("scroll", this.onReflow);
    root.removeEventListener("mousemove", this.onMouseMove);
    root.removeEventListener("mouseleave", this.onMouseLeave);
    root.removeEventListener("click", this.onClick);
    window.removeEventListener("resize", this.onReflow);
    this.resizeObs?.disconnect();
    const kb = (this.quill as any).keyboard as { bindings: Record<string, KeyBinding[]> } | undefined;
    for (const b of this.bindings) {
      const list = kb?.bindings[b.key];
      const i = list ? list.indexOf(b) : -1;
      if (list && i >= 0) list.splice(i, 1);
    }
    this.bindings = [];
    this.layer.remove();
    this.ghost = null;
    this.fixes = [];
    this.shown = [];
  }

  // ---- events -----------------------------------------------------------------------------------------------

  private onEditorChange = (name: string, a: unknown, _b: unknown, _source: string): void => {
    if (this.destroyed) return;
    if (name === "text-change") {
      this.version++;
      this.mapFixes(a as Delta);
      if (this.lastRange) this.lastRange = { index: (a as Delta).transformPosition(this.lastRange.index), length: 0 };
    } else if (name === "selection-change" && a) {
      this.lastRange = a as { index: number; length: number };
    }
    this.hideGhost();
    if (this.options.ghostText !== false) this.scheduleSuggest();
    if (name === "text-change") {
      if (this.options.autocorrect !== false) this.scheduleCheck();
      this.paint();                                        // the text moved: move the underlines with it
    }
  };

  private onReflow = (): void => {
    if (this.destroyed || this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.paint(); });
  };

  private hit(e: MouseEvent): Shown | null {
    for (const s of this.shown) {
      const r = s.el.getBoundingClientRect();
      if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return s;
    }
    return null;
  }

  private onMouseMove = (e: MouseEvent): void => {
    const s = this.hit(e);
    for (const x of this.shown) x.el.classList.toggle("ym-hover", x === s);
    if (!s) { this.tipEl.style.display = "none"; return; }
    this.tipEl.textContent = `${s.fix.kind ?? "YellowMIST"}: ${s.fix.after}`;
    this.tipEl.style.left = s.el.style.left;
    this.tipEl.style.top = `${parseFloat(s.el.style.top) + parseFloat(s.el.style.height) + 4}px`;
    this.tipEl.style.display = "";
  };

  private onMouseLeave = (): void => {
    this.tipEl.style.display = "none";
    for (const x of this.shown) x.el.classList.remove("ym-hover");
  };

  private onClick = (e: MouseEvent): void => {
    if (!this.options.onFixClick) return;
    const s = this.hit(e);
    if (!s) return;
    const r = s.el.getBoundingClientRect();
    this.options.onFixClick({ ...s.fix }, { left: r.left, right: r.right, top: r.top, bottom: r.bottom }, this.quill);
  };

  // ---- ghost text -------------------------------------------------------------------------------------------

  /** The caret index and the text of its line before it, or null when the caret is not at a collapsed end of a
   * line with text. */
  private caretAtLineEnd(): { index: number; text: string } | null {
    const sel = this.quill.getSelection();
    if (!sel || sel.length) return null;
    const [line, offset] = this.quill.getLine(sel.index);
    if (!line) return null;
    const start = sel.index - offset, end = start + line.length() - 1;
    if (this.textOf(sel.index, Math.max(sel.index, end)).trim()) return null;   // only suggest at the end of the line
    const text = this.textOf(start, sel.index);
    return text.trim() ? { index: sel.index, text } : null;
  }

  private scheduleSuggest(): void {
    if (this.gTimer) clearTimeout(this.gTimer);
    const my = ++this.gSeq;
    this.gTimer = setTimeout(async () => {
      const at = this.caretAtLineEnd();
      if (!at) return;
      const v = this.version;
      try {
        const c = this.options.client ?? (await loadDefault());
        const fb = val(this.options.fallback);
        const r = await c.suggest(at.text, this.lang(), { ...this.eager(), ...(fb === false ? { fallback: false } : {}) });
        if (my !== this.gSeq || v !== this.version || this.destroyed || !r?.text) return;
        const sel = this.quill.getSelection();
        if (!sel || sel.length || sel.index !== at.index) return;
        this.ghost = { index: at.index, text: r.text };
        this.paintGhost();
      } catch (e) { this.error(e); }
    }, this.options.suggestDelay ?? 300);
  }

  private hideGhost(): void {
    if (!this.ghost) return;
    this.ghost = null;
    this.ghostEl.style.display = "none";
    this.ghostEl.textContent = "";
  }

  private acceptGhost(): void {
    const g = this.ghost;
    if (!g) return;
    this.hideGhost();
    this.quill.insertText(g.index, g.text, "user");
    this.quill.setSelection(g.index + g.text.length, 0, "user");
  }

  // ---- autocorrect ------------------------------------------------------------------------------------------

  private scheduleCheck(): void {
    if (this.cTimer) clearTimeout(this.cTimer);
    const my = ++this.cSeq;
    this.cTimer = setTimeout(async () => {
      const sel = this.quill.getSelection() ?? this.lastRange;
      if (!sel) return;
      const [line, offset] = this.quill.getLine(Math.min(sel.index, this.quill.getLength() - 1));
      if (!line) return;
      const start = Math.min(sel.index, this.quill.getLength() - 1) - offset, end = start + line.length() - 1;
      if (end <= start) return;
      const text = this.textOf(start, end);
      if (!text.trim()) return;
      const v = this.version;
      try {
        const c = this.options.client ?? (await loadDefault());
        const found: EditorFix[] = [];
        if (c.check) {                                    // positioned fixes with their kind
          const kinds = val(this.options.kinds);
          const fixes = await c.check(text, this.lang(), { ...this.eager(), ...(kinds ? { kinds } : {}) });
          if (my !== this.cSeq || v !== this.version || this.destroyed) return;
          for (const f of fixes) found.push({ from: start + f.start, to: start + f.end, before: f.before, after: f.after, kind: f.kind });
        } else {
          const r = await c.mend(text, this.lang(), this.eager());
          if (my !== this.cSeq || v !== this.version || this.destroyed) return;
          const a = words(text), b = r.suggestion.split(" ");
          if (a.length === b.length) {
            a.forEach((x, i) => {
              if (x.w && b[i] !== x.w) found.push({ from: start + x.at, to: start + x.at + x.w.length, before: x.w, after: b[i] });
            });
          }
        }
        if (this.textOf(start, end) !== text) return;     // changed without a text-change event (a silent edit)
        this.fixes = [...this.fixes.filter(f => f.to <= start || f.from >= end), ...found];
        this.paint();
      } catch (e) { this.error(e); }
    }, this.options.correctDelay ?? 800);
  }

  /** Where a fix's word is now: its own range when the text there is still `before`, else the nearest copy of
   * `before` as a whole word in the same line (a fix given from an older getFixes() or onFixClick). */
  private locate(fix: EditorFix): { from: number; to: number } | null {
    if (!fix || !fix.before) return null;
    if (this.textOf(fix.from, fix.to) === fix.before) return { from: fix.from, to: fix.to };
    const len = this.quill.getLength();
    const [line, offset] = this.quill.getLine(Math.max(0, Math.min(fix.from, len - 1)));
    if (!line) return null;
    const start = Math.max(0, Math.min(fix.from, len - 1)) - offset, text = this.textOf(start, start + line.length() - 1);
    const isWord = (ch: string | undefined) => !!ch && /[\p{L}\p{M}\p{N}]/u.test(ch);
    let best: number | null = null;
    for (let i = text.indexOf(fix.before); i >= 0; i = text.indexOf(fix.before, i + 1)) {
      if (isWord(text[i - 1]) || isWord(text[i + fix.before.length])) continue;
      if (best === null || Math.abs(start + i - fix.from) < Math.abs(start + best - fix.from)) best = i;
    }
    return best === null ? null : { from: start + best, to: start + best + fix.before.length };
  }

  /** Move the underlines through an edit; an underline whose word was changed goes away. A format-only change
   * (bold, a link, a header...) moves nothing. */
  private mapFixes(delta: Delta): void {
    if (!this.fixes.length || typeof delta?.transformPosition !== "function") return;
    if (delta.ops.every(op => op.retain !== undefined)) return;       // formats only: the text did not move
    const out: EditorFix[] = [];
    for (const f of this.fixes) {
      const from = delta.transformPosition(f.from), to = delta.transformPosition(f.to, true);
      if (to - from === f.to - f.from) out.push({ ...f, from, to });
    }
    this.fixes = out;
  }

  // ---- drawing ----------------------------------------------------------------------------------------------

  /** Where a Quill index range is inside the layer (container-relative, minus the container's border). */
  private boxOf(index: number, length: number): { left: number; top: number; width: number; height: number } | null {
    let b: { left: number; top: number; width: number; height: number } | null = null;
    try { b = this.quill.getBounds(index, length); } catch { return null; }
    if (!b) return null;
    const c = this.quill.container;
    return { left: b.left - c.clientLeft, top: b.top - c.clientTop, width: b.width, height: b.height };
  }

  /** The element whose font the text at `index` uses. */
  private fontAt(index: number): CSSStyleDeclaration {
    let el: Element | null = null;
    try {
      const [leaf] = this.quill.getLeaf(index);
      const node = (leaf as any)?.domNode as Node | undefined;
      el = node ? (node.nodeType === 3 ? node.parentElement : (node as Element)) : null;
    } catch { el = null; }
    if (!el || !this.quill.root.contains(el)) el = this.quill.root;
    return getComputedStyle(el);
  }

  private paintGhost(): void {
    const g = this.ghost;
    if (!g) { this.ghostEl.style.display = "none"; return; }
    const box = this.boxOf(g.index, 0);
    if (!box) { this.ghostEl.style.display = "none"; return; }
    const f = this.fontAt(Math.max(0, g.index - 1));
    Object.assign(this.ghostEl.style, {
      display: "", left: `${box.left}px`, top: `${box.top}px`, height: `${box.height}px`, lineHeight: `${box.height}px`,
      fontFamily: f.fontFamily, fontSize: f.fontSize, fontWeight: f.fontWeight, fontStyle: f.fontStyle, letterSpacing: f.letterSpacing,
    });
    this.ghostEl.textContent = g.text;
  }

  private paint(): void {
    if (this.destroyed) return;
    for (const s of this.shown) s.el.remove();
    this.shown = [];
    this.tipEl.style.display = "none";
    this.fixes = this.fixes.filter(f => this.textOf(f.from, f.to) === f.before);
    for (const fix of this.fixes) {
      const box = this.boxOf(fix.from, fix.to - fix.from);
      if (!box || !box.width) continue;
      const el = document.createElement("span");
      el.className = `ym-mend${fix.kind ? " ym-" + fix.kind : ""}`;
      el.title = `${fix.kind ?? "YellowMIST"}: ${fix.after}`;
      Object.assign(el.style, { position: "absolute", left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
      this.layer.insertBefore(el, this.ghostEl);
      this.shown.push({ fix, el });
    }
    this.paintGhost();
  }

  // ---- text helpers -----------------------------------------------------------------------------------------

  private lang(): string { return val(this.options.lang) ?? "eng_Latn"; }

  private eager(): { eagerness?: number } {
    const e = val(this.options.eagerness);
    return e === undefined || e === null ? {} : { eagerness: e };
  }

  private error(e: unknown): void { (this.options.onError ?? console.warn)(e); }

  /** Text of [from, to); embeds count as one space so offsets match Quill indexes. */
  private textOf(from: number, to: number): string {
    if (to <= from) return "";
    return this.quill.getContents(from, to - from).ops.map(op => (typeof op.insert === "string" ? op.insert : " ")).join("");
  }

  /** The inline formats of the first piece of text in [from, to). */
  private attrsAt(from: number, to: number): Record<string, unknown> | undefined {
    const op = this.quill.getContents(from, Math.max(1, to - from)).ops[0];
    return op?.attributes && Object.keys(op.attributes).length ? { ...op.attributes } : undefined;
  }

  private insertOp(text: string, attributes?: Record<string, unknown>): Op {
    return attributes ? { insert: text, attributes } : { insert: text };
  }

  /** The text of each line in the selection (or of the current line), with its range. */
  private selectedParts(): Part[] {
    const range = this.quill.getSelection() ?? this.lastRange;
    if (!range) return [];
    const max = this.quill.getLength() - 1;
    let from = Math.min(range.index, max), to = Math.min(range.index + range.length, max);
    const lines = range.length ? this.quill.getLines(from, to - from) : [this.quill.getLine(from)[0]].filter(Boolean);
    if (!range.length && lines[0]) {
      from = this.quill.getIndex(lines[0] as any);
      to = from + lines[0].length() - 1;
    }
    const parts: Part[] = [];
    for (const line of lines) {
      if (!line) continue;
      const start = this.quill.getIndex(line as any), end = start + line.length() - 1;
      const a = Math.max(from, start), b = Math.min(to, end);
      const text = this.textOf(a, b);
      if (a < b && text.trim()) parts.push({ a, b, text });
    }
    return parts;
  }

  /** Replace each part with its new text in one edit (source "api"), unless the text changed meanwhile. */
  private replaceParts(parts: Part[], outs: string[], v: number): boolean {
    if (this.destroyed || v !== this.version) return false;          // the text changed meanwhile: do not overwrite it
    if (parts.some(p => this.textOf(p.a, p.b) !== p.text)) return false;
    const ops: Op[] = [];
    let at = 0, shift = 0;
    parts.forEach((p, i) => {
      if (p.a > at) ops.push({ retain: p.a - at });
      if (outs[i]) ops.push({ insert: outs[i] });
      ops.push({ delete: p.b - p.a });
      at = p.b;
      shift += outs[i].length - (p.b - p.a);
    });
    const hadFocus = this.quill.hasFocus();
    this.quill.updateContents(ops, "api");
    const last = parts[parts.length - 1];
    if (hadFocus) this.quill.setSelection(last.b + shift, 0, "api");
    return true;
  }
}

/**
 * Anything with Quill's static `register`: the Quill class.
 *
 * @category Types
 */
export interface QuillLike {
  /** `Quill.register(path, target, overwrite)` */
  register(path: string, target: unknown, overwrite?: boolean): void;
}

/**
 * Register the module with your Quill class as `"modules/yellowmist"`: the same as
 * `Quill.register("modules/yellowmist", YellowMist, true)`. Pass the Quill you import, so the module joins that copy.
 *
 * @param QuillClass - your `Quill` (the default export of `quill`)
 *
 * @example
 * ```js
 * import Quill from "quill";
 * import { registerYellowMist } from "yellowmist-quill";
 * registerYellowMist(Quill);
 * new Quill("#editor", { modules: { yellowmist: { lang: "swh_Latn" } } });
 * ```
 *
 * @category Quill
 */
export function registerYellowMist(QuillClass: QuillLike): void {
  QuillClass.register("modules/yellowmist", YellowMist, true);
}

