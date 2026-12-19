//! Code-switching: the language of every word in mixed-language text.

use crate::error::{err, Result};
use crate::manifest::{custom_ref, for_languages, for_text, model_ref};
use crate::runtime::{load, Precision};
use crate::text::{char_len, nfc, split_ws, word_groups};

const EOT: i64 = 3;

/// One word and its language: a FLORES-style label, or "other" for numbers, punctuation and symbols.
#[derive(Debug, Clone, PartialEq)]
pub struct Word {
    /// the word, after Unicode NFC normalisation
    pub text: String,
    /// a FLORES-style label such as "hin_Latn", or "other"
    pub lang: String,
    /// the model's probability for that label
    pub score: f64,
}

/// Options for [`switch_with`]. The model is picked from `model`, else `langs`, else `region`, else the script of
/// the text.
#[derive(Debug, Clone, Default)]
pub struct SwitchOptions {
    /// The languages this user writes, e.g. ["hin_Latn", "eng_Latn"]. Answers are limited to those (plus "other").
    /// Much more accurate than choosing among every language of a region; needed for Latin script unless `region`.
    pub langs: Option<Vec<String>>,
    /// A region code (WA, ESA, AMR, AP, EU, AR, INN, INS, CY, ET, OA, SEA) when the languages are not known.
    pub region: Option<String>,
    /// Which ONNX file to run (default: the model's recommended one).
    pub precision: Precision,
    /// Your own model for this call: a Hub repo id or a local folder.
    pub model: Option<String>,
    /// Hub revision of `model`; default "main".
    pub revision: Option<String>,
    /// How readily a word is marked as switching away from the text's main language, 0-1 (0.5 = the model as is;
    /// 1 = other languages' odds x4, 0 = /4). `Word::score` stays the model's own probability.
    pub sensitivity: Option<f64>,
}

/// The language of every whitespace-separated word, the region picked from the script of the text. Latin script
/// spans several regions, so for Latin text use [`switch_langs`] or [`switch_with`] with a `region`.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when the region cannot be picked from the script alone; download or ONNX Runtime
/// errors.
pub fn switch(text: &str) -> Result<Vec<Word>> {
    switch_with(text, &SwitchOptions::default())
}

/// The language of every word, limited to the languages this user writes (plus "other"). Returns one [`Word`] per
/// whitespace-separated word.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when a language is not supported or no single model covers all of them; download or ONNX
/// Runtime errors.
pub fn switch_langs(text: &str, langs: &[&str]) -> Result<Vec<Word>> {
    switch_with(text, &SwitchOptions { langs: Some(langs.iter().map(|s| s.to_string()).collect()), ..Default::default() })
}

/// [`switch`] with options: `langs`, `region`, `sensitivity`, `precision`, your own `model` and its `revision`.
/// Returns one [`Word`] per whitespace-separated word; empty for blank text.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `sensitivity` is outside 0-1, a language in `langs` is not supported, no single model
/// covers all of `langs`, `region` is unknown, or the region cannot be picked from the script; download or ONNX
/// Runtime errors.
pub fn switch_with(text: &str, o: &SwitchOptions) -> Result<Vec<Word>> {
    if let Some(s) = o.sensitivity {
        if !(0.0..=1.0).contains(&s) {
            return err("sensitivity must be between 0 and 1");
        }
    }
    let words = split_ws(&nfc(text));
    if words.is_empty() {
        return Ok(vec![]);
    }
    let r = if let Some(m) = &o.model {
        custom_ref("switch", m, o.revision.as_deref().unwrap_or("main"))
    } else if let Some(l) = o.langs.as_ref().filter(|l| !l.is_empty()) {
        for_languages("switch", l)?
    } else if let Some(reg) = &o.region {
        model_ref("switch", reg)?
    } else {
        for_text("switch", text)?
    };
    let m = load(&r, o.precision, "switch")?;
    let mut labels = m.labels.clone();
    if !labels.iter().any(|l| l == "other") {
        labels.push("other".into());
    }
    let allow: Option<Vec<f64>> = o.langs.as_ref().filter(|l| !l.is_empty()).map(|langs| {
        labels.iter().map(|l| if l == "other" || langs.contains(l) { 0.0 } else { f64::NEG_INFINITY }).collect()
    });
    let groups = word_groups(&words, m.length - 1);
    let space = *m.ids.get(" ").unwrap_or(&1);
    let mut seqs = vec![];
    let mut spans: Vec<Vec<i64>> = vec![];
    for g in &groups {
        let (mut ids, mut idx) = (vec![EOT], vec![-1i64]);
        for (k, w) in g.iter().enumerate() {
            if k > 0 {
                ids.push(space);
                idx.push(-1);
            }
            ids.extend(m.chars(w));
            idx.extend(std::iter::repeat(k as i64).take(char_len(w)));
        }
        seqs.push(ids);
        spans.push(idx);
    }
    let mut scores: Vec<(String, Vec<f64>)> = vec![];
    for ((g, idx), heads) in groups.iter().zip(&spans).zip(m.run(&seqs)?) {
        let lg = &heads[0];
        for (k, w) in g.iter().enumerate() {
            let rows: Vec<usize> = idx.iter().enumerate().filter(|(_, v)| **v == k as i64).map(|(i, _)| i).collect();
            let mut s = vec![0f64; lg.cols];
            for &i in &rows {
                for (c, v) in lg.row(i).iter().enumerate() {
                    s[c] += *v as f64;
                }
            }
            // numpy: mean in float32, then float64
            let s: Vec<f64> = s.iter().map(|v| ((*v / rows.len().max(1) as f64) as f32) as f64).collect();
            let s = match &allow {
                Some(a) => s.iter().zip(a).map(|(x, y)| x + y).collect(),
                None => s,
            };
            scores.push((w.clone(), s));
        }
    }
    let argmax = |v: &[f64]| -> usize {
        let mut b = 0;
        for (i, x) in v.iter().enumerate() {
            if *x > v[b] {
                b = i;
            }
        }
        b
    };
    let other = labels.iter().position(|l| l == "other").unwrap();
    let mut bias: Option<Vec<f64>> = None;
    if let Some(sens) = o.sensitivity.filter(|s| *s != 0.5) {
        let mut counts = vec![0usize; labels.len()];
        for (_, s) in &scores {
            let j = argmax(s);
            if j != other {
                counts[j] += 1;
            }
        }
        if counts.iter().sum::<usize>() > 0 {
            let main = argmax(&counts.iter().map(|c| *c as f64).collect::<Vec<_>>());
            let mut b = vec![(2.0 * sens - 1.0) * 4f64.ln(); labels.len()];
            b[main] = 0.0;
            b[other] = 0.0;
            bias = Some(b);
        }
    }
    Ok(scores
        .into_iter()
        .map(|(w, s)| {
            let mx = s.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
            let e: Vec<f64> = s.iter().map(|x| (x - mx).exp()).collect();
            let sum: f64 = e.iter().sum();
            let p: Vec<f64> = e.iter().map(|x| x / sum).collect();
            let j = match &bias {
                Some(b) => argmax(&s.iter().zip(b).map(|(x, y)| x + y).collect::<Vec<_>>()),
                None => argmax(&p),
            };
            Word { text: w, lang: labels[j].clone(), score: p[j] }
        })
        .collect())
}
