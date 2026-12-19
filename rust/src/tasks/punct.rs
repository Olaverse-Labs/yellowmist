//! Punctuation and capitals for lowercased, unpunctuated text, written in each language's own marks.

use std::collections::HashMap;

use crate::error::Result;
use crate::hub::fetch_json;
use crate::manifest::pick;
use crate::runtime::load;
use crate::text::{nfc, p_default, pieces_at_spaces, punct_class, split_ws, DROP};
use crate::Options;

const CLASSES: [&str; 5] = ["none", "period", "comma", "question", "exclaim"];

fn glyphs(meta: &serde_json::Value, lang: &str) -> HashMap<u8, String> {
    let mut g: HashMap<u8, String> = (1..=4).map(|k| (k, p_default(k).to_string())).collect();
    if let Some(m) = meta["glyphs"][lang].as_object() {
        for (k, v) in m {
            let idx = k.parse::<u8>().ok().or_else(|| CLASSES.iter().position(|c| c == k).map(|i| i as u8));
            if let (Some(i), Some(v)) = (idx, v.as_str()) {
                g.insert(i, v.to_string());
            }
        }
    }
    g
}

/// Each word comes out lowercase, Capitalised or ALL CAPS, never "HELLo": per-character predictions can disagree
/// inside a word. ALL CAPS needs every letter predicted upper; otherwise the first letter decides.
fn word_case(p: &[char], up: &[bool]) -> Vec<bool> {
    let mut out = up.to_vec();
    let (mut i, n) = (0, p.len());
    while i < n {
        if p[i] == ' ' || p[i] == '-' {
            i += 1;
            continue;
        }
        let mut j = i;
        while j < n && p[j] != ' ' && p[j] != '-' {
            j += 1;
        }
        let letters: Vec<usize> = (i..j).filter(|&k| p[k].is_alphabetic()).collect();
        if !letters.is_empty() {
            let allup = letters.len() > 1 && letters.iter().all(|&k| up[k]);
            for &k in &letters {
                out[k] = allup || (k == letters[0] && up[k]);
            }
        }
        i = j;
    }
    out
}

/// Put back punctuation and capitals. `lang` is a FLORES-style label such as "yor_Latn" or "hin_Deva".
/// Existing punctuation is removed and the text lowercased first, so the output is the model's own. Returns the
/// text with punctuation and capitals in the language's own marks, or "" when nothing is left.
///
/// # Errors
///
/// [`crate::Error::YellowMist`] when `lang` is not supported or the `region` model does not cover it;
/// [`crate::Error::Download`], [`crate::Error::Onnx`] or [`crate::Error::Io`] when the model cannot be fetched or run.
pub fn punct(text: &str, lang: &str) -> Result<String> {
    punct_with(text, lang, &Options::default())
}

/// [`punct`] with options: `precision`, `region`, your own `model` and its `revision`.
///
/// # Errors
///
/// As [`punct`].
pub fn punct_with(text: &str, lang: &str, o: &Options) -> Result<String> {
    let m = load(&pick("punct", lang, o.model.as_deref(), &o.revision(), o.region.as_deref())?, o.precision, "punct")?;
    let s: String = nfc(text).chars().filter(|c| punct_class(*c, lang).is_none() && !DROP.contains(c)).collect();
    let s = split_ws(&s.to_lowercase()).join(" ");
    if s.is_empty() {
        return Ok(String::new());
    }
    let meta = fetch_json(&m.reference, "punct.json")?;
    let glyph = glyphs(&meta, lang);
    let cased = meta["cased"].as_array().map(|a| a.iter().any(|x| x.as_str() == Some(lang))).unwrap_or(false);
    let pieces = pieces_at_spaces(&s, m.length - 1);
    let tag = m.token(&format!("<|lang:{lang}|>"))?;
    let seqs: Vec<Vec<i64>> = pieces.iter().map(|p| [vec![tag], m.chars(p)].concat()).collect();
    let mut done = vec![];
    for (p, heads) in pieces.iter().zip(m.run(&seqs)?) {
        let (pp, pc) = (&heads[0], &heads[1]);
        let chars: Vec<char> = p.chars().collect();
        let up = if cased {
            word_case(&chars, &(0..chars.len()).map(|k| pc.argmax(k + 1) == 1).collect::<Vec<_>>())
        } else {
            vec![false; chars.len()]
        };
        let mut buf = String::new();
        for (k, ch) in chars.iter().enumerate() {
            if up[k] {
                buf.extend(ch.to_uppercase());
            } else {
                buf.push(*ch);
            }
            let cls = pp.argmax(k + 1) as u8;
            if cls != 0 {
                buf.push_str(&glyph[&cls]);
            }
        }
        done.push(buf);
    }
    Ok(done.join(" "))
}
