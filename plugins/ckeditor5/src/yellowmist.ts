/**
 * YellowMIST for CKEditor 5: on-device writing help in 100+ languages.
 *
 *   ghost text   next-word / phrase suggestion at the caret while typing; Tab accepts, Escape dismisses
 *   autocorrect  after a pause, words YellowMIST Mend would change are underlined, coloured by kind (ym-spelling,
 *                ym-context, ym-accents); hover shows the fix, onFixClick lets you show a menu (acceptFix,
 *                ignoreFix); the yellowmistApplyCorrections command applies them all. Nothing changes silently.
 *   punctuation  yellowmistRestorePunctuation puts back punctuation and capitals in the selection or paragraph
 *   translation  yellowmistTranslate { to: "fra_Latn" } replaces the selection or paragraph with its translation
 *
 * Ghost text and underlines are model markers (no operations, affectsData: false) converted only in the editing
 * downcast, so they are never part of editor.getData() and never enter the undo stack.
 */
import { Plugin, type Editor } from "ckeditor5";
import { YellowMistApplyCorrectionsCommand, YellowMistRestorePunctuationCommand, YellowMistTranslateCommand } from "./commands.js";
import type { EditorFix, EditorModelRange, FixKind, FixRect, TranslateRequest, YellowMistClient, YellowMistConfig } from "./types.js";

type Model = Editor["model"];
type Writer = Parameters<Parameters<Model["change"]>[0]>[0];
type Position = ReturnType<Model["createPositionAt"]>;
type Marker = NonNullable<ReturnType<Model["markers"]["get"]>>;
type Block = ReturnType<Model["createPositionAt"]>["parent"];

const GHOST = "yellowmist-ghost";
const FIX = "yellowmist-fix";

let defaultClient: Promise<YellowMistClient> | null = null;
function loadDefault(): Promise<YellowMistClient> {
  if (!defaultClient) defaultClient = import("yellowmist").then((ym: any) => ({ suggest: ym.suggest, mend: ym.mend, punct: ym.punct, check: ym.check, ignore: ym.ignore, translate: ym.translate }));
  return defaultClient;
}

const val = <T,>(v: T | (() => T) | undefined): T | undefined => (typeof v === "function" ? (v as () => T)() : v);

/** Text of a range inside one block: text as it is, every inline element (soft break, inline image) as one space,
 * so string offsets equal model offsets. */
function textOf(range: EditorModelRange): string {
  let s = "";
  for (const item of range.getItems({ shallow: true })) s += item.is("$textProxy") ? item.data : " ";
  return s;
}

/** Word spans of a string split on single spaces. */
function words(s: string): { w: string; at: number }[] {
  const out: { w: string; at: number }[] = [];
  let at = 0;
  for (const w of s.split(" ")) { out.push({ w, at }); at += w.length + 1; }
  return out;
}

interface FixInfo { before: string; after: string; kind?: FixKind }
interface Found { start: number; end: number; before: string; after: string; kind?: FixKind }

/**
 * The YellowMIST plugin. Add it to `plugins` and set the `yellowmist` editor setting ({@link YellowMistConfig}).
 * It registers the commands `yellowmistApplyCorrections`, `yellowmistRestorePunctuation` and
 * `yellowmistTranslate`.
 *
 * @example
 * ```js
 * import { ClassicEditor, Essentials, Paragraph } from "ckeditor5";
 * import { YellowMist } from "yellowmist-ckeditor5";
 *
 * const editor = await ClassicEditor.create(document.querySelector("#editor"), {
 *   licenseKey: "GPL",
 *   plugins: [Essentials, Paragraph, YellowMist],
 *   yellowmist: { lang: "yor_Latn" },
 * });
 * editor.execute("yellowmistTranslate", { to: "fra_Latn" });
 * ```
 *
 * @category Plugin
 */
export class YellowMist extends Plugin {
  /** The plugin name, for `editor.plugins.get("YellowMist")`. */
  static get pluginName() { return "YellowMist" as const; }

  /** The settings in use (the `yellowmist` editor setting with defaults filled in). */
  options!: YellowMistConfig;

  private ghostTimer: ReturnType<typeof setTimeout> | null = null;
  private mendTimer: ReturnType<typeof setTimeout> | null = null;
  private ghostSeq = 0;
  private mendSeq = 0;
  private markerSeq = 0;
  private selKey = "";
  private readonly fixInfo = new Map<string, FixInfo>();
  private readonly ghostTexts = new Map<string, string>();
  private clickHandler: ((ev: MouseEvent) => void) | null = null;

