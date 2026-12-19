//! Autocorrect and tone-mark / accent restoration (YellowMIST Mend), one model for all its languages.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

use crate::error::Result;
use crate::manifest::pick;
use crate::mend::lexicon::lower;
use crate::mend::{split_core, Kind, MendModel, MendResult, Over};
use crate::runtime::Precision;
use crate::text::{nfc, pieces_at_spaces, pieces_with_tokens};

/// Options for [`mend_with`], [`flag_with`] and [`check_with`]. Unset fields keep the language's calibrated
/// settings; explicit settings win over `eagerness`. [`flag_with`] reads only `threshold`, `eagerness` and the
/// model choice.
#[derive(Debug, Clone)]
pub struct MendOptions {
    /// false skips the tone-mark and accent pass.
    pub restore: bool,
    /// Which ONNX file to run (default: the model's recommended one).
    pub precision: Precision,
    /// A region code (e.g. "WA") instead of the language's default (see [`crate::prefer`]).
    pub region: Option<String>,
    /// Your own model for this call: a Hub repo id or a local folder.
    pub model: Option<String>,
    /// Hub revision of `model`; default "main".
    pub revision: Option<String>,
    /// One knob, 0-1: 0.5 = calibrated, higher = more corrections, lower = fewer.
    pub eagerness: Option<f64>,
    /// "auto", "suggest" or "off": what `MendResult::text` shows.
    pub mode: Option<String>,
    /// How sure the model must be that a word is wrong before trying to fix it, 0-1.
    pub threshold: Option<f64>,
    /// How much better a fix must score than the typed word (higher: fewer, safer changes).
    pub margin: Option<f64>,
    /// How sure the model must be before adding a tone mark or accent, 0-1.
    pub restore_confidence: Option<f64>,
    /// Which fixes to make (default all: spelling, context, accents).
    pub kinds: Option<Vec<Kind>>,
}

impl Default for MendOptions {
    fn default() -> Self {
        MendOptions {
            restore: true,
            precision: Precision::Auto,
            region: None,
            model: None,
            revision: None,
            eagerness: None,
            mode: None,
            threshold: None,
            margin: None,
            restore_confidence: None,
            kinds: None,
        }
    }
}

impl MendOptions {
    fn over(&self) -> Over {
        Over { mode: self.mode.clone(), tau: self.threshold, margin: self.margin, min_conf: self.restore_confidence, eagerness: self.eagerness }
    }
}


// --- words never changed ----------------------------------------------------------------------------------------
fn ignores() -> &'static Mutex<HashMap<String, HashSet<String>>> {
    static I: OnceLock<Mutex<HashMap<String, HashSet<String>>>> = OnceLock::new();
    I.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key(w: &str) -> String {
    nfc(&lower(w.trim()))
}

/// Never change these words (names, slang, brand names...): no correction, no tone marks or accents added.
/// `lang`: only for this language; `None` = every language. Case does not matter.
pub fn ignore(words: &[&str], lang: Option<&str>) {
    let mut m = ignores().lock().unwrap();
    let s = m.entry(lang.unwrap_or("").to_string()).or_default();
    s.extend(words.iter().filter(|w| !w.trim().is_empty()).map(|w| key(w)));
}

/// Undo `ignore` for these words (in `lang`, or the every-language list).
pub fn unignore(words: &[&str], lang: Option<&str>) {
    if let Some(s) = ignores().lock().unwrap().get_mut(lang.unwrap_or("")) {
        for w in words {
            s.remove(&key(w));
        }
    }
}

/// The words `ignore` keeps unchanged: for `lang` (its own plus the every-language list), or every-language only.
pub fn ignored(lang: Option<&str>) -> Vec<String> {
    let m = ignores().lock().unwrap();
    let mut out: Vec<String> = m.get("").into_iter().flatten().cloned().collect();
    if let Some(l) = lang {
        out.extend(m.get(l).into_iter().flatten().cloned());
    }
    out.sort();
    out.dedup();
    out
}

