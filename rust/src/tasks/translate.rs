//! Translation with small third-party models (proof of concept): Helsinki-NLP OPUS-MT tiny (Marian) exported to ONNX.
//! Same steps as the Python and JavaScript packages: NFKC + whitespace, punctuation first when the text has none,
//! split into sentences, SentencePiece unigram encoding, greedy decoding.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use std::borrow::Cow;

use ort::session::{Session, SessionInputValue};
use ort::value::Tensor;
use unicode_normalization::UnicodeNormalization;

use crate::error::{err, Error, Result};
use crate::hub::{fetch, fetch_json};
use crate::manifest::{custom_ref, translate_entry, translate_ref, translate_sizes, ModelRef};
use crate::runtime::{session_with, Precision};

const ENDS: [char; 7] = ['.', '!', '?', '…', '。', '؟', '।'];
const CHUNK: usize = 100;
const PIVOT: &str = "eng_Latn";

/// Which built-in model to use when a pair has more than one size.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Size {
    /// The standard model, or mini when that is the only one.
    #[default]
    Auto,
    /// The standard model.
    Standard,
    /// Smaller and faster.
    Mini,
}

impl Size {
    fn name(self) -> &'static str {
        match self {
            Size::Auto => "auto",
            Size::Standard => "standard",
            Size::Mini => "mini",
        }
    }
}

/// Options for [`translate_with`]. The default reads `YELLOWMIST_ALLOW_OPT_IN` for `allow_opt_in`.
#[derive(Debug, Clone)]
pub struct TranslateOptions {
    /// `Some(true)` always restores punctuation first, `Some(false)` never, `None` ("auto") only when the text has
    /// no sentence marks.
    pub punct: Option<bool>,
    /// Which ONNX files to run (default: the model's recommended ones).
    pub precision: Precision,
    /// Which built-in model size to use. Through English, a leg without that size uses `Size::Auto`.
    pub size: Size,
    /// Your own model: a Hub repo id or a local folder with a translate.json (e.g. from `yellowmist export-translate`).
    pub model: Option<String>,
    /// Hub revision of `model`; default "main".
    pub revision: Option<String>,
    /// With no model for the pair, translate through English (default true).
    pub pivot: bool,
    /// Also use opt-in models: low quality (FLORES chrF below 35) or trained partly on data whose licence is unclear.
    /// Default: false, or true when the environment has YELLOWMIST_ALLOW_OPT_IN=1.
    pub allow_opt_in: bool,
}

impl Default for TranslateOptions {
    fn default() -> Self {
        TranslateOptions {
            punct: None,
            precision: Precision::Auto,
            size: Size::Auto,
            model: None,
            revision: None,
            pivot: true,
            allow_opt_in: crate::manifest::opt_in_default(),
        }
    }
}

