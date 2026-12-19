// Plain-text views of editor blocks, and the way back from text offsets to DOM positions.
// Text offsets are UTF-16 code units, as the yellowmist functions use. A <br> counts as one space; TinyMCE's
// zero-width caret characters, bogus padding <br>s and data-mce-bogus="all" elements (the ghost text) are skipped.

/** A block's text with, for every character, the DOM node and offset it comes from (offset -1: a <br>). */
export interface TextMap { text: string; nodes: Node[]; offs: number[] }

/** Marks our underline spans (data-ym-fix holds the fix id). */
export const FIX_ATTR = "data-ym-fix";
/** Marks the ghost-text span. */
export const GHOST_ATTR = "data-ym-ghost";

const SKIP = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT"]);

export function isBogusAll(n: Node): boolean {
  return n.nodeType === 1 && (n as Element).getAttribute("data-mce-bogus") === "all";
}

/** The text of `block`, leaving out nested blocks (e.g. a list inside a list item). */
export function textMap(block: Element, isBlock: (e: Element) => boolean): TextMap {
  const nodes: Node[] = [], offs: number[] = [];
  let text = "";
  const walk = (n: Node) => {
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        const d = (c as Text).data;
        for (let i = 0; i < d.length; i++) {
          const ch = d[i];
          if (ch === "\uFEFF") continue;                 // TinyMCE caret container
          nodes.push(c); offs.push(i);
          text += ch === "\u00a0" ? " " : ch;
        }
      } else if (c.nodeType === 1) {
        const e = c as Element;
        if (isBogusAll(e) || SKIP.has(e.nodeName) || e.getAttribute("contenteditable") === "false") continue;
        if (e.nodeName === "BR") {
          if (!e.hasAttribute("data-mce-bogus")) { nodes.push(e); offs.push(-1); text += " "; }
          continue;
        }
        if (isBlock(e)) continue;
        walk(e);
      }
    }
  };
  walk(block);
  return { text, nodes, offs };
}

type Point = [Node, number];

const indexIn = (n: Node): number => Array.prototype.indexOf.call(n.parentNode!.childNodes, n);

/** The DOM point just before character i. */
function before(m: TextMap, i: number): Point {
  const n = m.nodes[i], o = m.offs[i];
  return o < 0 ? [n.parentNode!, indexIn(n)] : [n, o];
}
/** The DOM point just after character i. */
function after(m: TextMap, i: number): Point {
  const n = m.nodes[i], o = m.offs[i];
  return o < 0 ? [n.parentNode!, indexIn(n) + 1] : [n, o + 1];
}

/** DOM point for a range start at text offset p (inside the text that follows). */
export function startPoint(m: TextMap, block: Element, p: number): Point {
  if (!m.text.length) return [block, 0];
  return p < m.text.length ? before(m, p) : after(m, m.text.length - 1);
}
/** DOM point for a range end or a caret at text offset p (attached to the text before it). */
export function endPoint(m: TextMap, block: Element, p: number): Point {
  if (!m.text.length) return [block, 0];
  return p > 0 ? after(m, Math.min(p, m.text.length) - 1) : before(m, 0);
}

/** The text offset of a DOM point inside the block: how many characters come before it. */
export function offsetOf(m: TextMap, node: Node, offset: number): number {
  const doc = node.ownerDocument ?? (node as Document);
  const r = doc.createRange();
  r.setStart(node, offset);
  let n = 0;
  for (let i = 0; i < m.nodes.length; i++) {
    const [pn, po] = before(m, i);
    if (r.comparePoint(pn, po) < 0) n = i + 1;
    else break;
  }
  return n;
}

/** A DOM range over text offsets [s, e) of the block. */
export function rangeOf(m: TextMap, block: Element, s: number, e: number): Range {
  const r = block.ownerDocument.createRange();
  const a = startPoint(m, block, s);
  r.setStart(a[0], a[1]);
  if (e <= s) { r.collapse(true); return r; }
  const b = endPoint(m, block, e);
  r.setEnd(b[0], b[1]);
  return r;
}

/** Wrap characters [s, e) in elements made by `make`, one per text node they cross (<br>s are left alone).
 * Call for the last range first: earlier offsets stay valid. */
export function wrap(m: TextMap, s: number, e: number, make: () => HTMLElement): void {
  const groups: { node: Text; a: number; b: number }[] = [];
  for (let i = s; i < e && i < m.nodes.length; i++) {
    if (m.offs[i] < 0) continue;
    const node = m.nodes[i] as Text, g = groups[groups.length - 1];
    if (g && g.node === node && g.b === m.offs[i]) g.b++;
    else groups.push({ node, a: m.offs[i], b: m.offs[i] + 1 });
  }
  for (let k = groups.length - 1; k >= 0; k--) {
    const { node, a, b } = groups[k];
    if (b < node.length) node.splitText(b);
    const mid = a > 0 ? node.splitText(a) : node;
    const el = make();
    mid.parentNode!.insertBefore(el, mid);
    el.appendChild(mid);
  }
}

/** Unwrap every element matching `selector` inside root, joining the text nodes it split. */
export function unwrapAll(root: Element, selector: string): number {
  const els = Array.from(root.querySelectorAll(selector));
  const parents = new Set<Node>();
  for (const el of els) {
    const p = el.parentNode;
    if (!p) continue;
    while (el.firstChild) p.insertBefore(el.firstChild, el);
    p.removeChild(el);
    parents.add(p);
  }
  for (const p of parents) if (p.isConnected) p.normalize();
  return els.length;
}
