//! Next-word and phrase suggestions (YellowMIST Glide), with each language's calibrated settings.
//!
//! Glide finishes the word being typed (a small beam search over the pieces that spell it), then suggests while its
//! confidence stays above the language's cutoff; when it has nothing confident to say, a word-list bigram fallback
//! may. Settings come from calibration.json in each model folder. Glide 1.1 models (config "runtime": "step") read one
//! token per call and carry their state; Glide 1.0 models read the whole text in one call.

use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader};
use std::sync::{Arc, Mutex};

use flate2::read::GzDecoder;
use ort::session::Session;
use ort::value::Tensor;
use serde_json::Value;
use tokenizers::Tokenizer;

use crate::eager;
use crate::error::{Error, Result};
use crate::hub::{fetch, fetch_json};
use crate::manifest::{pick, ModelRef};
use crate::runtime::{session, Precision};
use crate::tasks::glide_decode::{split_word, Decoder};
use crate::text::{char_len, skip_chars, split_ws, take_chars};

/// What to insert after the cursor ("" = nothing worth showing), where it came from ("glide", "bigram" or ""), and
/// its confidence.
#[derive(Debug, Clone, PartialEq)]
pub struct Suggestion {
    /// what to insert after the cursor; "" = nothing worth showing
    pub text: String,
    /// "glide" (the model), "bigram" (the word-list fallback) or ""
    pub source: String,
    /// the confidence, 0-1; 0.0 when there is no suggestion
    pub score: f64,
}

impl Suggestion {
    fn none() -> Self {
        Suggestion { text: String::new(), source: String::new(), score: 0.0 }
    }
}

/// Options for [`suggest_with`]. Unset fields keep the language's calibrated settings; explicit settings win over
/// `eagerness`.
#[derive(Debug, Clone, Default)]
pub struct SuggestOptions {
    /// `Fp32` runs the fp32 file; otherwise the int8 file.
    pub precision: Precision,
    /// A region code (e.g. "WA") to use instead of the language's default (see `prefer`).
    pub region: Option<String>,
    /// Your own model for this call: a Hub repo id or a local folder.
    pub model: Option<String>,
    /// Hub revision of `model`; default "main".
    pub revision: Option<String>,
    /// One knob, 0-1: 0.5 = calibrated, higher = more suggestions, lower = fewer.
    pub eagerness: Option<f64>,
    /// Glide's confidence cutoff, 0-1.
    pub cutoff: Option<f64>,
    /// The word-list fallback's cutoff; `Some(None)` turns the fallback off.
    pub bigram_cutoff: Option<Option<f64>>,
    /// Shortest suggestion worth showing, in characters.
    pub min_chars: Option<usize>,
    /// `Some(false)`: only the model's own suggestions, never the word-list bigram fallback (default on).
    pub fallback: Option<bool>,
}

/// Glide 1.1 step model: one token per call, the state kept per token prefix (see the Python package's glide_steps).
/// The typed text's own state is kept apart, so the search's many short-lived prefixes never push it out.
struct Steps {
    names: Vec<String>,
    start: Vec<(Vec<i64>, Vec<f32>)>,
    cache: HashMap<Vec<u32>, (Arc<Vec<(Vec<i64>, Vec<f32>)>>, Vec<f32>, u64)>,
    ctx: HashMap<Vec<u32>, (Arc<Vec<(Vec<i64>, Vec<f32>)>>, Vec<f32>, u64)>,
    clock: u64,
    keep: usize,
    keep_context: usize,
}

impl Steps {
    fn new(cfg: &Value) -> Result<Steps> {
        let si = cfg["state_inputs"].as_array().ok_or_else(|| Error::YellowMist("config.json has no state_inputs".into()))?;
        let mut names = vec![];
        let mut start = vec![];
        for s in si {
            names.push(s["name"].as_str().unwrap_or("").to_string());
            let shape: Vec<i64> = s["shape"].as_array().map(|a| a.iter().map(|x| x.as_i64().unwrap_or(0)).collect()).unwrap_or_default();
            let n: i64 = shape.iter().product();
            start.push((shape, vec![0f32; n.max(0) as usize]));
        }
        Ok(Steps { names, start, cache: HashMap::new(), ctx: HashMap::new(), clock: 0, keep: 128, keep_context: 4 })
    }

