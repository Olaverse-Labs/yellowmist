//! Glide decoding: a line-for-line port of the Python package's decoder (yellowmist/tasks/glide_decode.py), which the
//! calibration bench also uses, so the shipped cutoffs hold here too.
//!
//! The half-typed word is "healed": the prompt stops before it, and a small beam search finds the most likely pieces
//! that spell it out, scoring each path as a whole. Each healed path is carried greedily to the end of its word and
//! whole words are compared; the confidence is the word's probability over the probability of all explored paths
//! that spell what was typed. After the word, decoding is greedy; a candidate is recorded at each word end.

use std::collections::{HashMap, HashSet};

use crate::error::Result;
use crate::text::{char_len, skip_chars};

pub const PUNCTUATION: &str = ".,!?;:";
const MAX_WORDS: usize = 6;
const MAX_CHARS: usize = 48;
const MAX_STEPS: usize = 16;
const BEAM: usize = 4;
const HEAL_STEPS: usize = 6;
const CONTEXT_CHARS: usize = 1500;

/// (stem, need): the text before the half-typed word, and the word with its leading space (pieces carry it).
pub fn split_word(before: &str) -> (String, String) {
    let n = char_len(before);
    let before: String = if n > CONTEXT_CHARS { skip_chars(before, n - CONTEXT_CHARS) } else { before.to_string() };
    let space = before.rfind(' ');
    let newline = before.rfind('\n');
    match (space, newline) {
        (Some(s), nl) if nl.map_or(true, |x| s > x) => (before[..s].to_string(), before[s..].to_string()),
        (_, Some(nl)) => (before[..nl + 1].to_string(), before[nl + 1..].to_string()),
        _ => (String::new(), before),
    }
}

fn log_softmax(lg: &[f32]) -> Vec<f64> {
    let m = lg.iter().fold(f64::NEG_INFINITY, |a, &b| a.max(b as f64));
    let s: f64 = lg.iter().map(|&x| (x as f64 - m).exp()).sum();
    let ls = s.ln();
    lg.iter().map(|&x| x as f64 - m - ls).collect()
}

fn argmax(v: &[f64]) -> usize {
    let mut b = 0;
    for (i, x) in v.iter().enumerate() {
        if *x > v[b] {
            b = i;
        }
    }
    b
}

fn ends_with_punct(s: &str) -> bool {
    !s.trim().is_empty() && s.trim_end().chars().last().map_or(false, |c| PUNCTUATION.contains(c))
}

fn word_end(t: &str, generated: &str) -> bool {
    t.chars().next().map_or(false, char::is_whitespace) || t.contains('\n') || ends_with_punct(generated)
}

pub struct Decoder {
    pub texts: Vec<String>,
    pub stop: HashSet<usize>,
    allowed: HashMap<String, Vec<usize>>,
}

type Beam = (f64, Vec<u32>, String, String);

impl Decoder {
    pub fn new(texts: Vec<String>, stop: HashSet<usize>) -> Self {
        Decoder { texts, stop, allowed: HashMap::new() }
    }

    /// Ids of pieces consistent with the rest of the half-typed word.
    fn allowed(&mut self, need: &str) -> Vec<usize> {
        if let Some(a) = self.allowed.get(need) {
            return a.clone();
        }
        let a: Vec<usize> = self
            .texts
            .iter()
            .enumerate()
            .filter(|(i, t)| !t.is_empty() && !self.stop.contains(i) && (need.starts_with(t.as_str()) || t.starts_with(need)))
            .map(|(i, _)| i)
            .collect();
        if self.allowed.len() > 4096 {
            self.allowed.clear();
        }
        self.allowed.insert(need.to_string(), a.clone());
        a
    }

    /// Ids of pieces that complete the half-typed word (they start with all of it).
    fn finishes(&mut self, need: &str) -> Vec<usize> {
        let a = self.allowed(need);
        a.into_iter().filter(|&i| self.texts[i].starts_with(need)).collect()
    }

    fn finish_word(
        &self,
        logits: &mut dyn FnMut(&[u32]) -> Result<Vec<f32>>,
        mut lp: f64,
        mut ids: Vec<u32>,
        mut gen: String,
    ) -> Result<(f64, Vec<u32>, String, usize)> {
        let mut n = 0;
        while n < 4 && char_len(&gen) <= MAX_CHARS {
            if ends_with_punct(&gen) {
                break;
            }
            let lsm = log_softmax(&logits(&ids)?);
            let i = argmax(&lsm);
            let t = &self.texts[i];
            if self.stop.contains(&i) || word_end(t, &gen) {
                break;
            }
            lp += lsm[i];
            gen.push_str(t);
            ids.push(i as u32);
            n += 1;
        }
        Ok((lp, ids, gen, n))
    }

