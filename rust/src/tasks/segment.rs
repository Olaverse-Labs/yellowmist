//! Word boundaries for scripts written without spaces: Thai, Lao, Khmer and Burmese.

use crate::error::Result;
use crate::manifest::pick;
use crate::runtime::{load, Precision};
use crate::text::{nfc, pieces_at_spaces};
use crate::Options;

/// Split text into words. `lang`: "tha_Thai", "lao_Laoo", "khm_Khmr" or "mya_Mymr".
/// Thai keeps its spaces as word breaks; for the other scripts spaces are removed first, as in training. Returns the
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
        text = text.replace(' ', "");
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
            if !cur.is_empty() && lg.argmax(k + 1) == 1 {
                words.push(std::mem::take(&mut cur));
            }
            cur.push(c);
        }
        if !cur.is_empty() {
            words.push(cur);
        }
    }
    let _ = Precision::Auto;
    Ok(words)
}