    fn evict(map: &mut HashMap<Vec<u32>, (Arc<Vec<(Vec<i64>, Vec<f32>)>>, Vec<f32>, u64)>, keep: usize) {
        while map.len() > keep {
            let oldest = map.iter().min_by_key(|(_, v)| v.2).map(|(k, _)| k.clone()).unwrap();
            map.remove(&oldest);
        }
    }

    fn logits(&mut self, sess: &mut Session, ids: &[u32]) -> Result<Vec<f32>> {
        self.clock += 1;
        let now = self.clock;
        if let Some(v) = self.cache.get_mut(ids) {
            v.2 = now;
            return Ok(v.1.clone());
        }
        if let Some(v) = self.ctx.get(ids) {
            return Ok(v.1.clone());
        }
        // the longest known prefix: the typed text (a few entries), then the search's prefixes beyond it
        let mut n = 0usize;
        let mut state: Arc<Vec<(Vec<i64>, Vec<f32>)>> = Arc::new(self.start.clone());
        for (k, v) in &self.ctx {
            if k.len() > n && k.len() <= ids.len() && ids[..k.len()] == k[..] {
                n = k.len();
                state = v.0.clone();
            }
        }
        for m in (n + 1..ids.len()).rev() {
            if let Some(v) = self.cache.get(&ids[..m]) {
                n = m;
                state = v.0.clone();
                break;
            }
        }
        let mut lg = vec![];
        for t in n..ids.len() {
            let mut inputs: Vec<(String, ort::value::DynValue)> = vec![
                ("input_ids".into(), Tensor::from_array(([1usize], vec![ids[t] as i64]))?.into_dyn()),
                ("position".into(), Tensor::from_array(([1usize], vec![t as i64]))?.into_dyn()),
            ];
            for (name, (shape, data)) in self.names.iter().zip(state.iter()) {
                let shape: Vec<usize> = shape.iter().map(|d| *d as usize).collect();
                // the attention memory starts empty: ort builds zero-length tensors only by allocating them
                let v = if shape.contains(&0) {
                    Tensor::<f32>::new(&ort::memory::Allocator::default(), shape)?.into_dyn()
                } else {
                    Tensor::from_array((shape, data.clone()))?.into_dyn()
                };
                inputs.push((name.clone(), v));
            }
            let out = sess.run(inputs)?;
            let (_, l) = out[0].try_extract_tensor::<f32>()?;
            lg = l.to_vec();
            let mut next = vec![];
            for k in 1..out.len() {
                let (shape, d) = out[k].try_extract_tensor::<f32>()?;
                next.push((shape.iter().copied().collect::<Vec<i64>>(), d.to_vec()));
            }
            state = Arc::new(next);
            self.cache.insert(ids[..t + 1].to_vec(), (state.clone(), lg.clone(), now));
        }
        Self::evict(&mut self.cache, self.keep);
        Ok(lg)
    }

    /// Read the typed text (language tag + text before the word being finished) and keep its state.
    fn context(&mut self, sess: &mut Session, ids: &[u32]) -> Result<()> {
        self.clock += 1;
        let now = self.clock;
        if let Some(v) = self.ctx.get_mut(ids) {
            v.2 = now;
            return Ok(());
        }
        self.logits(sess, ids)?;
        if let Some((s, l, _)) = self.cache.get(ids).cloned() {
            self.ctx.insert(ids.to_vec(), (s, l, now));
            Self::evict(&mut self.ctx, self.keep_context);
        }
        Ok(())
    }
}