  /** @internal */
  constructor(editor: Editor) {
    super(editor);
    editor.config.define("yellowmist", { lang: "eng_Latn", ghostText: true, autocorrect: true, eagerness: 0.5, suggestDelay: 300, correctDelay: 800 });
  }

  /** @internal */
  init(): void {
    const editor = this.editor, model = editor.model, doc = model.document;
    const cfg = (editor.config.get("yellowmist") ?? {}) as YellowMistConfig;
    // config.get() deep-copies objects; use the client exactly as given so a Worker wrapper keeps its state
    const raw = (editor.config as any)._config?.yellowmist?.client;
    this.options = { ...cfg, client: raw ?? cfg.client };
    const o = this.options;

    editor.commands.add("yellowmistApplyCorrections", new YellowMistApplyCorrectionsCommand(editor));
    editor.commands.add("yellowmistRestorePunctuation", new YellowMistRestorePunctuationCommand(editor));
    editor.commands.add("yellowmistTranslate", new YellowMistTranslateCommand(editor));

    // Ghost text: a collapsed marker shown as a UI element (not content), editing view only.
    const ghostTexts = this.ghostTexts;
    editor.conversion.for("editingDowncast").markerToElement({
      model: GHOST,
      view: (data, { writer }) => {
        const text = ghostTexts.get(data.markerName) ?? "";
        return writer.createUIElement("span", { class: "ym-ghost", "aria-hidden": "true", "data-ym-ghost": "" }, function (this: any, domDocument: Document) {
          const dom = this.toDomElement(domDocument);
          dom.textContent = text;
          return dom;
        });
      },
    });
    // Underlines: a highlight on the word, editing view only.
    editor.conversion.for("editingDowncast").markerToHighlight({
      model: FIX,
      view: (data) => {
        const f = this.fixInfo.get(data.markerName);
        if (!f) return null;
        return {
          classes: ["ym-mend", ...(f.kind ? ["ym-" + f.kind] : [])],
          attributes: { title: `${f.kind ?? "YellowMIST"}: ${f.after}`, "data-ym-fix": data.markerName },
        };
      },
    });

    // Any edit or caret move removes the ghost text; an edit inside an underlined word removes its underline.
    doc.registerPostFixer((writer) => {
      let changed = false;
      const edited = doc.differ.getChanges().length > 0;
      const sel = doc.selection;
      for (const m of [...model.markers.getMarkersGroup(GHOST)]) {
        if (edited || !sel.isCollapsed || !m.getStart().isEqual(sel.getFirstPosition()!)) { writer.removeMarker(m); changed = true; }
      }
      if (edited) {
        for (const m of [...model.markers.getMarkersGroup(FIX)]) {
          const r = m.getRange(), f = this.fixInfo.get(m.name);
          if (!f || r.isCollapsed || textOf(r) !== f.before) { writer.removeMarker(m); changed = true; }
        }
      }
      return changed;
    });

    this.listenTo(doc, "change", (evt) => {
      const dataChanged = evt.name === "change:data";
      const p = doc.selection.getFirstPosition(), q = doc.selection.getLastPosition();
      const key = p && q ? `${p.root.rootName}:${p.path.join(",")}-${q.path.join(",")}` : "";
      const moved = key !== this.selKey;
      this.selKey = key;
      if ((o.ghostText ?? true) && (dataChanged || moved)) this.scheduleGhost();
      if ((o.autocorrect ?? true) && dataChanged) this.scheduleMend();
    });
    // after the editing view has been updated: forget the details of markers that are gone
    this.listenTo(doc, "change", () => {
      for (const n of [...this.fixInfo.keys()]) if (!model.markers.has(n)) this.fixInfo.delete(n);
      for (const n of [...this.ghostTexts.keys()]) if (!model.markers.has(n)) this.ghostTexts.delete(n);
    }, { priority: "lowest" });

    editor.keystrokes.set("Tab", (_e, cancel) => { if (this.acceptGhost()) cancel(); }, { priority: "highest" });
    editor.keystrokes.set("Esc", (_e, cancel) => { if (this.dismissGhost()) cancel(); }, { priority: "highest" });

    if (typeof document !== "undefined") {
      this.clickHandler = (ev) => this.onClick(ev);
      document.addEventListener("click", this.clickHandler);
    }
  }

  /** @internal */
  override destroy(): void {
    if (this.ghostTimer) clearTimeout(this.ghostTimer);
    if (this.mendTimer) clearTimeout(this.mendTimer);
    this.ghostSeq++; this.mendSeq++;
    if (this.clickHandler) document.removeEventListener("click", this.clickHandler);
    super.destroy();
  }