pub fn normalize(s: &str) -> String {
    let t: String = s.nfkc().collect();
    t.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn sentences(text: &str) -> Vec<String> {
    let cs: Vec<char> = text.chars().collect();
    let mut out = vec![];
    let mut cur = String::new();
    for (i, &c) in cs.iter().enumerate() {
        cur.push(c);
        if ENDS.contains(&c) && i + 1 < cs.len() && cs[i + 1] == ' ' {
            out.push(cur.trim().to_string());
            cur.clear();
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    // no marks for a long stretch: 100-word pieces (the model's window)
    let mut res = vec![];
    for s in out {
        let w: Vec<&str> = s.split(' ').collect();
        for c in w.chunks(CHUNK) {
            res.push(c.join(" "));
        }
    }
    res.into_iter().filter(|s| !s.is_empty()).collect()
}

/// A SentencePiece piece the vocabulary lacks (Marian turns it into <unk>).
const OOV: i64 = -2;

/// SentencePiece unigram encoding (Viterbi over the pieces' scores) with the model's own vocabulary ids.
pub struct Spm {
    pieces: Vec<String>,
    /// A separate target vocabulary, if the model has one (else the same as `pieces`).
    target: Vec<String>,
    score: HashMap<String, (i64, f64)>,
    /// An unknown span is looked up as text in the vocabulary (as Marian's tokenizer does).
    ids: HashMap<String, i64>,
    pub unk: i64,
    unk_score: f64,
    maxlen: usize,
}

impl Spm {
    pub fn new(meta: &serde_json::Value) -> Result<Spm> {
        let arr = meta["pieces"].as_array().ok_or_else(|| Error::YellowMist("spm.json has no pieces".into()))?;
        let mut pieces = vec![];
        let mut score = HashMap::new();
        let (mut min, mut maxlen) = (f64::INFINITY, 0usize);
        for (i, p) in arr.iter().enumerate() {
            let piece = p[0].as_str().unwrap_or("").to_string();
            if let Some(s) = p[1].as_f64() {
                min = min.min(s);
                maxlen = maxlen.max(piece.chars().count());
                score.insert(piece.clone(), (i as i64, s));
            }
            pieces.push(piece);
        }
        let target = match meta["target_pieces"].as_array() {
            Some(t) => t.iter().map(|p| p.as_str().unwrap_or("").to_string()).collect(),
            None => pieces.clone(),
        };
        if let Some(oov) = meta["oov"].as_object() {
            // pieces the vocabulary lacks: <unk>, one each
            for (p, sc) in oov {
                if let Some(s) = sc.as_f64() {
                    if !score.contains_key(p) {
                        min = min.min(s);
                        maxlen = maxlen.max(p.chars().count());
                        score.insert(p.clone(), (OOV, s));
                    }
                }
            }
        }
        let mut ids = HashMap::new();
        for (i, p) in pieces.iter().enumerate() {
            if !p.is_empty() {
                ids.entry(p.clone()).or_insert(i as i64);
            }
        }
        Ok(Spm { pieces, target, score, ids, unk: meta["unk"].as_i64().unwrap_or(1), unk_score: min - 10.0, maxlen })
    }

    pub fn encode(&self, s: &str) -> Vec<i64> {
        if s.is_empty() {
            return vec![];
        }
        let x: Vec<char> = format!("\u{2581}{}", s.replace(' ', "\u{2581}")).chars().collect();
        let n = x.len();
        let mut best = vec![f64::NEG_INFINITY; n + 1];
        let mut back = vec![(0usize, 0i64); n + 1];
        best[0] = 0.0;
        for i in 0..n {
            if best[i] == f64::NEG_INFINITY {
                continue;
            }
            let mut piece = String::new();
            for ln in 1..=self.maxlen.min(n - i) {
                piece.push(x[i + ln - 1]);
                let hit = match self.score.get(&piece) {
                    Some(h) => *h,
                    None if ln == 1 => (self.unk, self.unk_score),
                    None => continue,
                };
                let v = best[i] + hit.1;
                if v > best[i + ln] {
                    best[i + ln] = v;
                    back[i + ln] = (i, hit.0);
                }
            }
        }
        let mut segs: Vec<(usize, usize, i64)> = vec![];
        let mut j = n;
        while j > 0 {
            let (i, t) = back[j];
            match segs.last_mut() {
                // consecutive unknown characters: one span
                Some(last) if t == self.unk && last.2 == self.unk => last.0 = i,
                _ => segs.push((i, j, t)),
            }
            j = i;
        }
        segs.iter()
            .rev()
            .map(|&(i, k, t)| {
                if t == self.unk {
                    let span: String = x[i..k].iter().collect();
                    *self.ids.get(&span).unwrap_or(&self.unk)
                } else if t == OOV {
                    self.unk
                } else {
                    t
                }
            })
            .collect()
    }

    pub fn decode(&self, ids: &[i64], skip: &HashSet<i64>) -> String {
        let s: String = ids
            .iter()
            .filter(|i| !skip.contains(i) && (**i as usize) < self.target.len())
            .map(|&i| self.target[i as usize].as_str())
            .collect();
        s.replace('\u{2581}', " ").split_whitespace().collect::<Vec<_>>().join(" ")
    }
}

struct Translator {
    spm: Spm,
    /// target label -> the tag token a model with several target languages expects first (e.g. ">>fra<<")
    tags: HashMap<String, i64>,
    eos: i64,
    pad: i64,
    start: i64,
    max_input: usize,
    max_output: usize,
    layers: usize,
    heads: usize,
    head_dim: usize,
    sessions: Mutex<(Session, Session)>,
}

impl Translator {
    fn load(r: &ModelRef, precision: Precision) -> Result<Translator> {
        let meta = fetch_json(r, "translate.json")?;
        let spm = Spm::new(&fetch_json(r, "spm.json")?)?;
        let name = match precision {
            Precision::Auto => meta["recommended"].as_str().unwrap_or("int8").to_string(),
            Precision::Int8 => "int8".into(),
            Precision::Fp32 => "fp32".into(),
        };
        let files = &meta["files"][&name];
        let (Some(e), Some(d)) = (files["encoder"].as_str(), files["decoder"].as_str()) else {
            return err("translate.json names no files for this precision");
        };
        let qdq = [("session.disable_quant_qdq", "1")];     // int8 weights expanded once, at load
        let (es, ds) = (session_with(&fetch(r, e)?, &qdq)?, session_with(&fetch(r, d)?, &qdq)?);
        let sessions = Mutex::new((es, ds));
        let mut tags = HashMap::new();
        if let Some(t) = meta["targets"].as_object() {
            for (k, v) in t {
                let tag = v.as_str().unwrap_or("");
                let id = spm.pieces.iter().position(|p| p == tag).ok_or_else(|| {
                    Error::YellowMist(format!("target tag {tag} is not in the model's vocabulary"))
                })?;
                tags.insert(k.clone(), id as i64);
            }
        }
        Ok(Translator {
            tags,
            spm,
            eos: meta["eos"].as_i64().unwrap_or(0),
            pad: meta["pad"].as_i64().unwrap_or(0),
            start: meta["start"].as_i64().unwrap_or(0),
            max_input: meta["max_input"].as_u64().unwrap_or(256) as usize,
            max_output: meta["max_output"].as_u64().unwrap_or(256) as usize,
            layers: meta["layers"].as_u64().unwrap_or(0) as usize,
            heads: meta["heads"].as_u64().unwrap_or(0) as usize,
            head_dim: meta["head_dim"].as_u64().unwrap_or(0) as usize,
            sessions,
        })
    }

    fn ids(&self, s: &str, to: &str) -> Result<Vec<i64>> {
        let mut v = self.spm.encode(s);
        if self.tags.is_empty() {
            v.truncate(self.max_input - 1);
        } else {
            let Some(&tag) = self.tags.get(to) else {
                let mut all: Vec<&String> = self.tags.keys().collect();
                all.sort();
                return err(&format!("this model translates into {}, not {to}",
                                    all.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
            };
            v.truncate(self.max_input - 2);
            v.insert(0, tag);
        }
        v.push(self.eos);
        Ok(v)
    }

    /// Greedy decoding with a cache: the encoder gives each decoder layer's cross-attention keys/values once; every
    /// step feeds one token and the self-attention keys/values so far (empty at the start), and scores the whole
    /// vocabulary. Encoder outputs are passed by reference. The padding token is never chosen; the first (lowest id)
    /// wins a tie, as in Python and JS.
    fn generate(&self, src: &[i64]) -> Result<Vec<i64>> {
        type Kv = (Vec<usize>, Vec<f32>);
        let n = src.len();
        let mut g = self.sessions.lock().unwrap();
        let (enc, dec) = &mut *g;
        let feed: Vec<(Cow<str>, SessionInputValue)> = vec![
            ("input_ids".into(), Tensor::from_array(([1usize, n], src.to_vec()))?.into_dyn().into()),
            ("attention_mask".into(), Tensor::from_array(([1usize, n], vec![1i64; n]))?.into_dyn().into()),
        ];
        let eo = enc.run(feed)?;
        let take = |v: &ort::value::DynValue| -> Result<Kv> {
            let (s, d) = v.try_extract_tensor::<f32>()?;
            Ok((s.iter().map(|x| *x as usize).collect(), d.to_vec()))
        };
        let mut fixed: Vec<String> = vec![];
        let mut past: Vec<(String, Kv)> = vec![];
        for i in 0..self.layers {
            for t in ["k", "v"] {
                fixed.push(format!("cross_{t}{i}"));
                past.push((format!("past_{t}{i}"), (vec![1, self.heads, 0, self.head_dim], vec![])));
            }
        }
        let tensor = |(shape, data): &Kv| -> Result<ort::value::DynValue> {
            // ort builds zero-length tensors only by allocating them (the empty cache at the first step)
            Ok(if shape.contains(&0) {
                Tensor::<f32>::new(&ort::memory::Allocator::default(), shape.clone())?.into_dyn()
            } else {
                Tensor::from_array((shape.clone(), data.clone()))?.into_dyn()
            })
        };
        let mask = Tensor::from_array(([1usize, n], vec![1i64; n]))?.into_dyn();
        let (mut tok, mut out) = (self.start, vec![]);
        for step in 0..(self.max_output - 1).min(3 * n + 10) {
            let mut inputs: Vec<(Cow<str>, SessionInputValue)> = vec![
                ("input_ids".into(), Tensor::from_array(([1usize, 1], vec![tok]))?.into_dyn().into()),
                ("position".into(), Tensor::from_array(([1usize], vec![step as i64]))?.into_dyn().into()),
                ("encoder_attention_mask".into(), (&mask).into()),
            ];
            for (name, kv) in past.iter() {
                inputs.push((name.clone().into(), tensor(kv)?.into()));
            }
            for name in fixed.iter() {
                inputs.push((name.as_str().into(), (&eo[name.as_str()]).into()));
            }
            let res = dec.run(inputs)?;
            let mut next = vec![];
            for i in 0..self.layers {
                for t in ["k", "v"] {
                    next.push((format!("past_{t}{i}"), take(&res[format!("present_{t}{i}").as_str()])?));
                }
            }
            past = next;
            let (_, row) = res["logits"].try_extract_tensor::<f32>()?;
            let (mut best, mut bv) = (0i64, f32::NEG_INFINITY);
            for (j, &v) in row.iter().enumerate() {
                if j as i64 != self.pad && v > bv {
                    bv = v;
                    best = j as i64;
                }
            }
            if best == self.eos {
                break;
            }
            tok = best;
            out.push(best);
        }
        Ok(out)
    }

    fn sentence(&self, s: &str, to: &str) -> Result<String> {
        let skip: HashSet<i64> = [self.eos, self.pad, self.spm.unk].into_iter().collect();
        Ok(self.spm.decode(&self.generate(&self.ids(s, to)?)?, &skip))
    }
}

fn load(r: &ModelRef, p: Precision) -> Result<Arc<Translator>> {
    // the languages a translation folder serves, from its name (eng_Latn-fra_Latn/...), for unload by language
    let head = r.subfolder.split('/').next().unwrap_or("");
    let langs: Vec<String> =
        if head.contains('-') && head.contains('_') { head.split('-').map(String::from).collect() } else { vec![] };
    crate::pool::get("translate", r, p, &langs, || Translator::load(r, p))
}

pub fn needs_punct(s: &str) -> bool {
    !s.chars().any(|c| ENDS.contains(&c)) && s.split(' ').count() >= 3
}

/// Translate `text` from `from` to `to` (FLORES-style labels, e.g. "eng_Latn" -> "fra_Latn"). With no model for
/// the pair it goes through English. Text with no sentence marks gets its punctuation back first. Returns "" for
/// blank text.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when there is no model for the pair (and no route through English), or the model or a leg
/// through English is opt-in and `allow_opt_in` is off; download or ONNX Runtime errors.
pub fn translate(text: &str, from: &str, to: &str) -> Result<String> {
    translate_with(text, from, to, &TranslateOptions::default())
}

fn why_of(e: &crate::manifest::TranslateEntry) -> String {
    e.opt_in_reason.clone().unwrap_or_else(|| "its training-data licence is unclear".into())
}

fn why(key: &str) -> String {
    translate_entry(key).map(|e| why_of(&e)).unwrap_or_default()
}

fn usable(key: &str, allow_opt_in: bool) -> bool {
    translate_entry(key).map(|e| allow_opt_in || !e.opt_in).unwrap_or(false)
}

/// The model(s) to run: the pair's own model, or from -> English -> to when there is none.
fn route(from: &str, to: &str, o: &TranslateOptions) -> Result<Vec<ModelRef>> {
    let key = format!("{from}>{to}");
    if usable(&key, o.allow_opt_in) {
        return Ok(vec![translate_ref(&key, o.size.name())?]);
    }
    let (a, b) = (format!("{from}>{PIVOT}"), format!("{PIVOT}>{to}"));
    if o.pivot && from != PIVOT && to != PIVOT && usable(&a, o.allow_opt_in) && usable(&b, o.allow_opt_in) {
        let pick = |f: &str, t: &str| if translate_sizes(f, t).iter().any(|z| z == o.size.name()) { o.size.name() } else { "auto" };
        return Ok(vec![translate_ref(&a, pick(from, PIVOT))?, translate_ref(&b, pick(PIVOT, to))?]);
    }
    if o.pivot && from != PIVOT && to != PIVOT && usable(&a, true) && usable(&b, true) {
        let hop = if usable(&a, false) { &b } else { &a };
        return err(format!("{key} goes through English, and {hop} is opt-in ({}). Set allow_opt_in to use it anyway.",
                           why(hop)));
    }
    if let Some(e) = translate_entry(&key).filter(|e| e.opt_in) {
        return err(&format!("the {key} model is opt-in: {}. Set allow_opt_in to use it anyway.", why_of(&e)));
    }
    err(&format!("no translation model for {key}{}; see translate_pairs()",
                 if o.pivot { "" } else { " (pivot through English is off)" }))
}

/// Translate with options: size, your own model, pivot through English, opt-in models, punctuation first (see
/// [`TranslateOptions`]). With `model` set, `size`, `pivot` and `allow_opt_in` do not apply.
///
/// # Errors
///
/// As [`translate`], and [`crate::Error::YellowMist`] when the pair has no model of the `size` asked for, the precision's
/// files are missing, or a model with several targets does not translate into `to`.
pub fn translate_with(text: &str, from: &str, to: &str, o: &TranslateOptions) -> Result<String> {
    let refs = match &o.model {
        Some(m) => vec![custom_ref("translate", m, o.revision.as_deref().unwrap_or("main"))],
        None => route(from, to, o)?,
    };
    let mut s = normalize(text);
    if s.is_empty() {
        return Ok(String::new());
    }
    if o.punct.unwrap_or_else(|| needs_punct(&s)) {
        match crate::tasks::punct::punct(&s, from) {
            Ok(p) => s = normalize(&p),
            Err(Error::YellowMist(_)) => {}
            Err(e) => return Err(e),
        }
    }
    for (i, r) in refs.iter().enumerate() {
        let tr = load(r, o.precision)?;
        let target = if i + 1 == refs.len() { to } else { PIVOT };
        let mut parts = vec![];
        for p in sentences(&s) {
            parts.push(tr.sentence(&p, target)?);
        }
        s = parts.join(" ");
    }
    Ok(s)
}
