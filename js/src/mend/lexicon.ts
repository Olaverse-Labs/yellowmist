// Per-language word lists for Mend: folded word -> count, the marked forms each word is written as, and
// edit-distance neighbours. Same results as ymkit.lexicon's SymSpell index (prefix 7, distance 2) without building
// it: a word is a SymSpell candidate exactly when the longest common subsequence of the two 7-character prefixes is
// at least the longer prefix's length minus 2. Words are bucketed by length, so a search only scans +-2 lengths.
import { foldText } from "./marks.js";

export const foldWord = (w: string, script: string) => foldText(w.toLowerCase(), script);

function lcs(a: string[], b: string[]): number {
  const m = b.length;
  let prev = new Array(m + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array(m + 1).fill(0);
    for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[m];
}

/** Optimal string alignment distance on code point arrays, with early exit above k. */
export function damerau(a: string[], b: string[], k = 99): number {
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > k) return k + 1;
  let prev2: number[] | null = null;
  let prev = Array.from({ length: lb + 1 }, (_, j) => j);
  for (let i = 1; i <= la; i++) {
    const cur = [i, ...new Array(lb).fill(0)];
    let lo = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] !== b[j - 1] ? 1 : 0;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);
      lo = Math.min(lo, cur[j]);
    }
    if (lo > k) return k + 1;
    prev2 = prev; prev = cur;
  }
  return prev[lb];
}

export class Lexicon {
  count = new Map<string, number>();
  forms = new Map<string, [string, number][]>();
  total = 1;
  private byLen = new Map<number, { w: string; cp: string[] }[]>();

  constructor(lines: string[], public script: string, public maxDistance = 2, public prefix = 7) {
    let total = 0;
    for (const line of lines) {
      const [f, c, forms] = [...line.split("\t"), "", ""];
      const n = parseInt(c, 10);
      this.count.set(f, n);
      total += n;
      if (forms) this.forms.set(f, forms.split("|").map(x => { const i = x.lastIndexOf(":"); return [x.slice(0, i), parseInt(x.slice(i + 1), 10)]; }));
      const cp = Array.from(f);
      let b = this.byLen.get(cp.length);
      if (!b) this.byLen.set(cp.length, (b = []));
      b.push({ w: f, cp });
    }
    this.total = Math.max(total, 1);
  }

  known(f: string): boolean { return this.count.has(f); }

  bestForm(f: string): string { const x = this.forms.get(f); return x ? x[0][0] : f; }

  logp(f: string): number { const c = this.count.get(f) ?? 0; return c ? Math.log(c / this.total) : -20; }

  neighbours(folded: string, maxDistance = this.maxDistance, limit = 8): [string, number][] {
    const k = maxDistance;
    const q = Array.from(folded);
    const qp = q.slice(0, this.prefix);
    const out: [string, number][] = [];
    for (let L = q.length - k; L <= q.length + k; L++) {
      for (const { w, cp } of this.byLen.get(L) ?? []) {
        if (w === folded) continue;
        const wp = cp.slice(0, this.prefix);
        if (lcs(wp, qp) < Math.max(wp.length, qp.length) - k) continue;          // not a SymSpell candidate
        const d = damerau(q, cp, k);
        if (d <= k) out.push([w, d]);
      }
    }
    // ties (same distance and count) broken by the word itself, so results are deterministic (ymkit orders ties by
    // Python set order, which varies between runs)
    out.sort((a, b) => a[1] - b[1] || this.count.get(b[0])! - this.count.get(a[0])! || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return out.slice(0, limit);
  }
}