  // ---- helpers ---------------------------------------------------------------------------------------------

  private lang(): string { const l = this.options.lang ?? "eng_Latn"; return typeof l === "function" ? l() : l; }
  private eager(): { eagerness?: number } {
    const e = val(this.options.eagerness);
    return e === undefined || e === null ? {} : { eagerness: e };
  }
  private client(): Promise<YellowMistClient> { return this.options.client ? Promise.resolve(this.options.client) : loadDefault(); }
  private error(e: unknown): void { (this.options.onError ?? console.warn)(e); }
  private alive(): boolean { return (this.editor.state as string) !== "destroyed"; }
  private isTextBlock(b: Block): boolean { return b.is("element") && this.editor.model.schema.checkChild(b as any, "$text"); }

  /** The text of the block before the caret, when the caret is collapsed at the end of a text block. */
  private textBeforeCaret(): { text: string; pos: Position } | null {
    const model = this.editor.model, sel = model.document.selection;
    if (!sel.isCollapsed) return null;
    const pos = sel.getFirstPosition();
    if (!pos || !this.isTextBlock(pos.parent)) return null;
    const block = pos.parent;
    if (textOf(model.createRange(pos, model.createPositionAt(block, "end"))).trim()) return null;   // only at the end
    return { text: textOf(model.createRange(model.createPositionAt(block, 0), pos)), pos };
  }

  private caretAt(pos: Position): boolean {
    const sel = this.editor.model.document.selection;
    return sel.isCollapsed && !!sel.getFirstPosition()?.isEqual(pos);
  }

  /** Replace a range in one block with plain text, keeping the attributes (bold, link...) of its first character. */
  private replace(writer: Writer, range: EditorModelRange, text: string): void {
    let attrs: [string, unknown][] = [];
    for (const item of range.getItems({ shallow: true })) if (item.is("$textProxy")) { attrs = [...item.getAttributes()]; break; }
    writer.remove(range);
    if (text) writer.insertText(text, attrs, range.start);
  }

  // ---- ghost text ------------------------------------------------------------------------------------------

  private scheduleGhost(): void {
    if (this.ghostTimer) clearTimeout(this.ghostTimer);
    if (this.editor.isReadOnly) return;
    const here = this.textBeforeCaret();
    if (!here || !here.text.trim()) return;
    const my = ++this.ghostSeq;
    const doc = this.editor.model.document, version = doc.version, o = this.options;
    this.ghostTimer = setTimeout(async () => {
      try {
        const c = await this.client();
        const fb = val(o.fallback);
        const r = await c.suggest(here.text, this.lang(), { ...this.eager(), ...(fb === false ? { fallback: false } : {}) });
        if (my !== this.ghostSeq || !this.alive() || doc.version !== version || !this.caretAt(here.pos) || !r?.text) return;
        this.showGhost(here.pos, r.text);
      } catch (e) { this.error(e); }
    }, o.suggestDelay ?? 300);
  }

  private showGhost(pos: Position, text: string): void {
    const model = this.editor.model;
    model.enqueueChange({ isUndoable: false }, (writer) => {
      for (const m of [...model.markers.getMarkersGroup(GHOST)]) writer.removeMarker(m);
      const name = `${GHOST}:${++this.markerSeq}`;
      this.ghostTexts.set(name, text);
      writer.addMarker(name, { range: writer.createRange(pos), usingOperation: false, affectsData: false });
    });
  }

  /** The ghost text showing now, or `null`. */
  ghost(): string | null {
    const m = [...this.editor.model.markers.getMarkersGroup(GHOST)][0];
    return m ? this.ghostTexts.get(m.name) ?? null : null;
  }

  /** Insert the ghost text at the caret (what Tab does). Returns `false` when none is showing. */
  acceptGhost(): boolean {
    const model = this.editor.model;
    const m = [...model.markers.getMarkersGroup(GHOST)][0];
    const text = m && this.ghostTexts.get(m.name);
    if (!m || !text || this.editor.isReadOnly) return false;
    model.change((writer) => {
      writer.removeMarker(m);
      model.insertContent(writer.createText(text, model.document.selection.getAttributes()));
    });
    return true;
  }

  /** Hide the ghost text (what Escape does). Returns `false` when none is showing. */
  dismissGhost(): boolean {
    const model = this.editor.model;
    const ms = [...model.markers.getMarkersGroup(GHOST)];
    if (!ms.length) return false;
    this.ghostSeq++;
    model.enqueueChange({ isUndoable: false }, (writer) => { for (const m of ms) writer.removeMarker(m); });
    return true;
  }

