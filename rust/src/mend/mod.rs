//! YellowMIST Mend on ONNX: autocorrect (wrong and real-word errors) plus tone-mark and accent restoration. A port of
//! the Python package's yellowmist/mend/system.py, step for step:
//!   1. encode the typed text; the encoder's word head flags words whose "this word is wrong" score >= tau
//!   2. for a flagged word: neighbours within edit distance 2 in the language's word list, scored by the candidate
//!      head; change it only when the best candidate beats the typed word by `margin` (more if the typed form is a
//!      common spelling: the guard)
//!   3. restoration pass on the corrected text: put back tone marks and accents where the model is confident,
//!      keeping any marks the person typed
//! Per-language settings (tau, margin, min_conf, guard, mode) come from calibration.json.
//! Mend 1.1 models read two more inputs per grapheme (mend_onnx.json "inputs"): "tm" (the marks the person typed)
//! and "lx" (the word's word-list bucket); Mend 1.0 models read ids and lang only.

pub mod lexicon;
pub mod marks;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ort::session::Session;
use ort::value::Tensor;
use serde_json::Value;
use unicode_general_category::{get_general_category, GeneralCategory as G};

use crate::error::{err, Result};
use crate::hub::{fetch, fetch_json};
use crate::manifest::ModelRef;
use crate::runtime::{session, Precision};
use lexicon::{fold_word, lower, Lexicon};
use marks::{apply, fold_text, graphemes, nfc, pairs, restores};

const PUNCT: &str = ".,;:!?\"'()[]«»“”‘’…";

/// What a fix changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    /// a word that is not a word (a typo)
    Spelling,
    /// a real word used wrongly
    Context,
    /// tone marks or accents put back
    Accents,
}

impl Kind {
    /// Every kind: the default for `MendOptions::kinds`.
    pub const ALL: [Kind; 3] = [Kind::Spelling, Kind::Context, Kind::Accents];
    /// "spelling", "context" or "accents", as in the Python and JavaScript packages.
    pub fn as_str(&self) -> &'static str {
        match self {
            Kind::Spelling => "spelling",
            Kind::Context => "context",
            Kind::Accents => "accents",
        }
    }
}

/// A folded word's word-list bucket: 0 no word; 1-4 in the list, seen <3 / <30 / <300 / 300+ times; 5 not in the
/// list, nothing 1 edit away; 6-8 not in the list, most frequent word 1 edit away seen <30 / <300 / 300+ times.
pub fn lex_bucket(tf: &str, lex: Option<&Lexicon>) -> i64 {
    let Some(lex) = lex else { return 0 };
    if tf.is_empty() {
        return 0;
    }
    let n = *lex.count.get(tf).unwrap_or(&0);
    if n > 0 {
        return if n < 3 { 1 } else if n < 30 { 2 } else if n < 300 { 3 } else { 4 };
    }
    let nb = lex.neighbours(tf, Some(1), 1);
    if nb.is_empty() {
        return 5;
    }
    let c = *lex.count.get(&nb[0].0).unwrap_or(&0);
    if c < 30 { 6 } else if c < 300 { 7 } else { 8 }
}

fn ignored_tok(tok: &str, ignore: &std::collections::HashSet<String>) -> bool {
    !ignore.is_empty() && ignore.contains(&nfc(&lower(&split_core(tok).1)))
}

/// '"Hello,' -> ('"', 'Hello', ',')
pub fn split_core(tok: &str) -> (String, String, String) {
    let cs: Vec<char> = tok.chars().collect();
    let (mut i, mut j) = (0, cs.len());
    while i < j && PUNCT.contains(cs[i]) {
        i += 1;
    }
    while j > i && PUNCT.contains(cs[j - 1]) {
        j -= 1;
    }
    (cs[..i].iter().collect(), cs[i..j].iter().collect(), cs[j..].iter().collect())
}

/// Python's str.isalpha(): every character a letter (categories Lu, Ll, Lt, Lm, Lo), and not empty.
fn is_alpha(s: &str) -> bool {
    !s.is_empty()
        && s.chars().all(|c| matches!(get_general_category(c), G::UppercaseLetter | G::LowercaseLetter | G::TitlecaseLetter | G::ModifierLetter | G::OtherLetter))
}

