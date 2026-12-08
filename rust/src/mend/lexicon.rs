//! Per-language word lists for Mend: a port of the Python package's yellowmist/mend/lexicon.py. Folded word -> count,
//! the marked forms each word is written as, and a SymSpell-style delete index for edit-distance neighbours.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::path::Path;

use flate2::read::GzDecoder;

use super::marks::fold_text;
use crate::error::Result;
use crate::text::{char_len, take_chars};

/// Python's str.lower().
pub fn lower(s: &str) -> String {
    s.to_lowercase()
}

pub fn fold_word(w: &str, script: &str) -> String {
    fold_text(&lower(w), script)
}

pub struct Lexicon {
    pub count: HashMap<String, u64>,
    pub forms: HashMap<String, Vec<(String, u64)>>,
    total: u64,
    max_distance: usize,
    prefix: usize,
    deletes: HashMap<String, Vec<String>>,
}

fn deletes_of(w: &str, k: usize) -> HashSet<String> {
    let mut out: HashSet<String> = HashSet::from([w.to_string()]);
    let mut frontier = out.clone();
    for _ in 0..k {
        let mut nxt = HashSet::new();
        for x in &frontier {
            let cs: Vec<char> = x.chars().collect();
            for i in 0..cs.len() {
                nxt.insert(cs[..i].iter().chain(&cs[i + 1..]).collect::<String>());
            }
        }
        out.extend(nxt.iter().cloned());
        frontier = nxt;
    }
    out
}

impl Lexicon {
    pub fn load(path: &Path) -> Result<Lexicon> {
        let (max_distance, prefix) = (2, 7);
        let mut count = HashMap::new();
        let mut forms = HashMap::new();
        let mut words = vec![];
        for line in BufReader::new(GzDecoder::new(std::fs::File::open(path)?)).lines() {
            let line = line?;
            let mut p = line.split('\t');
            let f = p.next().unwrap_or("").to_string();
            let c: u64 = p.next().unwrap_or("0").parse().unwrap_or(0);
            let fs = p.next().unwrap_or("");
            if !fs.is_empty() {
                let v: Vec<(String, u64)> = fs
                    .split('|')
                    .filter_map(|x| x.rsplit_once(':').map(|(a, b)| (a.to_string(), b.parse().unwrap_or(0))))
                    .collect();
                forms.insert(f.clone(), v);
            }
            if count.insert(f.clone(), c).is_none() {
                words.push(f);
            }
        }
        let total = count.values().sum::<u64>().max(1);
        let mut deletes: HashMap<String, Vec<String>> = HashMap::new();
        for w in &words {
            for d in deletes_of(&take_chars(w, prefix), max_distance) {
                deletes.entry(d).or_default().push(w.clone());
            }
        }
        Ok(Lexicon { count, forms, total, max_distance, prefix, deletes })
    }

    pub fn known(&self, folded: &str) -> bool {
        self.count.contains_key(folded)
    }

    /// Most frequent written form (with marks) of a folded word.
    pub fn best_form(&self, folded: &str) -> String {
        self.forms.get(folded).and_then(|f| f.first()).map(|f| f.0.clone()).unwrap_or_else(|| folded.to_string())
    }

    /// Words within edit distance (Damerau-Levenshtein), nearest and most frequent first, excluding the word.
    pub fn neighbours(&self, folded: &str, max_distance: Option<usize>, limit: usize) -> Vec<(String, usize)> {
        let k = max_distance.unwrap_or(self.max_distance);
        let mut cands: HashSet<&String> = HashSet::new();
        for d in deletes_of(&take_chars(folded, self.prefix), k) {
            if let Some(v) = self.deletes.get(&d) {
                cands.extend(v.iter());
            }
        }
        let n = char_len(folded);
        let mut scored: Vec<(String, usize)> = vec![];
        for c in cands {
            if c == folded || char_len(c).abs_diff(n) > k {
                continue;
            }
            let dist = damerau(folded, c, k);
            if dist <= k {
                scored.push((c.clone(), dist));
            }
        }
        scored.sort_by(|a, b| a.1.cmp(&b.1).then(self.count[&b.0].cmp(&self.count[&a.0])).then(a.0.cmp(&b.0)));
        scored.truncate(limit);
        scored
    }

    /// Log relative frequency; unknown words get -20 (the constant Mend trains with).
    pub fn logp(&self, folded: &str) -> f64 {
        match self.count.get(folded) {
            Some(&c) if c > 0 => (c as f64 / self.total as f64).ln(),
            _ => -20.0,
        }
    }
}

/// Optimal string alignment distance, with early exit above k.
pub fn damerau(a: &str, b: &str, k: usize) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let (la, lb) = (a.len(), b.len());
    if la.abs_diff(lb) > k {
        return k + 1;
    }
    let mut prev2: Option<Vec<usize>> = None;
    let mut prev: Vec<usize> = (0..=lb).collect();
    for i in 1..=la {
        let mut cur = vec![0usize; lb + 1];
        cur[0] = i;
        let mut lo = i;
        for j in 1..=lb {
            let cost = usize::from(a[i - 1] != b[j - 1]);
            cur[j] = (prev[j] + 1).min(cur[j - 1] + 1).min(prev[j - 1] + cost);
            if let Some(p2) = &prev2 {
                if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                    cur[j] = cur[j].min(p2[j - 2] + 1);
                }
            }
            lo = lo.min(cur[j]);
        }
        if lo > k {
            return k + 1;
        }
        prev2 = Some(prev);
        prev = cur;
    }
    prev[lb]
}
