//! Word boundaries for scripts written without spaces: Thai, Lao, Khmer and Burmese.

use crate::error::Result;
use crate::manifest::pick;
use crate::runtime::{load, Precision};
use crate::text::{nfc, pieces_at_spaces};
use crate::Options;
use unicode_general_category::{get_general_category, GeneralCategory as G};

/// The segmented script's code points; the model only decides breaks between them (and next to punctuation).
fn script(lang: &str) -> &'static [(u32, u32)] {
    match lang {
        "tha_Thai" => &[(0x0E00, 0x0E7F)],
        "lao_Laoo" => &[(0x0E80, 0x0EFF)],
        "khm_Khmr" => &[(0x1780, 0x17FF), (0x19E0, 0x19FF)],
        "mya_Mymr" => &[(0x1000, 0x109F), (0xA9E0, 0xA9FF), (0xAA60, 0xAA7F)],
        _ => &[],
    }
}

/// Thai sentence-final particles split off the word before them; longest first.
fn particles(lang: &str) -> &'static [&'static str] {
    if lang == "tha_Thai" {
        &["นะครับ", "นะคะ", "หน่อย", "ครับ", "ค่ะ"]
    } else {
        &[]
    }
}

/// 's' the segmented script, 'm' a combining mark, 'w' another letter or digit, 'p' anything else.
fn kind(c: char, lang: &str) -> char {
    let o = c as u32;
    if script(lang).iter().any(|&(a, b)| a <= o && o <= b) {
        return 's';
    }
    match get_general_category(c) {
        G::NonspacingMark | G::SpacingMark | G::EnclosingMark => 'm',
        G::UppercaseLetter | G::LowercaseLetter | G::TitlecaseLetter | G::ModifierLetter | G::OtherLetter
        | G::DecimalNumber | G::LetterNumber | G::OtherNumber => 'w',
        _ => 'p',
    }
}

/// The model's break, overruled where the scripts decide (as the Python and JS libraries do).
fn brk(prev: char, c: char, model_says: bool, lang: &str) -> bool {
    let (a, b) = (kind(prev, lang), kind(c, lang));
    if b == 'm' || (a == 'w' && b == 'w') {
        return false;
    }
    if (a == 's' && b == 'w') || (a == 'w' && b == 's') {
        return true;
    }
    model_says
}

/// Lao, Khmer, Burmese: drop the spaces between two letters of the script, as in training; others stay breaks.
fn drop_spaces(text: &str, lang: &str) -> String {
    let c: Vec<char> = text.chars().collect();
    (0..c.len())
        .filter(|&k| !(c[k] == ' ' && k > 0 && k + 1 < c.len() && kind(c[k - 1], lang) == 's' && kind(c[k + 1], lang) == 's'))
        .map(|k| c[k])
        .collect()
}

fn split_particles(words: Vec<String>, lang: &str) -> Vec<String> {
    let parts = particles(lang);
    if parts.is_empty() {
        return words;
    }
    let mut out = Vec::with_capacity(words.len());
    for w in words {
        match parts.iter().find(|p| w.ends_with(*p) && w.chars().count() >= p.chars().count() + 2) {
            Some(p) => {
                out.push(w[..w.len() - p.len()].to_string());
                out.push((*p).to_string());
            }
            None => out.push(w),
        }
    }
    out
}

/// Split text into words. `lang`: "tha_Thai", "lao_Laoo", "khm_Khmr" or "mya_Mymr".
/// Thai keeps its spaces as word breaks; for the other scripts the spaces between two letters of the script are removed
/// first, as in training. A run of letters or digits in another script (`Ürümqi`, `1800`) stays one word, and Thai
/// sentence-final particles (`หน่อย`, `ครับ`, `ค่ะ`, `นะคะ`, `นะครับ`) are split off the word before them. Returns the
/// words in order; empty for blank text.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `lang` is not supported or the `region` model does not cover it;
/// [`crate::Error::Download`], [`crate::Error::Onnx`] or [`crate::Error::Io`] when the model cannot be fetched or run.
pub fn segment(text: &str, lang: &str) -> Result<Vec<String>> {
    segment_with(text, lang, &Options::default())
}

/// [`segment`] with options: `precision`, `region`, your own `model` and its `revision`.
///
/// # Errors
///
/// As [`segment`].
pub fn segment_with(text: &str, lang: &str, o: &Options) -> Result<Vec<String>> {
    let m = load(&pick("segment", lang, o.model.as_deref(), &o.revision(), o.region.as_deref())?, o.precision, "segment")?;
    let mut text = nfc(text);
    if lang != "tha_Thai" {
        text = drop_spaces(&text, lang);
    }
    if text.trim().is_empty() {
        return Ok(vec![]);
    }
    let tag = m.token(&format!("<|lang:{lang}|>"))?;
    let pieces = pieces_at_spaces(&text, m.length - 1);
    let seqs: Vec<Vec<i64>> = pieces.iter().map(|p| [vec![tag], m.chars(p)].concat()).collect();
    let mut words = vec![];
    for (p, heads) in pieces.iter().zip(m.run(&seqs)?) {
        let lg = &heads[0];
        let mut cur = String::new();
        for (k, c) in p.chars().enumerate() {
            if c == ' ' {
                if !cur.is_empty() {
                    words.push(std::mem::take(&mut cur));
                }
                continue;
            }
            if !cur.is_empty() && brk(cur.chars().last().unwrap_or(' '), c, lg.argmax(k + 1) == 1, lang) {
                words.push(std::mem::take(&mut cur));
            }
            cur.push(c);
        }
        if !cur.is_empty() {
            words.push(cur);
        }
    }
    let _ = Precision::Auto;
    Ok(split_particles(words, lang))
}