  // ---- autocorrect underlines ------------------------------------------------------------------------------

  private scheduleMend(): void {
    if (this.mendTimer) clearTimeout(this.mendTimer);
    const my = ++this.mendSeq;
    const o = this.options;
    this.mendTimer = setTimeout(async () => {
      if (!this.alive() || this.editor.isReadOnly) return;
      const model = this.editor.model, doc = model.document;
      const pos = doc.selection.getFirstPosition();
      if (!pos || !this.isTextBlock(pos.parent)) return;
      const block = pos.parent;
      const text = textOf(model.createRangeIn(block as any));
      if (!text.trim()) return;
      const version = doc.version;
      try {
        const c = await this.client();
        const found: Found[] = [];
        if (c.check) {                                    // positioned fixes with their kind
          const kinds = val(o.kinds);
          const fixes = await c.check(text, this.lang(), { ...this.eager(), ...(kinds ? { kinds } : {}) });
          if (my !== this.mendSeq || !this.alive() || doc.version !== version) return;
          found.push(...fixes);
        } else {                                          // whole-text mend: compare word by word
          const r = await c.mend(text, this.lang(), this.eager());
          if (my !== this.mendSeq || !this.alive() || doc.version !== version) return;
          const a = words(text), b = r.suggestion.split(" ");
          if (a.length === b.length) a.forEach((x, i) => { if (x.w && b[i] !== x.w) found.push({ start: x.at, end: x.at + x.w.length, before: x.w, after: b[i] }); });
        }
        this.setBlockFixes(block, found);
      } catch (e) { this.error(e); }
    }, o.correctDelay ?? 800);
  }

  private setBlockFixes(block: Block, found: Found[]): void {
    const model = this.editor.model;
    model.enqueueChange({ isUndoable: false }, (writer) => {
      for (const m of [...model.markers.getMarkersGroup(FIX)]) if (m.getStart().parent === block) writer.removeMarker(m);
      for (const f of found) {
        if (!(f.start >= 0 && f.end > f.start && f.end <= block.maxOffset)) continue;
        const range = writer.createRange(writer.createPositionAt(block, f.start), writer.createPositionAt(block, f.end));
        if (textOf(range) !== f.before) continue;         // offsets do not match the text: skip
        const name = `${FIX}:${++this.markerSeq}`;
        this.fixInfo.set(name, { before: f.before, after: f.after, kind: f.kind });
        writer.addMarker(name, { range, usingOperation: false, affectsData: false });
      }
    });
  }

  private toFix(m: Marker): EditorFix | null {
    const f = this.fixInfo.get(m.name);
    return f ? { id: m.name, before: f.before, after: f.after, ...(f.kind ? { kind: f.kind } : {}), range: m.getRange() } : null;
  }

  /** Every underlined fix, in document order. */
  fixes(): EditorFix[] {
    const out = [...this.editor.model.markers.getMarkersGroup(FIX)].map((m) => this.toFix(m)).filter((f): f is EditorFix => !!f);
    return out.sort((a, b) => (a.range.start.isBefore(b.range.start) ? -1 : a.range.start.isEqual(b.range.start) ? 0 : 1));
  }

  /** How many words are underlined. */
  fixCount(): number { return [...this.editor.model.markers.getMarkersGroup(FIX)].filter((m) => this.fixInfo.has(m.name)).length; }

  /** Make one underlined fix (e.g. from `onFixClick`), as one undo step. Returns `false` when the underline is gone
   * or the word has changed since. */
  acceptFix(fix: EditorFix): boolean {
    const model = this.editor.model;
    const m = model.markers.get(fix.id);
    if (!m || this.editor.isReadOnly) return false;
    const range = m.getRange();
    if (textOf(range) !== fix.before) return false;
    model.change((writer) => { writer.removeMarker(m); this.replace(writer, range, fix.after); });
    return true;
  }

  /** Keep this word as typed from now on (the client's `ignore()`) and remove its underlines. */
  async ignoreFix(fix: EditorFix): Promise<void> {
    try {
      const c = await this.client();
      await c.ignore?.(fix.before, this.lang());
    } catch (e) { this.error(e); }
    if (!this.alive()) return;
    const model = this.editor.model, word = fix.before.toLowerCase();
    model.enqueueChange({ isUndoable: false }, (writer) => {
      for (const m of [...model.markers.getMarkersGroup(FIX)]) {
        if ((this.fixInfo.get(m.name)?.before ?? "").toLowerCase() === word) writer.removeMarker(m);
      }
    });
  }

