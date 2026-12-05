// Glide decoding: a line-for-line port of python/yellowmist/tasks/glide_decode.py (the code the shipped cutoffs were
// measured with). The half-typed word is healed with a small beam search over the pieces that spell it, scored as a
// whole; then decoding is greedy, recording a candidate at each word end with the confidence so far.
export const PUNCTUATION = ".,!?;:";
export const MAX_WORDS = 6, MAX_CHARS = 48, MAX_STEPS = 16, BEAM = 4, HEAL_STEPS = 6, CONTEXT_CHARS = 1500;

/** [stem, need]: the text before the half-typed word, and the word with its leading space. Python slices by code
 * point, so this does too. */
export function splitWord(before: string): [string, string] {
  const cps = Array.from(before);
  const b = cps.slice(-CONTEXT_CHARS).join("");
  const space = b.lastIndexOf(" "), newline = b.lastIndexOf("\n");
  if (space > newline) return [b.slice(0, space), b.slice(space)];
  return [b.slice(0, newline + 1), b.slice(newline + 1)];
}

function logSoftmax(lg: Float32Array | Float64Array): Float64Array {
  let m = -Infinity;
  for (let i = 0; i < lg.length; i++) if (lg[i] > m) m = lg[i];
  let z = 0;
  for (let i = 0; i < lg.length; i++) z += Math.exp(lg[i] - m);
  const lz = Math.log(z), out = new Float64Array(lg.length);
  for (let i = 0; i < lg.length; i++) out[i] = lg[i] - m - lz;
  return out;
}

const cpLen = (s: string) => Array.from(s).length;
const words = (s: string) => s.split(/\s+/u).filter(Boolean).length;
const lastPunct = (s: string) => { const t = Array.from(s.trimEnd()); return t.length > 0 && PUNCTUATION.includes(t[t.length - 1]); };

type Beam = [number, number[], string, string];   // logp, ids, generated, need

const wordEnd = (t: string, gen: string) => /^\s/u.test(t) || t.includes("\n") || (lastPunct(gen) && gen.trim() !== "");

export class Decoder {
  private cache = new Map<string, Int32Array>();
  constructor(private logits: (ids: number[]) => Promise<Float32Array>, private texts: string[], private stop: Set<number>) {}

  allowed(need: string): Int32Array {
    let a = this.cache.get(need);
    if (!a) {
      const xs: number[] = [];
      this.texts.forEach((t, i) => { if (t && !this.stop.has(i) && (need.startsWith(t) || t.startsWith(need))) xs.push(i); });
      a = Int32Array.from(xs);
      if (this.cache.size > 4096) this.cache.clear();
      this.cache.set(need, a);
    }
    return a;
  }

  /** Pieces that complete the half-typed word (they start with all of it). */
  finishes(need: string): Int32Array { return this.allowed(need).filter((i) => this.texts[i].startsWith(need)); }

  /** Carry a healed path greedily to the end of its word, so whole words are compared. */
  private async finishWord(lp: number, ids0: number[], gen: string): Promise<[number, number[], string, number]> {
    const ids = [...ids0];
    let n = 0;
    while (n < 4 && cpLen(gen) <= MAX_CHARS) {
      if (lastPunct(gen) && gen.trim()) break;
      const lsm = logSoftmax(await this.logits(ids));
      let i = 0;
      for (let k = 1; k < lsm.length; k++) if (lsm[k] > lsm[i]) i = k;
      const t = this.texts[i];
      if (this.stop.has(i) || wordEnd(t, gen)) break;
      lp += lsm[i]; gen += t; ids.push(i); n++;
    }
    return [lp, ids, gen, n];
  }

  async candidates(prompt: number[], need: string, floor: number): Promise<[string, number][]> {
    const out: [string, number][] = [];
    const push = (g: string, c: number) => { if (!out.length || out[out.length - 1][0] !== g) out.push([g, c]); };
    let steps = 0, ids: number[], generated: string, conf: number;
    if (need) {
      let beams: Beam[] = [[0, [...prompt], "", need]];
      const done: Beam[] = [];
      let mass = 0;
      for (let s = 0; s < HEAL_STEPS; s++) {
        const nxt: Beam[] = [];
        for (const [lp, bids, gen, nd] of beams) {
          const lsm = logSoftmax(await this.logits(bids));
          const ok = this.allowed(nd);
          if (!ok.length) continue;
          const fin = this.finishes(nd);
          if (fin.length) { let m = 0; for (const i of fin) m += Math.exp(lsm[i]); mass += Math.exp(lp) * m; }
          const top = Array.from(ok).map((i, k) => [i, k]).sort((a, b) => lsm[b[0]] - lsm[a[0]] || a[1] - b[1]).slice(0, BEAM).map((x) => x[0]);
          for (const i of top) {
            const tc = Array.from(this.texts[i]), nc = Array.from(nd);
            const c = Math.min(nc.length, tc.length);
            const item: Beam = [lp + lsm[i], [...bids, i], gen + tc.slice(c).join(""), nc.slice(c).join("")];
            (item[3] ? nxt : done).push(item);
          }
        }
        steps++;
        beams = nxt.sort((a, b) => b[0] - a[0]).slice(0, BEAM);
        if (!beams.length || (done.length && Math.max(...done.map((d) => d[0])) >= beams[0][0])) break;
      }
      if (!done.length || !mass) return out;
      const words: [number, number[], string][] = [];
      for (const [lp0, ids0, gen0] of [...done].sort((a, b) => b[0] - a[0]).slice(0, BEAM)) {
        const [lp, wids, gen, n] = await this.finishWord(lp0, ids0, gen0);
        steps = Math.max(steps, n);
        words.push([lp, wids, gen]);
      }
      const best = words.reduce((a, b) => (b[0] > a[0] ? b : a));
      ids = best[1]; generated = best[2]; conf = Math.min(1, Math.exp(best[0]) / mass);
      if (lastPunct(generated) && generated.trim()) out.push([generated, conf]);
    } else {
      ids = [...prompt]; generated = ""; conf = 1;
    }
    while (steps < MAX_STEPS && conf >= floor && cpLen(generated) <= MAX_CHARS && words(generated) <= MAX_WORDS) {
      const lsm = logSoftmax(await this.logits(ids));
      let i = 0;
      for (let k = 1; k < lsm.length; k++) if (lsm[k] > lsm[i]) i = k;
      const t = this.texts[i];
      if (this.stop.has(i) || t.includes("\n")) { if (generated) push(generated, conf); break; }
      if (/^\s/u.test(t) && generated) push(generated, conf);
      conf *= Math.exp(lsm[i]);
      generated += t;
      ids.push(i);
      steps++;
      if (lastPunct(generated) && generated.trim()) out.push([generated, conf]);
    }
    return out;
  }
}
