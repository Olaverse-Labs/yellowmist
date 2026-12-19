//! The model manifest: which repo (and pinned revision) serves each task and region, and which languages it covers.
//!
//! The manifest ships inside the crate, so a given yellowmist version always loads the same models (the same file as
//! the Python and JavaScript packages). `YELLOWMIST_MANIFEST=/path/manifest.json` overrides it.

use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, OnceLock};

use serde::Deserialize;

use crate::error::{err, Error, Result};
use crate::text::{main_script, script_region};

#[derive(Debug, Clone, Deserialize)]
pub struct ModelEntry {
    pub repo: String,
    pub revision: String,
    pub languages: Vec<String>,
    #[serde(default)]
    pub subfolder: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TaskEntry {
    #[serde(default = "stable")]
    pub stability: String,
    pub models: BTreeMap<String, ModelEntry>,
    pub home: BTreeMap<String, String>,
}

fn stable() -> String {
    "stable".into()
}

/// One translation pair's model ("eng_Latn>fra_Latn").
#[derive(Debug, Clone, Deserialize)]
pub struct TranslateEntry {
    pub repo: String,
    pub revision: String,
    /// The model's folder when the pair has one size (older manifests).
    #[serde(default)]
    pub subfolder: String,
    /// Size ("standard", "mini") -> the model's folder in `repo`.
    #[serde(default)]
    pub sizes: BTreeMap<String, String>,
    /// Opt-in pairs (training data with an unclear licence) are used only when asked for.
    #[serde(default)]
    pub opt_in: bool,
    #[serde(default)]
    pub opt_in_reason: Option<String>,
}

impl TranslateEntry {
    pub fn sizes(&self) -> BTreeMap<String, String> {
        if self.sizes.is_empty() {
            BTreeMap::from([("standard".to_string(), self.subfolder.clone())])
        } else {
            self.sizes.clone()
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct Manifest {
    pub tasks: BTreeMap<String, TaskEntry>,
    #[serde(default)]
    pub translate: BTreeMap<String, TranslateEntry>,
}

/// YELLOWMIST_ALLOW_OPT_IN=1 makes opt-in translation models usable by default (`TranslateOptions::default()`).
pub fn opt_in_default() -> bool {
    std::env::var("YELLOWMIST_ALLOW_OPT_IN")
        .map(|v| matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on"))
        .unwrap_or(false)
}

/// Every built-in translation pair, e.g. "eng_Latn>fra_Latn". Opt-in pairs only when asked
/// (pass `opt_in_default()` to follow YELLOWMIST_ALLOW_OPT_IN).
pub fn translate_pairs(include_opt_in: bool) -> Vec<String> {
    state().lock().unwrap().translate.iter().filter(|(_, e)| include_opt_in || !e.opt_in).map(|(k, _)| k.clone()).collect()
}

/// The model sizes built in for a pair: ["standard", "mini"], ["standard"] or ["mini"]; empty when the pair has no
/// model of its own (it may still translate through English).
pub fn translate_sizes(from: &str, to: &str) -> Vec<String> {
    let m = state().lock().unwrap();
    match m.translate.get(&format!("{from}>{to}")) {
        Some(e) => ["standard", "mini"].iter().filter(|z| e.sizes().contains_key(**z)).map(|z| z.to_string()).collect(),
        None => vec![],
    }
}

pub(crate) fn translate_entry(key: &str) -> Option<TranslateEntry> {
    state().lock().unwrap().translate.get(key).cloned()
}

/// The pair's model of the given size ("auto": standard, or mini when that is the only one).
pub(crate) fn translate_ref(key: &str, size: &str) -> Result<ModelRef> {
    let e = translate_entry(key).ok_or_else(|| Error::YellowMist(format!("no translation model for {key}")))?;
    let zs = e.sizes();
    let z = if size == "auto" { if zs.contains_key("standard") { "standard" } else { "mini" } } else { size };
    let sub = zs.get(z).ok_or_else(|| {
        Error::YellowMist(format!("no '{z}' model for {key}; sizes: {}", zs.keys().cloned().collect::<Vec<_>>().join(", ")))
    })?;
    Ok(ModelRef {
        task: "translate".into(),
        region: key.into(),
        repo: e.repo.clone(),
        revision: e.revision.clone(),
        subfolder: sub.clone(),
        languages: key.split('>').map(String::from).collect(),
        stability: "stable".into(),
    })
}

/// One model: the repo, its pinned revision, and the folder inside the repo ("" = the repo root).
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ModelRef {
    /// the task it serves
    pub task: String,
    /// the region code ("WA", ...), "CUSTOM" for your own model, or the pair ("eng_Latn>fra_Latn") for translation
    pub region: String,
    /// the Hub repo id, or a local folder
    pub repo: String,
    /// the pinned revision
    pub revision: String,
    /// the model's folder inside the repo ("" = the repo root)
    pub subfolder: String,
    /// the languages it serves
    pub languages: Vec<String>,
    /// "stable", or "custom" for your own model
    pub stability: String,
}

const BUILTIN: &str = include_str!("../manifest.json");

fn state() -> &'static Mutex<Manifest> {
    static M: OnceLock<Mutex<Manifest>> = OnceLock::new();
    M.get_or_init(|| {
        let text = std::env::var("YELLOWMIST_MANIFEST")
            .ok()
            .and_then(|p| std::fs::read_to_string(p).ok())
            .unwrap_or_else(|| BUILTIN.to_string());
        Mutex::new(serde_json::from_str(&text).expect("yellowmist: the manifest is not valid JSON"))
    })
}

fn prefs() -> &'static Mutex<HashMap<(String, String), String>> {
    static P: OnceLock<Mutex<HashMap<(String, String), String>>> = OnceLock::new();
    P.get_or_init(|| Mutex::new(HashMap::new()))
}

fn task(m: &Manifest, t: &str) -> Result<TaskEntry> {
    m.tasks.get(t).cloned().ok_or_else(|| {
        Error::YellowMist(format!(
            "unknown task {t:?}; available: {}",
            m.tasks.keys().cloned().collect::<Vec<_>>().join(", ")
        ))
    })
}

/// The `region` model for `task`.
pub fn model_ref(t: &str, region: &str) -> Result<ModelRef> {
    let m = state().lock().unwrap();
    let te = task(&m, t)?;
    let e = te.models.get(region).ok_or_else(|| {
        Error::YellowMist(format!(
            "no {t} model for region {region:?}; available: {}",
            te.models.keys().cloned().collect::<Vec<_>>().join(", ")
        ))
    })?;
    Ok(ModelRef {
        task: t.into(),
        region: region.into(),
        repo: e.repo.clone(),
        revision: e.revision.clone(),
        subfolder: e.subfolder.clone(),
        languages: e.languages.clone(),
        stability: te.stability.clone(),
    })
}

/// Every language label a task supports, sorted, e.g. `languages("punct")` -> ["afr_Latn", "amh_Ethi", ...]. Tasks:
/// "punct", "switch", "segment", "glide" (for [`crate::suggest`]) and "mend".
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when the task is unknown.
pub fn languages(t: &str) -> Result<Vec<String>> {
    let m = state().lock().unwrap();
    Ok(task(&m, t)?.home.keys().cloned().collect())
}

fn suggest_msg(t: &str, lang: &str) -> String {
    let code = lang.split('_').next().unwrap_or("");
    let script = lang.rsplit('_').next().unwrap_or("");
    let near: Vec<String> = languages(t)
        .unwrap_or_default()
        .into_iter()
        .filter(|l| l.split('_').next() == Some(code) || l.ends_with(&format!("_{script}")))
        .take(6)
        .collect();
    let hint = if near.is_empty() { String::new() } else { format!(" Did you mean one of: {}?", near.join(", ")) };
    format!(
        "{t} does not support {lang:?}. Languages use FLORES-style labels such as \"yor_Latn\" or \"hin_Deva\"; \
         see yellowmist::languages({t:?}).{hint}"
    )
}

fn home(t: &str, lang: &str) -> Option<String> {
    if let Some(r) = prefs().lock().unwrap().get(&(t.to_string(), lang.to_string())) {
        return Some(r.clone());
    }
    let m = state().lock().unwrap();
    m.tasks.get(t).and_then(|te| te.home.get(lang).cloned())
}

/// Serve `lang` from `region` from now on, instead of its default region (e.g. `prefer("eng_Latn", Some("WA"), None)`).
/// `task`: only this task; default every task with a `region` model that covers `lang`. `region: None` goes back to
/// the default. Returns the tasks it applies to. The choice lasts for this process.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `only_task` is unknown, its `region` model does not exist or does not cover
/// `lang`, or (with no task) no model for `region` covers `lang`.
pub fn prefer(lang: &str, region: Option<&str>, only_task: Option<&str>) -> Result<Vec<String>> {
    let names: Vec<String> = match only_task {
        Some(t) => vec![t.to_string()],
        None => state().lock().unwrap().tasks.keys().cloned().collect(),
    };
    let mut p = prefs().lock().unwrap();
    let Some(region) = region else {
        for t in &names {
            p.remove(&(t.clone(), lang.to_string()));
        }
        return Ok(names);
    };
    let mut done = vec![];
    for t in &names {
        let covers = {
            let m = state().lock().unwrap();
            let te = task(&m, t)?;
            te.models.get(region).map(|e| e.languages.iter().any(|l| l == lang))
        };
        match covers {
            Some(true) => {
                p.insert((t.clone(), lang.to_string()), region.to_string());
                done.push(t.clone());
            }
            _ if only_task.is_some() => {
                drop(p);
                model_ref(t, region)?;
                return err(format!("the {t} model for region {region:?} does not cover {lang:?}"));
            }
            _ => {}
        }
    }
    if done.is_empty() {
        return err(format!("no model for region {region:?} covers {lang:?}"));
    }
    Ok(done)
}

/// The choices made with `prefer`: {task: {lang: region}}.
pub fn preferences() -> BTreeMap<String, BTreeMap<String, String>> {
    let mut out: BTreeMap<String, BTreeMap<String, String>> = BTreeMap::new();
    for ((t, l), r) in prefs().lock().unwrap().iter() {
        out.entry(t.clone()).or_default().insert(l.clone(), r.clone());
    }
    out
}

/// The `region` model for `task`, checked to cover `lang`.
pub fn for_region(t: &str, lang: &str, region: &str) -> Result<ModelRef> {
    let r = model_ref(t, region)?;
    if !r.languages.iter().any(|l| l == lang) {
        let default = state().lock().unwrap().tasks.get(t).and_then(|te| te.home.get(lang).cloned());
        return err(format!(
            "the {t} model for region {region:?} does not cover {lang:?}; its default region is {default:?}"
        ));
    }
    Ok(r)
}

/// The model that serves `lang` for `task`: the region chosen with `prefer`, else the region where it does best.
pub fn for_language(t: &str, lang: &str) -> Result<ModelRef> {
    match home(t, lang) {
        Some(region) => model_ref(t, &region),
        None => {
            let m = state().lock().unwrap();
            task(&m, t)?;
            drop(m);
            err(suggest_msg(t, lang))
        }
    }
}

/// A model whose region covers every language in `langs` (Switch with the user's languages named).
pub fn for_languages(t: &str, langs: &[String]) -> Result<ModelRef> {
    let te = {
        let m = state().lock().unwrap();
        task(&m, t)?
    };
    for l in langs {
        if !te.home.contains_key(l) {
            return err(suggest_msg(t, l));
        }
    }
    let mut order: Vec<String> = vec![];
    for l in langs.iter().filter(|l| !l.starts_with("eng_")).chain(langs.iter()) {
        if let Some(h) = home(t, l) {
            if !order.contains(&h) {
                order.push(h);
            }
        }
    }
    for region in order {
        if let Some(e) = te.models.get(&region) {
            if langs.iter().all(|l| e.languages.contains(l)) {
                return model_ref(t, &region);
            }
        }
    }
    let mut regions: Vec<String> = langs.iter().filter_map(|l| te.home.get(l).cloned()).collect();
    regions.sort();
    regions.dedup();
    err(format!(
        "no single {t} model covers all of {langs:?}; they belong to different regions ({})",
        regions.join(", ")
    ))
}

/// Pick the region from the script of the text (all scripts except Latin, which spans five regions).
pub fn for_text(t: &str, text: &str) -> Result<ModelRef> {
    let s = main_script(text);
    let te = {
        let m = state().lock().unwrap();
        task(&m, t)?
    };
    match s.as_deref().and_then(script_region) {
        Some(region) if te.models.contains_key(region) => model_ref(t, region),
        _ => err(format!(
            "cannot pick a {t} model from {} text alone: pass langs (e.g. [\"hin_Latn\", \"eng_Latn\"]) or a region ({})",
            s.unwrap_or_else(|| "this".into()),
            te.models.keys().cloned().collect::<Vec<_>>().join(", ")
        )),
    }
}

/// A model chosen for one call: a Hub repo id ("you/your-model") or a local folder made with yellowmist.train.
pub fn custom_ref(t: &str, model: &str, revision: &str) -> ModelRef {
    ModelRef {
        task: t.into(),
        region: "CUSTOM".into(),
        repo: model.into(),
        revision: revision.into(),
        subfolder: String::new(),
        languages: vec![],
        stability: "custom".into(),
    }
}

/// The model for one call: a custom model, a region, or the language's default.
pub fn pick(t: &str, lang: &str, model: Option<&str>, revision: &str, region: Option<&str>) -> Result<ModelRef> {
    if let Some(m) = model {
        return Ok(custom_ref(t, m, revision));
    }
    match region {
        Some(r) => for_region(t, lang, r),
        None => for_language(t, lang),
    }
}
