//! Text helpers shared by the tasks: normalisation, script detection and cutting text into model-sized pieces.
//! Lengths are in characters (Unicode code points), as in the Python package.

use unicode_normalization::UnicodeNormalization;
use unicode_script::UnicodeScript;

/// Every mark the Punct models know, per class (1 full stop, 2 comma, 3 question, 4 exclamation).
/// ";" is a question mark in Greek (see `punct_class`).
pub const P_ALL: &[(char, u8)] = &[
    ('.', 1), ('।', 1), ('॥', 1), ('።', 1), ('۔', 1), ('։', 1), ('။', 1), ('។', 1), ('៕', 1), ('།', 1),
    (',', 2), ('،', 2), ('፣', 2), ('၊', 2), ('؛', 2), (';', 2), (':', 2), ('፤', 2), ('፥', 2),
    ('?', 3), ('؟', 3), ('፧', 3), ('!', 4),
];
pub const DROP: &[char] = &['¿', '¡'];

pub fn p_default(class: u8) -> &'static str {
    match class {
        1 => ".",
        2 => ",",
        3 => "?",
        _ => "!",
    }
}

/// The punctuation class of `c` for `lang`, if it is a mark the models know.
pub fn punct_class(c: char, lang: &str) -> Option<u8> {
    if c == ';' && lang.ends_with("_Grek") {
        return Some(3);
    }
    P_ALL.iter().find(|(m, _)| *m == c).map(|(_, k)| *k)
}

pub fn nfc(text: &str) -> String {
    text.nfc().collect()
}

pub fn char_len(s: &str) -> usize {
    s.chars().count()
}

/// The first `n` characters.
pub fn take_chars(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

/// Everything after the first `n` characters.
pub fn skip_chars(s: &str, n: usize) -> String {
    s.chars().skip(n).collect()
}

/// Cut text into pieces of at most `limit` characters, at spaces where possible.
pub fn pieces_at_spaces(text: &str, limit: usize) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    let mut cur = String::new();
    for w in text.split(' ') {
        let mut w = w.to_string();
        while char_len(&w) > limit {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            out.push(take_chars(&w, limit));
            w = skip_chars(&w, limit);
        }
        if !cur.is_empty() && char_len(&cur) + 1 + char_len(&w) > limit {
            out.push(std::mem::replace(&mut cur, w));
        } else if cur.is_empty() {
            cur = w;
        } else {
            cur = format!("{cur} {w}");
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// Exactly `pieces_at_spaces(&tokens.join(" "), limit)`, each piece with the index of each token it holds (-1 for a
/// piece of a token longer than `limit`, which is never changed).
pub fn pieces_with_tokens(tokens: &[String], limit: usize) -> Vec<(String, Vec<i64>)> {
    let mut out = vec![];
    let mut cur = String::new();
    let mut idx: Vec<i64> = vec![];
    for (i, word) in tokens.iter().enumerate() {
        let mut w = word.clone();
        let whole = char_len(&w) <= limit;
        while char_len(&w) > limit {
            if !cur.is_empty() {
                out.push((std::mem::take(&mut cur), std::mem::take(&mut idx)));
            }
            out.push((take_chars(&w, limit), vec![-1]));
            w = skip_chars(&w, limit);
        }
        let t = if whole { i as i64 } else { -1 };
        if !cur.is_empty() && char_len(&cur) + 1 + char_len(&w) > limit {
            out.push((std::mem::replace(&mut cur, w), std::mem::replace(&mut idx, vec![t])));
        } else if !cur.is_empty() {
            cur = format!("{cur} {w}");
            idx.push(t);
        } else {
            cur = w;
            idx = vec![t];
        }
    }
    if !cur.is_empty() {
        out.push((cur, idx));
    }
    out
}

/// Group whole words so that each group joined by spaces fits in `limit` characters (a longer word is cut).
pub fn word_groups(words: &[String], limit: usize) -> Vec<Vec<String>> {
    let mut groups = vec![];
    let mut cur: Vec<String> = vec![];
    let mut n = 0usize;
    for w in words {
        let w = take_chars(w, limit);
        let wl = char_len(&w);
        if !cur.is_empty() && n + 1 + wl > limit {
            groups.push(std::mem::take(&mut cur));
            n = 0;
        }
        n += wl + usize::from(!cur.is_empty());
        cur.push(w);
    }
    if !cur.is_empty() {
        groups.push(cur);
    }
    groups
}

/// Unicode script of the text -> the region that covers it (Latin needs languages or a region).
pub fn script_region(script: &str) -> Option<&'static str> {
    Some(match script {
        "ARABIC" => "AR",
        "DEVANAGARI" | "BENGALI" | "GUJARATI" | "GURMUKHI" | "ORIYA" => "INN",
        "TAMIL" | "TELUGU" | "KANNADA" | "MALAYALAM" | "SINHALA" => "INS",
        "CYRILLIC" => "CY",
        "ETHIOPIC" => "ET",
        "GREEK" | "HEBREW" | "GEORGIAN" | "ARMENIAN" | "THAANA" | "SYRIAC" | "TIFINAGH" | "NKO" => "OA",
        "THAI" | "LAO" | "KHMER" | "MYANMAR" | "TIBETAN" => "SEA",
        _ => return None,
    })
}

/// The most common script among the letters of `text`, upper case (e.g. "LATIN", "ARABIC").
pub fn main_script(text: &str) -> Option<String> {
    let mut counts: Vec<(String, usize)> = vec![];
    for c in text.chars().filter(|c| c.is_alphabetic()) {
        let s = c.script().full_name().to_uppercase().replace(' ', "_");
        match counts.iter_mut().find(|(k, _)| *k == s) {
            Some((_, n)) => *n += 1,
            None => counts.push((s, 1)),
        }
    }
    // the first script to reach the top count wins, as Python's max over an insertion-ordered dict
    let best = counts.iter().map(|(_, n)| *n).max()?;
    counts.into_iter().find(|(_, n)| *n == best).map(|(s, _)| s)
}

/// Python's `str.split()`: runs of whitespace, no empty pieces.
pub fn split_ws(s: &str) -> Vec<String> {
    s.split_whitespace().map(String::from).collect()
}