type Bigrams = Option<(HashMap<String, Vec<(String, u64)>>, HashMap<String, Vec<(String, u64)>>)>;

struct Glide {
    reference: ModelRef,
    cfg: Value,
    cal: Value,
    tok: Tokenizer,
    sess: Session,
    step: Option<Steps>,
    ctx: usize,
    decoder: Decoder,
    bigrams: HashMap<String, Arc<Bigrams>>,
}

impl Glide {
    fn load(r: &ModelRef, precision: Precision) -> Result<Glide> {
        let cfg = fetch_json(r, "config.json")?;
        let cal = fetch_json(r, "calibration.json")?;
        let tok = Tokenizer::from_file(fetch(r, "tokenizer.json")?).map_err(|e| Error::Tokenizer(e.to_string()))?;
        let file = if precision == Precision::Fp32 { "model.onnx" } else { "model.int8.onnx" };
        let sess = session(&fetch(r, file)?)?;
        let step = if cfg["runtime"].as_str() == Some("step") { Some(Steps::new(&cfg)?) } else { None };
        let v = tok.get_vocab_size(true);
        let mut texts = vec![];
        for i in 0..v {
            texts.push(tok.decode(&[i as u32], true).map_err(|e| Error::Tokenizer(e.to_string()))?);
        }
        let eot = tok.token_to_id(cfg["eot_token"].as_str().unwrap_or("<|endoftext|>"));
        let mut special: HashSet<usize> = texts.iter().enumerate().filter(|(_, t)| t.is_empty()).map(|(i, _)| i).collect();
        if let Some(e) = eot {
            special.insert(e as usize);
        }
        let texts: Vec<String> = texts.into_iter().enumerate().map(|(i, t)| if special.contains(&i) { String::new() } else { t }).collect();
        let ctx = cfg["ctx"].as_u64().unwrap_or(512) as usize;
        Ok(Glide { reference: r.clone(), cfg, cal, tok, sess, step, ctx, decoder: Decoder::new(texts, special), bigrams: HashMap::new() })
    }

    fn settings(&self, lang: &str) -> serde_json::Map<String, Value> {
        let mut s = self.cal["default"].as_object().cloned().unwrap_or_default();
        if let Some(p) = self.cal["per_lang"][lang].as_object() {
            for (k, v) in p {
                s.insert(k.clone(), v.clone());
            }
        }
        s
    }

    fn glide(&mut self, context: &str, lang: &str, th: f64, min_chars: usize) -> Result<(String, f64)> {
        let (stem, need) = split_word(context);
        let tag = self.cfg["language_token"].as_str().unwrap_or("<|lang:{label}|>").replace("{label}", lang);
        let lt = self.tok.token_to_id(&tag).ok_or_else(|| Error::YellowMist(format!("{lang} is not in this Glide model")))?;
        let enc = self.tok.encode(stem.as_str(), true).map_err(|e| Error::Tokenizer(e.to_string()))?;
        let mut prompt = vec![lt];
        prompt.extend_from_slice(enc.get_ids());
        let ctx = self.ctx;
        let (sess, step, decoder) = (&mut self.sess, &mut self.step, &mut self.decoder);
        if let Some(s) = step.as_mut() {
            let p = &prompt[prompt.len().saturating_sub(ctx)..];
            s.context(sess, p)?;
        }
        let mut logits = |ids: &[u32]| -> Result<Vec<f32>> {
            let ids = &ids[ids.len().saturating_sub(ctx)..];
            match step.as_mut() {
                Some(s) => s.logits(sess, ids),
                None => {
                    let x: Vec<i64> = ids.iter().map(|&i| i as i64).collect();
                    let n = x.len();
                    let out = sess.run(ort::inputs! {"ids" => Tensor::from_array(([1usize, n], x))?})?;
                    let (shape, d) = out[0].try_extract_tensor::<f32>()?;
                    let v = shape[2] as usize;
                    Ok(d[(n - 1) * v..n * v].to_vec())
                }
            }
        };
        let cands = decoder.candidates(&mut logits, &prompt, &need, th)?;
        let mut best = (String::new(), 0.0);
        for (text, c) in cands {
            if c >= th {
                best = (text.trim_end().to_string(), c);
            }
        }
        Ok(if char_len(&best.0) >= min_chars { best } else { (String::new(), 0.0) })
    }