fn ignored_set(lang: &str) -> HashSet<String> {
    let m = ignores().lock().unwrap();
    m.get("").into_iter().flatten().chain(m.get(lang).into_iter().flatten()).cloned().collect()
}

fn model(lang: &str, o: &MendOptions) -> Result<Arc<MendModel>> {
    let r = pick("mend", lang, o.model.as_deref(), o.revision.as_deref().unwrap_or("main"), o.region.as_deref())?;
    crate::pool::get("mend", &r, o.precision, &[], || MendModel::load(&r, o.precision))
}

/// Fix typos and real-word errors, and put back missing tone marks and accents. `text` in the result is what to show:
/// the correction when the language's calibrated mode is "auto", otherwise the input unchanged ("suggest": offer it,
/// e.g. underline; "off": not reliable enough for this language). `suggestion` is the correction whatever the mode.
/// Words given to [`ignore`] are never changed.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `lang` is not supported or the `region` model does not cover it;
/// [`crate::Error::Download`], [`crate::Error::Onnx`] or [`crate::Error::Io`] when the model cannot be fetched or run.
pub fn mend(text: &str, lang: &str) -> Result<MendResult> {
    mend_with(text, lang, &MendOptions::default())
}

/// [`mend`] with options (see [`MendOptions`]).
///
/// # Errors
///
/// As [`mend`], and [`crate::Error::YellowMist`] when `mode` is not "auto", "suggest" or "off", or `eagerness` is outside
/// 0-1.
pub fn mend_with(text: &str, lang: &str, o: &MendOptions) -> Result<MendResult> {
    let m = model(lang, o)?;
    let over = o.over();
    let mode = m.settings(lang, &over)?.mode;
    let t = nfc(text);
    let pieces = pieces_at_spaces(&t, m.length - 6);
    let sugg = if pieces.is_empty() {
        text.to_string()
    } else {
        let kinds = o.kinds.clone().unwrap_or_else(|| Kind::ALL.to_vec());
        let ign = ignored_set(lang);
        pieces
            .iter()
            .map(|p| m.fix_detail(p, lang, o.restore, &over, &kinds, &ign, None).map(|(t, _)| t.join(" ")))
            .collect::<Result<Vec<_>>>()?
            .join(" ")
    };
    Ok(MendResult { text: if mode == "auto" { sugg.clone() } else { text.to_string() }, suggestion: sugg, mode })
}

/// Spell-check view: every space-separated word with true where the model thinks it is wrong. Words given to
/// [`ignore`] are never flagged.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `lang` is not supported or the `region` model does not cover it;
/// [`crate::Error::Download`], [`crate::Error::Onnx`] or [`crate::Error::Io`] when the model cannot be fetched or run.
pub fn flag(text: &str, lang: &str) -> Result<Vec<(String, bool)>> {
    flag_with(text, lang, &MendOptions::default())
}

/// [`flag`] with options: `threshold` (how sure the model must be that a word is wrong, 0-1), `eagerness`,
/// `precision`, `region`, your own `model` and its `revision`.
///
/// # Errors
///
/// As [`flag`], and [`crate::Error::YellowMist`] when `eagerness` is outside 0-1.
pub fn flag_with(text: &str, lang: &str, o: &MendOptions) -> Result<Vec<(String, bool)>> {
    let m = model(lang, o)?;
    let over = Over { tau: o.threshold, eagerness: o.eagerness, ..Default::default() };
    let mut out = vec![];
    for p in pieces_at_spaces(&nfc(text), m.length - 6) {
        let f = m.flag(&p, lang, &over, &ignored_set(lang))?;
        out.extend(p.split(' ').map(String::from).zip(f));
    }
    Ok(out)
}

/// One fix from `check`: replace `text[start..end]` (= `before`, byte offsets) with `after`.
#[derive(Debug, Clone, PartialEq)]
pub struct Fix {
    /// where the change starts in the text you passed, a byte offset
    pub start: usize,
    /// where it ends (exclusive), a byte offset
    pub end: usize,
    /// the text there now
    pub before: String,
    /// what it becomes
    pub after: String,
    /// what kind of fix it is
    pub kind: Kind,
}

