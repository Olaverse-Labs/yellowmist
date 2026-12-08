//! Load and run one exported task model (Switch, Punct, Segment): fixed-length ONNX with a padding mask, described by
//! onnx.json in each model folder.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use ort::session::builder::GraphOptimizationLevel;
use ort::session::Session;
use ort::value::Tensor;

use crate::error::{err, Result};
use crate::hub::{fetch, fetch_json};
use crate::manifest::ModelRef;

/// Which ONNX file to run: the folder's recommended one, int8 (smaller) or fp32.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Precision {
    #[default]
    Auto,
    Int8,
    Fp32,
}

/// A session with the settings the yellowmist packages use everywhere: basic graph optimisations only (no kernel
/// fusions), so every ONNX Runtime build computes the same numbers.
pub(crate) fn session(path: &std::path::Path) -> Result<Session> {
    let mut b = Session::builder()?.with_optimization_level(GraphOptimizationLevel::Level1)?;
    if let Some(n) = std::env::var("YELLOWMIST_THREADS").ok().and_then(|v| v.parse::<usize>().ok()) {
        b = b.with_intra_threads(n)?;
    }
    Ok(b.commit_from_file(path)?)
}

/// One output head for one sequence: `rows` x `cols` scores, row-major.
#[derive(Debug, Clone)]
#[allow(dead_code)]
pub struct Head {
    pub rows: usize,
    pub cols: usize,
    pub data: Vec<f32>,
}

impl Head {
    pub fn row(&self, i: usize) -> &[f32] {
        &self.data[i * self.cols..(i + 1) * self.cols]
    }
    pub fn argmax(&self, i: usize) -> usize {
        let r = self.row(i);
        let mut best = 0;
        for (k, v) in r.iter().enumerate() {
            if *v > r[best] {
                best = k;
            }
        }
        best
    }
}

#[allow(dead_code)]
pub struct Model {
    pub reference: ModelRef,
    pub meta: serde_json::Value,
    pub ids: HashMap<String, i64>,
    pub labels: Vec<String>,
    pub length: usize,
    outputs: Vec<String>,
    session: Mutex<Session>,
}

impl Model {
    pub fn load(r: &ModelRef, precision: Precision) -> Result<Model> {
        let meta = fetch_json(r, "onnx.json")?;
        let vocab = fetch_json(r, "vocab.json")?;
        let ids: HashMap<String, i64> = vocab["vocab"]
            .as_array()
            .map(|v| v.iter().enumerate().map(|(i, t)| (t.as_str().unwrap_or("").to_string(), i as i64)).collect())
            .unwrap_or_default();
        let names = |v: &serde_json::Value| -> Vec<String> {
            v.as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default()
        };
        let mut labels = names(&meta["classes"]);
        if labels.is_empty() {
            labels = names(&vocab["labels"]);
        }
        let length = meta["length"].as_u64().unwrap_or(512) as usize;
        let file = match precision {
            Precision::Auto => meta["recommended"].as_str(),
            Precision::Int8 => meta["files"]["int8"].as_str(),
            Precision::Fp32 => meta["files"]["fp32"].as_str(),
        };
        let Some(file) = file else { return err("onnx.json names no file for this precision") };
        let session = session(&fetch(r, file)?)?;
        Ok(Model { reference: r.clone(), outputs: names(&meta["outputs"]), meta, ids, labels, length, session: Mutex::new(session) })
    }

    pub fn token(&self, t: &str) -> Result<i64> {
        match self.ids.get(t) {
            Some(i) => Ok(*i),
            None => err(format!("{t} is not in this model's vocabulary")),
        }
    }

    /// Character ids (1 = <unk>).
    pub fn chars(&self, text: &str) -> Vec<i64> {
        let mut buf = [0u8; 4];
        text.chars().map(|c| *self.ids.get(c.encode_utf8(&mut buf) as &str).unwrap_or(&1)).collect()
    }

    /// Pad each token list to the model length and run in batches; per sequence, one Head per output, cut back to
    /// the sequence's own length.
    pub fn run(&self, seqs: &[Vec<i64>]) -> Result<Vec<Vec<Head>>> {
        let l = self.length;
        let mut out = vec![];
        for chunk in seqs.chunks(16) {
            let b = chunk.len();
            let mut x = vec![0i64; b * l];
            let mut m = vec![0f32; b * l];
            for (j, s) in chunk.iter().enumerate() {
                for (k, v) in s.iter().take(l).enumerate() {
                    x[j * l + k] = *v;
                    m[j * l + k] = 1.0;
                }
            }
            let mut sess = self.session.lock().unwrap();
            let res = sess.run(ort::inputs! {
                "ids" => Tensor::from_array(([b, l], x))?,
                "mask" => Tensor::from_array(([b, l], m))?,
            })?;
            let mut heads: Vec<(usize, Vec<f32>)> = vec![];
            for k in 0..res.len() {
                let (shape, data) = res[k].try_extract_tensor::<f32>()?;
                let cols = if shape.len() == 3 { shape[2] as usize } else { 1 };
                heads.push((cols, data.to_vec()));
            }
            for (j, s) in chunk.iter().enumerate() {
                let n = s.len().min(l);
                out.push(
                    heads
                        .iter()
                        .map(|(cols, d)| Head { rows: n, cols: *cols, data: d[j * l * cols..(j * l + n) * cols].to_vec() })
                        .collect(),
                );
            }
        }
        let _ = &self.outputs;
        Ok(out)
    }
}

/// Models stay loaded once used (keyed by model and precision).
fn models() -> &'static Mutex<HashMap<(ModelRef, Precision), Arc<Model>>> {
    static CACHE: OnceLock<Mutex<HashMap<(ModelRef, Precision), Arc<Model>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Free the loaded task models (punctuation, language of every word, word boundaries).
pub fn unload_models() {
    models().lock().unwrap().clear();
}

pub fn load(r: &ModelRef, precision: Precision) -> Result<Arc<Model>> {
    let cache = models();
    if let Some(m) = cache.lock().unwrap().get(&(r.clone(), precision)) {
        return Ok(m.clone());
    }
    let m = Arc::new(Model::load(r, precision)?);
    cache.lock().unwrap().insert((r.clone(), precision), m.clone());
    Ok(m)
}