/// Python's str.isupper(): at least one cased character, and no lowercase ones.
fn is_upper(s: &str) -> bool {
    s.chars().any(|c| c.is_uppercase()) && !s.chars().any(|c| c.is_lowercase())
}

fn match_case(src: &str, w: &str) -> String {
    if is_upper(src) && src.chars().count() > 1 {
        return w.to_uppercase();
    }
    if src.chars().next().map_or(false, |c| is_upper(&c.to_string())) {
        let mut it = w.chars();
        return match it.next() {
            Some(f) => f.to_uppercase().chain(it).collect(),
            None => String::new(),
        };
    }
    w.to_string()
}

/// The result of `mend`: what to show, the model's correction, and the language's mode.
#[derive(Debug, Clone, PartialEq)]
pub struct MendResult {
    /// what to show: the correction when the language's mode is "auto", else the input unchanged
    pub text: String,
    /// the model's corrected text, whatever the mode
    pub suggestion: String,
    /// "auto" (apply), "suggest" (offer, do not apply) or "off" (the language is not supported well)
    pub mode: String,
}

/// Overrides for one call; unset fields keep the language's calibrated settings.
#[derive(Debug, Clone, Default)]
pub struct Over {
    pub mode: Option<String>,
    pub tau: Option<f64>,
    pub margin: Option<f64>,
    pub min_conf: Option<f64>,
    pub eagerness: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct Settings {
    pub mode: String,
    pub tau: f64,
    pub margin: f64,
    pub min_conf: f64,
    pub guard: Option<f64>,
    /// word-list gate: also try words not in the word list whose most frequent neighbour 1 edit away was seen at
    /// least this many times (None = off)
    pub lex_gate: Option<f64>,
    /// such fixes need this many times the margin
    pub lex_margin: f64,
}

pub struct MendModel {
    reference: ModelRef,
    meta: Value,
    cal: Value,
    labels: Vec<String>,
    legal: HashMap<String, HashMap<String, Vec<usize>>>,
    langs: Vec<String>,
    k: usize,
    char_id: HashMap<String, i64>,
    enc: Mutex<Session>,
    cand: Mutex<Session>,
    pub length: usize,
    clen: usize,
    maxc: usize,
    fw: Vec<f32>,
    fb: f32,
    lex: Mutex<HashMap<String, Option<Arc<Lexicon>>>>,
    lab_id: HashMap<String, i64>,
    uses_tm: bool,
    uses_lx: bool,
}

impl MendModel {
    pub fn load(r: &ModelRef, precision: Precision) -> Result<MendModel> {
        let meta = fetch_json(r, "mend_onnx.json")?;
        let spec = fetch_json(r, "vocab.json")?;
        let cal = fetch_json(r, "calibration.json").unwrap_or(Value::Null);
        let strs = |v: &Value| -> Vec<String> { v.as_array().map(|a| a.iter().map(|x| x.as_str().unwrap_or("").to_string()).collect()).unwrap_or_default() };
        let mut legal = HashMap::new();
        if let Some(o) = spec["legal"].as_object() {
            for (lang, m) in o {
                let mut per = HashMap::new();
                if let Some(m) = m.as_object() {
                    for (base, ids) in m {
                        per.insert(base.clone(), ids.as_array().map(|a| a.iter().map(|x| x.as_u64().unwrap_or(0) as usize).collect()).unwrap_or_default());
                    }
                }
                legal.insert(lang.clone(), per);
            }
        }
        let char_id = strs(&spec["chars"]).into_iter().enumerate().map(|(i, c)| (c, i as i64)).collect();
        let enc_file = match precision {
            Precision::Auto => meta["recommended_encoder"].as_str(),
            Precision::Int8 => meta["files"]["encoder_int8"].as_str(),
            Precision::Fp32 => meta["files"]["encoder_fp32"].as_str(),
        };
        let Some(enc_file) = enc_file else { return err("mend_onnx.json names no encoder for this precision") };
        let enc = session(&fetch(r, enc_file)?)?;
        let cand = session(&fetch(r, meta["files"]["cand"].as_str().unwrap_or("cand.onnx"))?)?;
        let labels = strs(&spec["labels"]);
        let lab_id = labels.iter().enumerate().map(|(i, l)| (l.clone(), i as i64)).collect();
        let inputs = strs(&meta["inputs"]);
        let (uses_tm, uses_lx) = (inputs.iter().any(|x| x == "tm"), inputs.iter().any(|x| x == "lx"));
        Ok(MendModel {
            reference: r.clone(),
            labels,
            lab_id,
            uses_tm,
            uses_lx,
            langs: strs(&spec["langs"]),
            k: spec["K"].as_u64().unwrap_or(20) as usize,
            legal,
            char_id,
            enc: Mutex::new(enc),
            cand: Mutex::new(cand),
            length: meta["length"].as_u64().unwrap_or(512) as usize,
            clen: meta["clen"].as_u64().unwrap_or(24) as usize,
            maxc: meta["maxc"].as_u64().unwrap_or(16) as usize,
            fw: meta["feat"]["weight"].as_array().map(|a| a.iter().map(|x| x.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or_default(),
            fb: meta["feat"]["bias"].as_f64().unwrap_or(0.0) as f32,
            meta,
            cal,
            lex: Mutex::new(HashMap::new()),
        })
    }

    pub fn supports(&self, label: &str) -> bool {
        self.langs.iter().any(|l| l == label)
    }

    pub fn settings(&self, label: &str, over: &Over) -> Result<Settings> {
        let own = &self.cal["per_lang"][label];
        let g = |k: &str, d: Option<f64>| -> Option<f64> {
            if !own[k].is_null() || own.get(k).is_some() {
                return own[k].as_f64();
            }
            if self.cal.get(k).is_some() {
                return self.cal[k].as_f64();
            }
            d
        };
        let mut s = Settings {
            mode: own["mode"].as_str().unwrap_or("auto").to_string(),
            tau: g("tau", Some(0.5)).unwrap_or(0.5),
            margin: g("margin", Some(1.0)).unwrap_or(1.0),
            min_conf: g("min_conf", Some(0.5)).unwrap_or(0.5),
            guard: g("guard", None),
            lex_gate: g("lex_gate", None),
            lex_margin: g("lex_margin", Some(1.5)).unwrap_or(1.5),
        };
        if let Some(e) = over.eagerness {
            let f = crate::eager::factor(e)?;
            let prob = |x: f64| (x * f).clamp(0.005, 0.99);
            s.tau = prob(s.tau);
            s.margin *= f;
            s.min_conf = prob(s.min_conf);
            if let Some(gd) = s.guard {
                s.guard = if e > 0.75 { None } else { Some((gd / f).min(1.0)) };
            }
        }
        if let Some(m) = &over.mode {
            if !["auto", "suggest", "off"].contains(&m.as_str()) {
                return err("mode must be \"auto\", \"suggest\" or \"off\"");
            }
            s.mode = m.clone();
        }
        if let Some(x) = over.tau {
            s.tau = x;
        }
        if let Some(x) = over.margin {
            s.margin = x;
        }
        if let Some(x) = over.min_conf {
            s.min_conf = x;
        }
        Ok(s)
    }

    fn lexicon(&self, label: &str) -> Option<Arc<Lexicon>> {
        let mut m = self.lex.lock().unwrap();
        if let Some(l) = m.get(label) {
            return l.clone();
        }
        let l = fetch(&self.reference, &format!("wordlists/{label}.tsv.gz")).ok().and_then(|p| Lexicon::load(&p).ok()).map(Arc::new);
        m.insert(label.to_string(), l.clone());
        l
    }

    fn cid(&self, s: &str) -> i64 {
        *self.char_id.get(s).unwrap_or(&1)
    }

    /// (per-character label logits n x C, "wrong word" logits n, query vectors n x D)
    /// `tm` / `lx`: typed marks and word-list buckets per position (Mend 1.1 models; ignored by 1.0 models)
    fn encoder(&self, ids: &[i64], label: &str, tm: Option<&[i64]>, lx: Option<&[i64]>) -> Result<(Vec<Vec<f32>>, Vec<f32>, Vec<Vec<f32>>)> {
        let l = self.length;
        let pad = |v: Option<&[i64]>| -> Vec<i64> {
            let mut x = vec![0i64; l];
            if let Some(v) = v {
                if v.len() == ids.len() {
                    x[..v.len()].copy_from_slice(v);
                }
            }
            x
        };
        let lang = self.langs.iter().position(|x| x == label).unwrap_or(0) as i64;
        let mut inputs = ort::inputs! {"ids" => Tensor::from_array(([1usize, l], pad(Some(ids))))?, "lang" => Tensor::from_array(([1usize], vec![lang]))?};
        if self.uses_tm {
            inputs.push((std::borrow::Cow::from("tm"), ort::session::SessionInputValue::from(Tensor::from_array(([1usize, l], pad(tm)))?)));
        }
        if self.uses_lx {
            inputs.push((std::borrow::Cow::from("lx"), ort::session::SessionInputValue::from(Tensor::from_array(([1usize, l], pad(lx)))?)));
        }
        let mut enc = self.enc.lock().unwrap();
        let out = enc.run(inputs)?;
        let n = ids.len();
        let rows = |k: usize| -> Result<Vec<Vec<f32>>> {
            let (shape, d) = out[k].try_extract_tensor::<f32>()?;
            let c = if shape.len() == 3 { shape[2] as usize } else { 1 };
            Ok((0..n).map(|t| d[t * c..(t + 1) * c].to_vec()).collect())
        };
        let cl = rows(0)?;
        let det: Vec<f32> = rows(1)?.into_iter().map(|r| r[0]).collect();
        let qh = rows(2)?;
        Ok((cl, det, qh))
    }

    fn cand_vecs(&self, rows: &[Vec<i64>]) -> Result<Vec<Vec<f32>>> {
        let n = rows.len();
        let flat: Vec<i64> = rows.iter().flatten().copied().collect();
        let mut cand = self.cand.lock().unwrap();
        let out = cand.run(ort::inputs! {"cand_ids" => Tensor::from_array(([n, self.clen], flat))?})?;
        let (shape, d) = out[0].try_extract_tensor::<f32>()?;
        let dim = shape[shape.len() - 1] as usize;
        Ok((0..n).map(|i| d[i * dim..(i + 1) * dim].to_vec()).collect())
    }

    fn valid_as_typed(&self, core: &str, lex: Option<&Lexicon>, script: &str, guard: Option<f64>) -> bool {
        let (Some(guard), Some(lex)) = (guard, lex) else { return false };
        if core.is_empty() {
            return false;
        }
        let f = fold_word(core, script);
        let n = *lex.count.get(&f).unwrap_or(&0);
        let gmin = self.meta["guard_min_count"].as_u64().unwrap_or(0);
        if n < gmin {
            return false;
        }
        let w = nfc(&lower(core));
        let k = match lex.forms.get(&f) {
            Some(forms) if !forms.is_empty() => forms.iter().find(|(x, _)| nfc(&lower(x)) == w).map_or(0, |x| x.1),
            _ => {
                if w == f {
                    n
                } else {
                    0
                }
            }
        };
        k >= gmin && (k as f64) / (n as f64) >= guard
    }

    /// Per grapheme of a typed token: the label id of the marks typed (0 = none or not a restore script).
    fn typed_marks(&self, x: &str, script: &str, n: usize) -> Vec<i64> {
        if !self.uses_tm || !restores(script) {
            return vec![0; n];
        }
        let (_, tl) = pairs(x, script);
        if tl.len() != n {
            return vec![0; n];
        }
        tl.iter().map(|l| *self.lab_id.get(l).unwrap_or(&0)).collect()
    }

    /// Per grapheme of a typed token: its word's word-list bucket.
    fn word_lex(&self, x: &str, script: &str, lex: Option<&Lexicon>, n: usize) -> Vec<i64> {
        if !self.uses_lx {
            return vec![0; n];
        }
        let (_, core, _) = split_core(x);
        if core.chars().count() < 2 || !is_alpha(&core.replace(['\'', '’'], "")) {
            return vec![0; n];
        }
        vec![lex_bucket(&fold_word(&core, script), lex); n]
    }

    /// -> tokens, char ids, each token's last-letter position (-1 = no word), typed marks, word-list buckets
    #[allow(clippy::type_complexity)]
    fn encode(&self, text: &str, script: &str, lex: Option<&Lexicon>) -> (Vec<String>, Vec<i64>, Vec<i64>, Vec<i64>, Vec<i64>) {
        let toks: Vec<String> = text.split(' ').map(String::from).collect();
        let mut ids: Vec<i64> = vec![];
        let mut ends = vec![];
        let (mut tm, mut lx): (Vec<i64>, Vec<i64>) = (vec![], vec![]);
        let glen = |s: &str| graphemes(&fold_text(s, script), script).len();
        for (k, x) in toks.iter().enumerate() {
            if k > 0 {
                ids.push(self.cid(" "));
                tm.push(0);
                lx.push(0);
            }
            let fx: Vec<String> = if restores(script) { graphemes(&fold_text(x, script), script) } else { nfc(x).chars().map(|c| c.to_string()).collect() };
            let (a, core, _) = split_core(x);
            let a_len = if a.is_empty() { 0 } else { glen(&a) };
            let core_len = if core.is_empty() { 0 } else { glen(&core) };
            let base = ids.len() as i64;
            ends.push(if !core.is_empty() && !fx.is_empty() { (base + a_len as i64 + core_len as i64 - 1).min(base + fx.len() as i64 - 1) } else { -1 });
            ids.extend(fx.iter().map(|c| self.cid(&nfc(c))));
            tm.extend(self.typed_marks(x, script, fx.len()));
            lx.extend(self.word_lex(x, script, lex, fx.len()));
        }
        (toks, ids, ends, tm, lx)
    }

    /// The word-list gate: not in the list, 4+ characters, and its most frequent neighbour 1 edit away was seen at
    /// least `gate` times. The word head judges words by their letters, so a typo that still looks like a word
    /// ("reprot", "Firday") scores low; where calibrated, such words are still tried.
    fn lex_gated(tf: &str, lex: Option<&Lexicon>, gate: Option<f64>) -> bool {
        let (Some(gate), Some(lex)) = (gate, lex) else { return false };
        if tf.chars().count() < 4 || lex.known(tf) {
            return false;
        }
        let nb = lex.neighbours(tf, Some(1), 1);
        !nb.is_empty() && (*lex.count.get(&nb[0].0).unwrap_or(&0) as f64) >= gate
    }

    fn sigmoid(x: f32) -> f32 {
        1.0 / (1.0 + (-x).exp())
    }

    /// Every space-separated token with true where the model thinks it is wrong.
    pub fn flag(&self, text: &str, label: &str, over: &Over, ignore: &std::collections::HashSet<String>) -> Result<Vec<bool>> {
        let s = self.settings(label, over)?;
        let script = label.split('_').nth(1).unwrap_or("");
        let lex_all = if s.lex_gate.is_some() || self.uses_lx { self.lexicon(label) } else { None };
        let (toks, ids, ends, tm, lx) = self.encode(text, script, lex_all.as_deref());
        if ids.len() > self.length {
            return Ok(vec![false; toks.len()]);
        }
        let (_, det, _) = self.encoder(&ids, label, Some(&tm), Some(&lx))?;
        let lex = if s.lex_gate.is_some() { lex_all } else { None };
        let by_lex = |t: &str| {
            let (_, core, _) = split_core(t);
            core.chars().count() >= 2 && is_alpha(&core) && Self::lex_gated(&fold_word(&core, script), lex.as_deref(), s.lex_gate)
        };
        Ok(ends
            .iter()
            .zip(&toks)
            .map(|(&e, t)| e >= 0 && (Self::sigmoid(det[e as usize]) as f64 >= s.tau || by_lex(t)) && !ignored_tok(t, ignore))
            .collect())
    }

    pub fn fix(&self, text: &str, label: &str, restore: bool, over: &Over) -> Result<String> {
        Ok(self.fix_detail(text, label, restore, over, &Kind::ALL, &Default::default(), None)?.0.join(" "))
    }

    /// The space-separated tokens after fixing, and per token what changed it. `kinds`: the fixes to make;
    /// `ignore`: lowercased NFC words never changed; `active`: per token, false = read as context only.
    pub fn fix_detail(
        &self,
        text: &str,
        label: &str,
        restore: bool,
        over: &Over,
        kinds: &[Kind],
        ignore: &std::collections::HashSet<String>,
        active: Option<&[bool]>,
    ) -> Result<(Vec<String>, Vec<Option<Kind>>)> {
        let s = self.settings(label, over)?;
        let script = label.split('_').nth(1).unwrap_or("");
        let lex = self.lexicon(label);
        let (toks, ids, ends, tm, lx) = self.encode(text, script, lex.as_deref());
        let mut tags: Vec<Option<Kind>> = vec![None; toks.len()];
        let Some(lex) = lex else { return Ok((toks, tags)) };
        if ids.len() > self.length {
            return Ok((toks, tags));
        }
        let skip: Vec<bool> = toks.iter().enumerate().map(|(k, t)| ignored_tok(t, ignore) || active.map_or(false, |a| !a[k])).collect();
        let (_, det, qh) = self.encoder(&ids, label, Some(&tm), Some(&lx))?;
        let mut out_toks = toks.clone();
        let extra = self.meta["guard_extra_margin"].as_f64().unwrap_or(0.0);
        for (k, (tok, &e)) in toks.iter().zip(&ends).enumerate() {
            if e < 0 || skip[k] {
                continue;
            }
            let (a, core, b) = split_core(tok);
            if core.chars().count() < 2 || !is_alpha(&core) {
                continue;
            }
            let tf = fold_word(&core, script);
            let by_lex = (Self::sigmoid(det[e as usize]) as f64) < s.tau;
            if by_lex && !Self::lex_gated(&tf, Some(&lex), s.lex_gate) {
                continue;
            }
            let kind = if lex.known(&tf) { Kind::Context } else { Kind::Spelling };
            if !kinds.contains(&kind) {
                continue;
            }
            let nb = lex.neighbours(&tf, Some(2), self.maxc - 1);
            if nb.is_empty() {
                continue;
            }
            let names: Vec<String> = std::iter::once(tf.clone()).chain(nb.iter().map(|x| x.0.clone())).collect();
            let dists: Vec<usize> = std::iter::once(0).chain(nb.iter().map(|x| x.1)).collect();
            let rows: Vec<Vec<i64>> = names
                .iter()
                .enumerate()
                .map(|(i, w)| {
                    let mut row = vec![0i64; self.clen];
                    if !(i == 0 && !lex.known(w)) {
                        for (j, c) in graphemes(w, script).iter().take(self.clen).enumerate() {
                            row[j] = self.cid(c);
                        }
                    }
                    row
                })
                .collect();
            let cv = self.cand_vecs(&rows)?;
            let q = &qh[e as usize];
            let sc: Vec<f32> = names
                .iter()
                .enumerate()
                .map(|(i, w)| {
                    let dot = q.iter().zip(&cv[i]).map(|(x, y)| (*x as f64) * (*y as f64)).sum::<f64>() as f32;
                    let feat = [dists[i] as f32 / 2.0, (lex.logp(w) / 20.0) as f32, if i == 0 { 1.0 } else { 0.0 }];
                    let f: f32 = feat.iter().zip(&self.fw).map(|(a, b)| a * b).sum();
                    dot + f + self.fb
                })
                .collect();
            let mut j = 0;
            for (i, v) in sc.iter().enumerate() {
                if *v > sc[j] {
                    j = i;
                }
            }
            let need = s.margin * if by_lex { s.lex_margin } else { 1.0 }
                + if self.valid_as_typed(&core, Some(&lex), script, s.guard) { extra } else { 0.0 };
            if j != 0 && ((sc[j] - sc[0]) as f64) >= need {
                out_toks[k] = format!("{a}{}{b}", match_case(&core, &lex.best_form(&names[j])));
                tags[k] = Some(kind);
            }
        }
        let text2 = out_toks.join(" ");
        if !restore || !kinds.contains(&Kind::Accents) || !restores(script) || !self.legal.contains_key(label) {
            return Ok((out_toks, tags));
        }
        let fin: Vec<String> = self.restore(&text2, &out_toks, label, script, &s, &lex, &skip)?.split(' ').map(String::from).collect();
        if fin.len() != out_toks.len() {
            return Ok((out_toks, tags));
        }
        for k in 0..fin.len() {
            if tags[k].is_none() && fin[k] != out_toks[k] {
                tags[k] = Some(Kind::Accents);
            }
        }
        Ok((fin, tags))
    }

    #[allow(clippy::too_many_arguments)]
    fn restore(&self, text2: &str, out_toks: &[String], label: &str, script: &str, s: &Settings, lex: &Lexicon, skip: &[bool]) -> Result<String> {
        let typed = graphemes(text2, script);
        let (mut f, _) = pairs(&fold_text(text2, script), script);
        f.truncate(self.length);
        if f.len() != typed.len() {
            return Ok(text2.to_string());
        }
        let legal = &self.legal[label];
        let cand: Vec<Vec<usize>> = f.iter().map(|c| legal.get(c).cloned().unwrap_or_else(|| vec![0])).collect();
        let ids2: Vec<i64> = f.iter().map(|c| self.cid(c)).collect();
        let mut frozen = vec![false; typed.len()];
        if s.guard.is_some() || skip.iter().any(|x| *x) {   // so do ignored words and words outside the range
            let mut spans = vec![];
            let mut pos = 0usize;
            for (k, tok) in out_toks.iter().enumerate() {
                if k > 0 {
                    pos += 1;
                }
                let n = graphemes(tok, script).len();
                spans.push((pos, pos + n, tok));
                pos += n;
            }
            if pos == typed.len() {
                for (k, (a0, b0, tok)) in spans.into_iter().enumerate() {
                    if skip.get(k).copied().unwrap_or(false) || self.valid_as_typed(&split_core(tok).1, Some(lex), script, s.guard) {
                        frozen[a0..b0].iter_mut().for_each(|x| *x = true);
                    }
                }
            }
        }
        let tm2: Option<Vec<i64>> = if self.uses_tm {
            let (_, tl) = pairs(text2, script);
            if tl.len() == ids2.len() { Some(tl.iter().map(|l| *self.lab_id.get(l).unwrap_or(&0)).collect()) } else { None }
        } else {
            None
        };
        let lx2: Option<Vec<i64>> = if self.uses_lx { Some(self.encode(text2, script, Some(lex)).4) } else { None };
        let (logits, _, _) = self.encoder(&ids2, label, tm2.as_deref(), lx2.as_deref())?;
        let mut out = String::new();
        for (t, (base, g)) in f.iter().zip(&typed).enumerate() {
            let c = &cand[t];
            let g_nfc = nfc(g);
            if c.len() <= 1 || &g_nfc != base || frozen[t] {
                out.push_str(&g_nfc);
                continue;
            }
            let c: Vec<usize> = c.iter().take(self.k).copied().collect();
            let z: Vec<f64> = c.iter().map(|&i| logits[t][i] as f64).collect();
            let mx = z.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
            let e: Vec<f64> = z.iter().map(|v| (v - mx).exp()).collect();
            let sum: f64 = e.iter().sum();
            let mut j = 0;
            for (i, v) in e.iter().enumerate() {
                if *v > e[j] {
                    j = i;
                }
            }
            if e[j] / sum >= s.min_conf {
                out.push_str(&apply(base, &self.labels[c[j]]));
            } else {
                out.push_str(&g_nfc);
            }
        }
        Ok(nfc(&out))
    }
}