/// The fixes Mend would make, as edits, in order and never overlapping. Show them (e.g. underline), then make the
/// ones the person accepts with [`apply`]. Words given to [`ignore`] are never changed. When only the word changes,
/// the fix covers the word without its surrounding punctuation.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `lang` is not supported or the `region` model does not cover it;
/// [`crate::Error::Download`], [`crate::Error::Onnx`] or [`crate::Error::Io`] when the model cannot be fetched or run.
pub fn check(text: &str, lang: &str) -> Result<Vec<Fix>> {
    check_with(text, lang, &MendOptions::default(), None)
}

/// `range`: (start, end) byte offsets; only words overlapping it are fixed, the rest of the text is still read as
/// context (parts of a long text far outside it are skipped). `o.restore` and `o.mode` do not apply here.
///
/// # Errors
///
/// As [`check`], and [`crate::Error::YellowMist`] when `eagerness` is outside 0-1.
pub fn check_with(text: &str, lang: &str, o: &MendOptions, range: Option<(usize, usize)>) -> Result<Vec<Fix>> {
    let m = model(lang, o)?;
    let over = Over { tau: o.threshold, margin: o.margin, min_conf: o.restore_confidence, eagerness: o.eagerness, ..Default::default() };
    let kinds = o.kinds.clone().unwrap_or_else(|| Kind::ALL.to_vec());
    let ign = ignored_set(lang);
    let toks: Vec<&str> = text.split(' ').collect();
    let mut starts = vec![];
    let mut pos = 0usize;
    for t in &toks {
        starts.push(pos);
        pos += t.len() + 1;
    }
    let ntoks: Vec<String> = nfc(text).split(' ').map(String::from).collect();
    if ntoks.len() != toks.len() {
        return Ok(vec![]);
    }
    let inside = |i: usize| match range {
        None => true,
        Some((a, b)) => {
            let (s0, e0) = (starts[i], starts[i] + toks[i].len());
            (s0 < b && e0 > a) || (a == b && s0 <= a && a <= e0)
        }
    };
    let mut fixes = vec![];
    for (piece, idx) in pieces_with_tokens(&ntoks, m.length - 6) {
        let active: Vec<bool> = idx.iter().map(|&i| i >= 0 && inside(i as usize)).collect();
        if !active.iter().any(|x| *x) {
            continue;
        }
        let (out, tags) = m.fix_detail(&piece, lang, true, &over, &kinds, &ign, Some(&active))?;
        for ((&i, nw), tag) in idx.iter().zip(&out).zip(&tags) {
            let Some(kind) = tag else { continue };
            if i < 0 || &nfc(toks[i as usize]) == nw {
                continue;
            }
            let i = i as usize;
            let (a, core, b) = split_core(toks[i]);
            let (na, ncore, nb) = split_core(nw);
            if nfc(&a) == na && nfc(&b) == nb {
                fixes.push(Fix { start: starts[i] + a.len(), end: starts[i] + a.len() + core.len(), before: core, after: ncore, kind: *kind });
            } else {
                fixes.push(Fix { start: starts[i], end: starts[i] + toks[i].len(), before: toks[i].to_string(), after: nw.clone(), kind: *kind });
            }
        }
    }
    Ok(fixes)
}

/// `text` with these fixes made. A fix whose `before` no longer matches the text at its place (the text changed
/// since [`check`]) is skipped, as is one overlapping an earlier fix. Loads no model and never fails.
pub fn apply(text: &str, fixes: &[Fix]) -> String {
    let mut fs: Vec<&Fix> = fixes.iter().collect();
    fs.sort_by_key(|f| (f.start, f.end));
    let mut out = String::new();
    let mut pos = 0usize;
    for f in fs {
        if f.start < pos || text.get(f.start..f.end) != Some(f.before.as_str()) {
            continue;
        }
        out.push_str(&text[pos..f.start]);
        out.push_str(&f.after);
        pos = f.end;
    }
    out.push_str(&text[pos..]);
    out
}
