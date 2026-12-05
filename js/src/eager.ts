// One knob for how often suggestions appear: `eagerness`, 0-1 (a port of python/yellowmist/eager.py). 0.5 keeps each
// language's calibrated settings; higher shows more (confidence bars scaled down to a quarter at 1, shorter
// suggestions allowed), lower shows fewer (bars up to 4x at 0). For autocorrect, above 0.75 it also stops protecting
// words that are common as typed, so tone marks go back on common unmarked words. Explicit settings still win.
import { YellowMistError } from "./manifest.js";

export function factor(e: number): number {
  if (!(e >= 0 && e <= 1)) throw new YellowMistError("eagerness must be between 0 and 1");
  return 4 ** (1 - 2 * e);
}
const prob = (x: number, f: number) => Math.min(0.99, Math.max(0.005, x * f));
// Python's round() rounds halves to even; the steps here never land on .5 except at e = 0.625 / 0.875, so match it
const roundHalfEven = (x: number) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; };
export const minChars = (mc: number, e: number) => Math.max(2, mc - roundHalfEven((e - 0.5) * 4));

export function glideSettings(s: Record<string, any>, e: number): Record<string, any> {
  const f = factor(e), o = { ...s };
  if (o.glide_cutoff !== null && o.glide_cutoff !== undefined) o.glide_cutoff = prob(Number(o.glide_cutoff), f);
  if (o.bigram_cutoff !== null && o.bigram_cutoff !== undefined) o.bigram_cutoff = prob(Number(o.bigram_cutoff), f);
  o.min_chars = minChars(Number(o.min_chars ?? 4), e);
  return o;
}

export function mendSettings(s: Record<string, any>, e: number): Record<string, any> {
  const f = factor(e), o = { ...s };
  o.tau = prob(Number(o.tau), f);
  o.margin = Number(o.margin) * f;
  o.minConf = prob(Number(o.minConf), f);
  if (o.guard !== null && o.guard !== undefined) o.guard = e > 0.75 ? null : Math.min(1, Number(o.guard) / f);
  return o;
}
