//! Every loaded model, for every task, in one place with a memory limit.
//!
//! Each model counts as the size of its ONNX files (a guide to the memory it takes, not an exact figure). When
//! loading a model takes the total over the limit, the models used longest ago are freed first; the one just loaded
//! is always kept, and a model a call is still running on is skipped (and is freed anyway only when that call ends:
//! models are shared with `Arc`). Limit: `YELLOWMIST_MAX_MEMORY_MB` (default 512; 0 = no limit) or
//! [`set_memory_limit`].
use crate::manifest::ModelRef;
use crate::runtime::Precision;
use crate::Result;
use std::any::Any;
use std::cell::Cell;
use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

/// The memory limit when neither [`set_memory_limit`] nor `YELLOWMIST_MAX_MEMORY_MB` sets one, in MB.
pub const DEFAULT_MB: f64 = 512.0;

thread_local! {
    /// MB of the ONNX files opened on this thread by the model being loaded (runtime::session adds to it).
    static LOADING_MB: Cell<f64> = const { Cell::new(0.0) };
}

pub(crate) fn add_file(path: &std::path::Path) {
    let mb = std::fs::metadata(path).map(|m| m.len() as f64 / 1e6).unwrap_or(0.0);
    LOADING_MB.with(|c| c.set(c.get() + mb));
}

/// A model in memory (see [`loaded`]).
#[derive(Debug, Clone)]
pub struct LoadedModel {
    /// the task: "punct", "switch", "segment", "glide", "mend" or "translate"
    pub task: String,
    /// the repo id or folder, with the subfolder
    pub model: String,
    /// the precision it was loaded with
    pub precision: Precision,
    /// size of its ONNX files, MB
    pub mb: f64,
    /// seconds since it was last used
    pub last_used: f64,
}

struct Entry {
    task: String,
    r: ModelRef,
    precision: Precision,
    obj: Arc<dyn Any + Send + Sync>,
    mb: f64,
    langs: HashSet<String>,
    used: Instant,
}

struct Pool {
    entries: Vec<Entry>, // least recently used first
    limit: Option<f64>,  // set in code; the environment otherwise
}

fn pool() -> &'static Mutex<Pool> {
    static P: OnceLock<Mutex<Pool>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(Pool { entries: vec![], limit: None }))
}

fn limit_of(p: &Pool) -> Option<f64> {
    let mb = p.limit.unwrap_or_else(|| {
        std::env::var("YELLOWMIST_MAX_MEMORY_MB").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(DEFAULT_MB)
    });
    (mb > 0.0).then_some(mb)
}

/// The most memory the loaded models may take together, in MB (`None`: no limit). Set with [`set_memory_limit`],
/// else `YELLOWMIST_MAX_MEMORY_MB`, else 512.
pub fn memory_limit() -> Option<f64> {
    limit_of(&pool().lock().unwrap())
}

/// Set the most memory (MB) the loaded models may take together; `None` or 0: no limit. Applies at once: the models
/// used longest ago are freed until the rest fit, except ones a call is running on. A model counts as the size of
/// its ONNX files. Wins over `YELLOWMIST_MAX_MEMORY_MB`.
pub fn set_memory_limit(mb: Option<f64>) {
    let mut p = pool().lock().unwrap();
    p.limit = Some(mb.unwrap_or(0.0));
    fit(&mut p, usize::MAX);
}

fn fit(p: &mut Pool, keep: usize) {
    let Some(lim) = limit_of(p) else { return };
    let mut total: f64 = p.entries.iter().map(|e| e.mb).sum();
    let mut i = 0;
    let mut keep = keep;
    while i < p.entries.len() && total > lim {
        // a model a call is running on (someone else holds it) stays
        if i == keep || Arc::strong_count(&p.entries[i].obj) > 1 {
            i += 1;
            continue;
        }
        total -= p.entries[i].mb;
        p.entries.remove(i);
        if keep != usize::MAX && keep > i {
            keep -= 1;
        }
    }
}

fn label(r: &ModelRef) -> String {
    format!("{}/{}", r.repo, r.subfolder).trim_end_matches('/').to_string()
}

/// The loaded model for (task, r, precision), loading it with `load` if needed. `langs`: the languages it serves,
/// for [`unload`] by language.
pub(crate) fn get<T: Any + Send + Sync>(task: &str, r: &ModelRef, precision: Precision, langs: &[String],
                                        load: impl FnOnce() -> Result<T>) -> Result<Arc<T>> {
    {
        let mut p = pool().lock().unwrap();
        if let Some(i) = p.entries.iter().position(|e| e.task == task && e.r == *r && e.precision == precision) {
            let mut e = p.entries.remove(i);
            e.used = Instant::now();
            let obj = e.obj.clone();
            p.entries.push(e);
            if let Ok(t) = obj.downcast::<T>() {
                return Ok(t);
            }
        }
    }
    // outside the lock: a download can take a while
    let before = LOADING_MB.with(|c| c.replace(0.0));
    let made = load();
    let mb = LOADING_MB.with(|c| c.replace(before));
    let t = Arc::new(made?);
    let mut p = pool().lock().unwrap();
    if let Some(e) = p.entries.iter().find(|e| e.task == task && e.r == *r && e.precision == precision) {
        if let Ok(other) = e.obj.clone().downcast::<T>() {
            return Ok(other); // another thread loaded it meanwhile
        }
    }
    p.entries.push(Entry {
        task: task.to_string(), r: r.clone(), precision, obj: t.clone(), mb,
        langs: langs.iter().cloned().collect(), used: Instant::now(),
    });
    let keep = p.entries.len() - 1;
    fit(&mut p, keep);
    Ok(t)
}

fn matches(e: &Entry, task: Option<&str>, lang: Option<&str>) -> bool {
    if task.is_some_and(|t| t != e.task) {
        return false;
    }
    match lang {
        None => true,
        Some(l) => e.langs.contains(l) || crate::manifest::for_language(&e.task, l).map(|r| r == e.r).unwrap_or(false),
    }
}

/// Free loaded models: all of them, or one task's, or the ones serving a language. Returns how many. A call still
/// running on a model finishes first (the model is freed when it ends).
pub fn unload_where(task: Option<&str>, lang: Option<&str>) -> usize {
    let mut p = pool().lock().unwrap();
    let n = p.entries.len();
    p.entries.retain(|e| !matches(e, task, lang));
    n - p.entries.len()
}

/// The models in memory, most recently used first. See [`LoadedModel`].
pub fn loaded() -> Vec<LoadedModel> {
    let p = pool().lock().unwrap();
    p.entries.iter().rev().map(|e| LoadedModel {
        task: e.task.clone(), model: label(&e.r), precision: e.precision,
        mb: (e.mb * 10.0).round() / 10.0, last_used: (e.used.elapsed().as_secs_f64() * 10.0).round() / 10.0,
    }).collect()
}
