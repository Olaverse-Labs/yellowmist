//! Optional marks, for every script at once: a port of the Python package's yellowmist/mend/marks.py.
//!
//! A grapheme here is one base code point followed by its combining marks (NFD for Latin, Greek, Cyrillic; as written
//! for Arabic-type scripts, whose marks are separate code points). fold(g) is the grapheme as typed without the right
//! keyboard (optional marks removed, substitutable letters mapped: ẹ́→e, ɛ→e); label(g) is what puts it back.

use unicode_normalization::char::canonical_combining_class;
use unicode_normalization::UnicodeNormalization;

pub const NONE: &str = "|";

fn substitute(c: char) -> Option<char> {
    Some(match c {
        'ɓ' => 'b', 'Ɓ' => 'B', 'ɗ' => 'd', 'Ɗ' => 'D', 'ƙ' => 'k', 'Ƙ' => 'K', 'ƴ' => 'y', 'Ƴ' => 'Y',
        'ɛ' => 'e', 'Ɛ' => 'E', 'ɔ' => 'o', 'Ɔ' => 'O', 'ŋ' => 'n', 'Ŋ' => 'N', 'ɖ' => 'd', 'Ɖ' => 'D',
        'ƒ' => 'f', 'Ƒ' => 'F', 'ɣ' => 'g', 'Ɣ' => 'G', 'ʋ' => 'v', 'Ʋ' => 'V', 'ɲ' => 'n', 'Ɲ' => 'N',
        'ł' => 'l', 'Ł' => 'L', 'ı' => 'i', 'ø' => 'o', 'Ø' => 'O', 'đ' => 'd', 'Đ' => 'D', 'ŧ' => 't', 'ŀ' => 'l',
        _ => return None,
    })
}

/// Marks that are spelling, never optional, per script.
fn spelling_mark(c: char, script: &str) -> bool {
    match script {
        "Cyrl" => c == '\u{306}',
        "Arab" => matches!(c, '\u{654}' | '\u{655}' | '\u{653}'),
        _ => false,
    }
}

pub fn separate_marks(script: &str) -> bool {
    matches!(script, "Arab" | "Hebr" | "Syrc" | "Thaa")
}

/// Scripts where restoration applies at all; others pass through unchanged.
pub fn restores(script: &str) -> bool {
    matches!(script, "Latn" | "Cyrl" | "Grek") || separate_marks(script)
}

pub fn combining(c: char) -> bool {
    canonical_combining_class(c) != 0
}

pub fn nfc(s: &str) -> String {
    s.nfc().collect()
}

pub fn nfd(s: &str) -> String {
    s.nfd().collect()
}

/// Split into base + following combining marks.
pub fn graphemes(text: &str, script: &str) -> Vec<String> {
    let t = if separate_marks(script) { nfc(text) } else { nfd(text) };
    let mut out: Vec<String> = vec![];
    for ch in t.chars() {
        let join = combining(ch) && out.last().and_then(|g| g.chars().next()).map_or(false, |f| !combining(f));
        if join {
            out.last_mut().unwrap().push(ch);
        } else {
            out.push(ch.to_string());
        }
    }
    out
}

/// -> (folded base, letter substitution or "", optional marks)
pub fn split(g: &str, script: &str) -> (String, String, String) {
    let mut it = g.chars();
    let mut base = it.next().unwrap_or(' ');
    let marks: Vec<char> = it.collect();
    let spelling: String = marks.iter().filter(|m| spelling_mark(**m, script)).collect();
    let optional: String = marks.iter().filter(|m| !spelling_mark(**m, script)).collect();
    let mut sub = String::new();
    if let Some(s) = substitute(base) {
        sub.push(base);
        base = s;
    }
    (nfc(&format!("{base}{spelling}")), sub, optional)
}

pub fn fold(g: &str, script: &str) -> String {
    split(g, script).0
}

pub fn apply(folded: &str, lab: &str) -> String {
    if lab == NONE {
        return folded.to_string();
    }
    let (sub, marks) = lab.split_once('|').unwrap_or((lab, ""));
    let mut folded = folded.to_string();
    if !sub.is_empty() {
        let d = nfd(&folded);
        folded = format!("{sub}{}", d.chars().skip(1).collect::<String>());
    }
    nfc(&format!("{}{marks}", nfd(&folded)))
}

pub fn fold_text(text: &str, script: &str) -> String {
    if !restores(script) {
        return nfc(text);
    }
    graphemes(text, script).iter().map(|g| fold(g, script)).collect()
}

/// -> (folded graphemes, labels), aligned 1:1.
pub fn pairs(text: &str, script: &str) -> (Vec<String>, Vec<String>) {
    if !restores(script) {
        let gs: Vec<String> = nfc(text).chars().map(|c| c.to_string()).collect();
        let n = gs.len();
        return (gs, vec![NONE.to_string(); n]);
    }
    let mut f = vec![];
    let mut l = vec![];
    for g in graphemes(text, script) {
        let (a, sub, opt) = split(&g, script);
        f.push(a);
        l.push(format!("{sub}|{opt}"));
    }
    (f, l)
}