    fn bigram_table(&mut self, lang: &str) -> Arc<Bigrams> {
        if let Some(t) = self.bigrams.get(lang) {
            return t.clone();
        }
        let t = Arc::new(self.read_bigrams(lang).ok().flatten());
        self.bigrams.insert(lang.to_string(), t.clone());
        t
    }

    fn read_bigrams(&self, lang: &str) -> Result<Bigrams> {
        let f = fetch(&self.reference, &format!("bigram/{lang}.tsv.gz"))?;
        let mut uni: Vec<(String, u64)> = vec![];
        let mut bi: HashMap<String, Vec<(String, u64)>> = HashMap::new();
        for line in BufReader::new(GzDecoder::new(std::fs::File::open(f)?)).lines() {
            let line = line?;
            let p: Vec<&str> = line.split('\t').collect();
            if p[0] == "U" && p.len() == 3 {
                uni.push((p[1].to_string(), p[2].parse().unwrap_or(0)));
            } else if p[0] == "B" && p.len() == 4 {
                let e = bi.entry(p[1].to_string()).or_default();
                let n = p[3].parse().unwrap_or(0);
                match e.iter_mut().find(|(w, _)| w == p[2]) {
                    Some(x) => x.1 = n,
                    None => e.push((p[2].to_string(), n)),
                }
            }
        }
        uni.sort_by(|a, b| b.1.cmp(&a.1)); // most_common: stable for ties
        let mut by_prefix: HashMap<String, Vec<(String, u64)>> = HashMap::new();
        for (w, n) in uni.into_iter().take(200_000) {
            for k in 1..=char_len(&w).min(6) {
                let e = by_prefix.entry(take_chars(&w, k)).or_default();
                if e.len() < 50 {
                    e.push((w.clone(), n));
                }
            }
        }
        Ok(Some((bi, by_prefix)))
    }

    fn bigram(&mut self, context: &str, lang: &str, th: f64, min_chars: usize) -> (String, f64) {
        let t = self.bigram_table(lang);
        let Some((bi, by_prefix)) = t.as_ref() else { return (String::new(), 0.0) };
        let (head, partial) = match context.rfind(' ') {
            Some(i) => (&context[..i], &context[i + 1..]),
            None => ("", context),
        };
        let words = split_ws(head);
        let prev = words.last();
        let most = |c: &[(String, u64)]| -> Option<(String, u64, u64)> {
            let total: u64 = c.iter().map(|x| x.1).sum();
            let mut best: Option<&(String, u64)> = None;
            for x in c {
                if best.map_or(true, |b| x.1 > b.1) {
                    best = Some(x);
                }
            }
            best.map(|b| (b.0.clone(), b.1, total))
        };
        let (s, n, total) = if !partial.is_empty() {
            let mut cands: Vec<(String, u64)> = prev
                .and_then(|p| bi.get(p))
                .map(|v| v.iter().filter(|(w, _)| w.starts_with(partial)).cloned().collect())
                .unwrap_or_default();
            if cands.is_empty() {
                cands = by_prefix
                    .get(&take_chars(partial, 6))
                    .map(|v| v.iter().filter(|(w, _)| w.starts_with(partial)).cloned().collect())
                    .unwrap_or_default();
            }
            let Some((w, n, total)) = most(&cands) else { return (String::new(), 0.0) };
            (skip_chars(&w, char_len(partial)), n, total)
        } else {
            let Some(c) = prev.and_then(|p| bi.get(p)).filter(|c| !c.is_empty()) else { return (String::new(), 0.0) };
            let (w, n, total) = most(c).unwrap();
            (w, n, total)
        };
        let conf = n as f64 / total.max(1) as f64;
        if conf >= th && char_len(&s) >= min_chars {
            (s, conf)
        } else {
            (String::new(), 0.0)
        }
    }
}

