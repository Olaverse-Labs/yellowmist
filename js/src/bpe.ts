// A small byte-level BPE tokenizer for Glide's tokenizer.json (GPT-2 style: NFC normaliser, ByteLevel pre-tokenizer
// with the GPT-2 split pattern, BPE merges by rank, ByteLevel decoder). Encodes plain text (special tokens are
// added by id, never parsed from text) and decodes single tokens the way Hugging Face tokenizers does.

const SPLIT = /'s|'t|'re|'ve|'m|'ll|'d| ?\p{L}+| ?\p{N}+| ?[^\s\p{L}\p{N}]+|\s+(?!\S)|\s+/gu;

function bytesToUnicode(): Map<number, string> {
  const bs: number[] = [];
  for (let b = 33; b <= 126; b++) bs.push(b);
  for (let b = 161; b <= 172; b++) bs.push(b);
  for (let b = 174; b <= 255; b++) bs.push(b);
  const cs = [...bs];
  let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) { bs.push(b); cs.push(256 + n); n++; }
  const m = new Map<number, string>();
  bs.forEach((b, i) => m.set(b, String.fromCodePoint(cs[i])));
  return m;
}

const B2U = bytesToUnicode();
const U2B = new Map<string, number>([...B2U].map(([b, u]) => [u, b]));
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });   // keep a BOM token as "\ufeff", like Python

export class ByteBPE {
  private vocab = new Map<string, number>();
  private inv: string[] = [];
  private ranks = new Map<string, number>();
  private special = new Set<number>();
  private cache = new Map<string, number[]>();

  constructor(json: any) {
    for (const [t, i] of Object.entries(json.model.vocab as Record<string, number>)) { this.vocab.set(t, i); this.inv[i] = t; }
    (json.model.merges as any[]).forEach((m, r) => {
      const [a, b] = Array.isArray(m) ? m : String(m).split(" ");
      this.ranks.set(a + " " + b, r);
    });
    for (const a of json.added_tokens ?? []) {
      this.vocab.set(a.content, a.id); this.inv[a.id] = a.content;
      if (a.special) this.special.add(a.id);
    }
  }

  get size(): number { return this.inv.length; }
  tokenToId(t: string): number | undefined { return this.vocab.get(t); }

  private bpe(word: string): number[] {
    const hit = this.cache.get(word);
    if (hit) return hit;
    let parts = Array.from(word);
    while (parts.length > 1) {
      let best = -1, bestRank = Infinity;
      for (let i = 0; i < parts.length - 1; i++) {
        const r = this.ranks.get(parts[i] + " " + parts[i + 1]);
        if (r !== undefined && r < bestRank) { bestRank = r; best = i; }
      }
      if (best < 0) break;
      const a = parts[best], b = parts[best + 1];
      const next: string[] = [];
      for (let i = 0; i < parts.length; i++) {
        if (i < parts.length - 1 && parts[i] === a && parts[i + 1] === b) { next.push(a + b); i++; }
        else next.push(parts[i]);
      }
      parts = next;
    }
    const ids = parts.map(p => this.vocab.get(p)!).filter(x => x !== undefined);
    if (this.cache.size < 50000) this.cache.set(word, ids);
    return ids;
  }

  encode(text: string): number[] {
    const out: number[] = [];
    for (const m of text.normalize("NFC").matchAll(SPLIT)) {
      const mapped = Array.from(enc.encode(m[0])).map(b => B2U.get(b)!).join("");
      out.push(...this.bpe(mapped));
    }
    return out;
  }

  /** One token as text, like tokenizer.decode([id]) (special tokens decode to ""; partial UTF-8 to U+FFFD). */
  decodeOne(id: number): string {
    if (this.special.has(id)) return "";
    const t = this.inv[id];
    if (t === undefined) return "";
    const bytes = Array.from(t).map(c => U2B.get(c));
    if (bytes.some(b => b === undefined)) return t;                 // an added non-byte token
    return dec.decode(new Uint8Array(bytes as number[]));
  }
}