    /// [(suggestion, confidence)] ending at word boundaries; stops below `floor`.
    pub fn candidates(
        &mut self,
        logits: &mut dyn FnMut(&[u32]) -> Result<Vec<f32>>,
        prompt: &[u32],
        need: &str,
        floor: f64,
    ) -> Result<Vec<(String, f64)>> {
        let mut out: Vec<(String, f64)> = vec![];
        let mut steps = 0usize;
        let (mut ids, mut generated, mut conf): (Vec<u32>, String, f64);
        if !need.is_empty() {
            let mut beams: Vec<Beam> = vec![(0.0, prompt.to_vec(), String::new(), need.to_string())];
            let mut done: Vec<Beam> = vec![];
            let mut mass = 0.0f64;
            for _ in 0..HEAL_STEPS {
                let mut nxt: Vec<Beam> = vec![];
                for (lp, bids, gen, nd) in &beams {
                    let lsm = log_softmax(&logits(bids)?);
                    let ok = self.allowed(nd);
                    if ok.is_empty() {
                        continue;
                    }
                    let fin = self.finishes(nd);
                    if !fin.is_empty() {
                        mass += lp.exp() * fin.iter().map(|&i| lsm[i].exp()).sum::<f64>();
                    }
                    let mut order = ok.clone();
                    order.sort_by(|a, b| lsm[*b].partial_cmp(&lsm[*a]).unwrap_or(std::cmp::Ordering::Equal)); // stable
                    for &i in order.iter().take(BEAM) {
                        let t = &self.texts[i];
                        let c = char_len(nd).min(char_len(t));
                        let mut nids = bids.clone();
                        nids.push(i as u32);
                        let item = (lp + lsm[i], nids, format!("{gen}{}", skip_chars(t, c)), skip_chars(nd, c));
                        if item.3.is_empty() {
                            done.push(item)
                        } else {
                            nxt.push(item)
                        }
                    }
                }
                steps += 1;
                nxt.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
                nxt.truncate(BEAM);
                beams = nxt;
                let best_done = done.iter().map(|d| d.0).fold(f64::NEG_INFINITY, f64::max);
                if beams.is_empty() || (!done.is_empty() && best_done >= beams[0].0) {
                    break;
                }
            }
            if done.is_empty() || mass == 0.0 {
                return Ok(out);
            }
            done.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
            let mut words: Vec<(f64, Vec<u32>, String)> = vec![];
            for (lp, dids, gen, _) in done.into_iter().take(BEAM) {
                let (lp, dids, gen, n) = self.finish_word(logits, lp, dids, gen)?;
                steps = steps.max(n);
                words.push((lp, dids, gen));
            }
            let mut best = 0;
            for (k, w) in words.iter().enumerate() {
                if w.0 > words[best].0 {
                    best = k;
                }
            }
            let (lp, wids, wgen) = words.swap_remove(best);
            conf = (lp.exp() / mass).min(1.0);
            ids = wids;
            generated = wgen;
            if ends_with_punct(&generated) {
                out.push((generated.clone(), conf));
            }
        } else {
            ids = prompt.to_vec();
            generated = String::new();
            conf = 1.0;
        }
        while steps < MAX_STEPS && conf >= floor && char_len(&generated) <= MAX_CHARS && generated.split_whitespace().count() <= MAX_WORDS {
            let lsm = log_softmax(&logits(&ids)?);
            let i = argmax(&lsm);
            let t = self.texts[i].clone();
            let fresh = |out: &Vec<(String, f64)>, g: &str| out.last().map_or(true, |o| o.0 != g);
            if self.stop.contains(&i) || t.contains('\n') {
                if !generated.is_empty() && fresh(&out, &generated) {
                    out.push((generated.clone(), conf));
                }
                break;
            }
            if t.chars().next().map_or(false, char::is_whitespace) && !generated.is_empty() && fresh(&out, &generated) {
                out.push((generated.clone(), conf));
            }
            conf *= lsm[i].exp();
            generated.push_str(&t);
            ids.push(i as u32);
            steps += 1;
            if ends_with_punct(&generated) {
                out.push((generated.clone(), conf));
            }
        }
        Ok(out)
    }
}