  /** Apply every underlined fix in the document, as one undo step. Returns how many words changed. */
  applyCorrections(): number {
    const model = this.editor.model;
    if (this.editor.isReadOnly) return 0;
    const fixes = this.fixes().filter((f) => f.after !== undefined && textOf(f.range) === f.before);
    if (!fixes.length) return 0;
    model.change((writer) => {
      for (const f of fixes) { const m = model.markers.get(f.id); if (m) writer.removeMarker(m); }
      for (let i = fixes.length - 1; i >= 0; i--) this.replace(writer, fixes[i].range, fixes[i].after);
    });
    return fixes.length;
  }

  private onClick(ev: MouseEvent): void {
    const cb = this.options.onFixClick;
    if (!cb) return;
    const el = (ev.target as Element | null)?.closest?.("[data-ym-fix]");
    if (!el) return;
    const roots = [...this.editor.editing.view.domRoots.values()];
    const root = roots.find((r) => r.contains(el));
    if (!root) return;
    const m = this.editor.model.markers.get(el.getAttribute("data-ym-fix") ?? "");
    const fix = m && this.toFix(m);
    if (!fix) return;
    const sel = `[data-ym-fix="${fix.id.replace(/["\\]/g, "\\$&")}"]`;
    const rects = Array.from(root.querySelectorAll(sel)).map((x) => x.getBoundingClientRect());
    const rect: FixRect = {
      left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)),
    };
    cb(fix, rect, this.editor);
  }

  // ---- punctuation and translation -------------------------------------------------------------------------

  /** The parts to work on: the selection split by block, or the caret's whole block. */
  private parts(): { range: EditorModelRange; text: string }[] {
    const model = this.editor.model, sel = model.document.selection;
    const out: { range: EditorModelRange; text: string }[] = [];
    const add = (range: EditorModelRange) => { const text = textOf(range); if (text.trim()) out.push({ range, text }); };
    if (sel.isCollapsed) {
      const pos = sel.getFirstPosition();
      if (pos && this.isTextBlock(pos.parent)) add(model.createRangeIn(pos.parent as any));
      return out;
    }
    const ranges = [...sel.getRanges()];
    for (const block of sel.getSelectedBlocks()) {
      if (!this.isTextBlock(block)) continue;
      const inBlock = model.createRangeIn(block);
      for (const r of ranges) { const x = inBlock.getIntersection(r); if (x && !x.isCollapsed) add(x); }
    }
    return out.sort((a, b) => (a.range.start.isBefore(b.range.start) ? -1 : 1));
  }

  /** Run `work` on each part, one at a time, then replace them all in one undo step, unless the document changed
   * meanwhile. */
  private async replaceParts(work: (c: YellowMistClient, text: string) => Promise<string>): Promise<boolean> {
    if (this.editor.isReadOnly) return false;
    const parts = this.parts();
    if (!parts.length) return false;
    const model = this.editor.model, doc = model.document, version = doc.version;
    try {
      const c = await this.client();
      const outs: string[] = [];
      for (const p of parts) outs.push(await work(c, p.text));     // one at a time: one model in use
      if (!this.alive() || doc.version !== version) return false;    // the text changed meanwhile: do not overwrite it
      model.change((writer) => {
        for (let i = parts.length - 1; i >= 0; i--) if (outs[i] !== parts[i].text) this.replace(writer, parts[i].range, outs[i]);
        const last = parts[parts.length - 1], parent = last.range.start.parent;
        let off = last.range.start.offset + outs[parts.length - 1].length;
        for (let i = 0; i < parts.length - 1; i++) {
          if (parts[i].range.start.parent === parent && outs[i] !== parts[i].text) off += outs[i].length - (parts[i].range.end.offset - parts[i].range.start.offset);
        }
        writer.setSelection(writer.createPositionAt(parent, off));
      });
      return true;
    } catch (e) { this.error(e); return false; }
  }

  /** Put back punctuation and capitals in the selection, or the current paragraph when nothing is selected. Each
   * paragraph is done on its own; inline formatting inside a changed paragraph becomes plain text. */
  restorePunctuation(): Promise<boolean> {
    return this.replaceParts((c, text) => c.punct(text, this.lang()));
  }

  /** Replace the selection, or the current paragraph when nothing is selected, with its translation. Each paragraph
   * is translated on its own and keeps its place. Nothing changes if the document is edited meanwhile. */
  translateSelection(req: TranslateRequest): Promise<boolean> {
    return this.replaceParts((c, text) => {
      if (!c.translate) throw new Error("this client has no translate(); yellowmist 0.3.0 or later is needed");
      return c.translate(text, { ...req, from: req.from ?? this.lang() });
    });
  }
}