fn get(r: &ModelRef, precision: Precision) -> Result<Arc<Mutex<Glide>>> {
    crate::pool::get("glide", r, precision, &[], || Glide::load(r, precision).map(Mutex::new))
}

fn num(s: &serde_json::Map<String, Value>, k: &str) -> Option<f64> {
    s.get(k).and_then(|v| v.as_f64())
}

/// What to suggest after `text` (the text typed so far, cursor at the end), in language `lang`. Returns a
/// [`Suggestion`] with empty `text` when nothing is confident enough to show.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `lang` is not supported or the `region` model does not cover it;
/// [`crate::Error::Download`], [`crate::Error::Onnx`] or [`crate::Error::Io`] when the model cannot be fetched or run.
/// [`crate::Error::Tokenizer`] when the tokenizer fails.
pub fn suggest(text: &str, lang: &str) -> Result<Suggestion> {
    suggest_with(text, lang, &SuggestOptions::default())
}

/// [`suggest`] with options: `eagerness`, `cutoff`, `bigram_cutoff`, `min_chars`, `fallback`, `precision`,
/// `region`, your own `model` and its `revision`.
///
/// # Errors
///
/// As [`suggest`], and [`crate::Error::YellowMist`] when `eagerness` is outside 0-1.
pub fn suggest_with(text: &str, lang: &str, o: &SuggestOptions) -> Result<Suggestion> {
    let rev = o.revision.clone().unwrap_or_else(|| "main".into());
    let g = get(&pick("glide", lang, o.model.as_deref(), &rev, o.region.as_deref())?, o.precision)?;
    let mut g = g.lock().unwrap();
    let mut s = g.settings(lang);
    if let Some(e) = o.eagerness {
        s = eager::glide_settings(&s, e)?;
    }
    if let Some(c) = o.cutoff {
        s.insert("glide_cutoff".into(), c.into());
    }
    if let Some(b) = o.bigram_cutoff {
        s.insert("bigram_cutoff".into(), b.map_or(Value::Null, Value::from));
    }
    if let Some(m) = o.min_chars {
        s.insert("min_chars".into(), m.into());
    }
    let mc = s.get("min_chars").and_then(|v| v.as_u64()).unwrap_or(4) as usize;
    if let Some(c) = num(&s, "glide_cutoff") {
        let (t, p) = g.glide(text, lang, c, mc)?;
        if !t.is_empty() {
            return Ok(Suggestion { text: t, source: "glide".into(), score: p });
        }
    }
    if let Some(c) = num(&s, "bigram_cutoff").filter(|_| o.fallback != Some(false)) {
        let (t, p) = g.bigram(text, lang, c, mc);
        if !t.is_empty() {
            return Ok(Suggestion { text: t, source: "bigram".into(), score: p });
        }
    }
    Ok(Suggestion::none())
}

/// The calibrated settings [`suggest`] uses for `lang` (glide_cutoff, bigram_cutoff, min_chars, ...): the model's
/// defaults with the language's own values on top. `o`'s `model`, `revision`, `region` and `precision` choose the
/// model; the other fields are not used. Loads the model if needed.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `lang` is not supported or the `region` model does not cover it;
/// [`crate::Error::Download`], [`crate::Error::Onnx`] or [`crate::Error::Io`] when the model cannot be fetched or run.
pub fn suggest_settings(lang: &str, o: &SuggestOptions) -> Result<serde_json::Map<String, Value>> {
    let rev = o.revision.clone().unwrap_or_else(|| "main".into());
    let g = get(&pick("glide", lang, o.model.as_deref(), &rev, o.region.as_deref())?, o.precision)?;
    let s = g.lock().unwrap().settings(lang);
    Ok(s)
}
