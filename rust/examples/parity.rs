//! Prints one JSON line per case, for comparison with the Python package (scripts/parity in the SDK repo):
//!   cargo run --release --example parity < cases.jsonl
//! Each input line: {"task": "punct"|"segment"|"switch"|"suggest", "text": ..., "lang": ..., "langs": [...], "precision": ...}

use std::io::BufRead;

use yellowmist::{Precision, Size, SuggestOptions, SwitchOptions, TranslateOptions};

fn pairs(c: &serde_json::Value) -> Vec<(String, String)> {
    c["pairs"].as_array().map(|a| a.iter().map(|p| (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string())).collect()).unwrap_or_default()
}

fn memory(c: &serde_json::Value) -> yellowmist::Result<serde_json::Value> {
    yellowmist::unload();
    yellowmist::set_memory_limit(c["limit"].as_f64());
    let run = || -> yellowmist::Result<serde_json::Value> {
        for (a, b) in pairs(c) {
            yellowmist::translate_with("The weather is fine today.", &a, &b, &TranslateOptions { allow_opt_in: true, ..Default::default() })?;
        }
        if let Some(l) = c["mend"].as_str() {
            yellowmist::mend("Mo fe lo si oja", l)?;
        }
        if let Some(l) = c["punct"].as_str() {
            yellowmist::punct("bawo ni o se wa", l)?;
        }
        let seen: Vec<serde_json::Value> = yellowmist::loaded().iter().map(|m| serde_json::json!([m.task, m.model, m.mb])).collect();
        let (t, l) = (c["unload_task"].as_str(), c["unload_lang"].as_str());
        let n: i64 = if t.is_some() || l.is_some() { yellowmist::unload_where(t, l) as i64 } else { -1 };
        let left: Vec<serde_json::Value> = yellowmist::loaded().iter().map(|m| serde_json::json!([m.task, m.model])).collect();
        Ok(serde_json::json!([seen, n, left]))
    };
    let out = run();
    yellowmist::set_memory_limit(Some(512.0));
    yellowmist::unload();
    out
}

fn busy(c: &serde_json::Value) -> yellowmist::Result<serde_json::Value> {
    yellowmist::unload();
    yellowmist::set_memory_limit(Some(1.0));
    let text = c["text"].as_str().unwrap_or("").to_string();
    let ps = pairs(c);
    let outs: Vec<yellowmist::Result<String>> = std::thread::scope(|s| {
        let hs: Vec<_> = ps.iter().map(|(a, b)| { let t = &text; s.spawn(move || yellowmist::translate(t, a, b)) }).collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    yellowmist::set_memory_limit(Some(512.0));
    yellowmist::unload();
    Ok(serde_json::json!(outs.into_iter().collect::<yellowmist::Result<Vec<String>>>()?))
}

fn main() {
    for line in std::io::stdin().lock().lines() {
        let c: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
        let text = c["text"].as_str().unwrap_or("");
        let lang = c["lang"].as_str().unwrap_or("");
        let precision = match c["precision"].as_str() {
            Some("fp32") => Precision::Fp32,
            Some("int8") => Precision::Int8,
            _ => Precision::Auto,
        };
        let ign: Vec<String> = c["ignore"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
        let ign_ref: Vec<&str> = ign.iter().map(|s| s.as_str()).collect();
        if !ign.is_empty() {
            yellowmist::ignore(&ign_ref, Some(lang));
        }
        let kinds: Option<Vec<yellowmist::Kind>> = c["kinds"].as_array().map(|a| {
            a.iter()
                .filter_map(|x| match x.as_str() {
                    Some("spelling") => Some(yellowmist::Kind::Spelling),
                    Some("context") => Some(yellowmist::Kind::Context),
                    Some("accents") => Some(yellowmist::Kind::Accents),
                    _ => None,
                })
                .collect()
        });
        // code points <-> byte offsets
        let cp2b = |t: &str, n: usize| t.char_indices().nth(n).map_or(t.len(), |(i, _)| i);
        let b2cp = |t: &str, i: usize| t[..i].chars().count();
        let fixes = |t: &str, fs: Vec<yellowmist::Fix>| {
            serde_json::json!(fs.iter().map(|f| serde_json::json!([b2cp(t, f.start), b2cp(t, f.end), f.before, f.after, f.kind.as_str()])).collect::<Vec<_>>())
        };
        let out = match c["task"].as_str().unwrap_or("") {
            "check" => {
                let range = c["range"].as_array().map(|r| (cp2b(text, r[0].as_u64().unwrap() as usize), cp2b(text, r[1].as_u64().unwrap() as usize)));
                let o = yellowmist::MendOptions { precision, kinds: kinds.clone(), ..Default::default() };
                yellowmist::check_with(text, lang, &o, range).map(|fs| fixes(text, fs))
            }
            "apply_check" => yellowmist::check_with(text, lang, &yellowmist::MendOptions { precision, ..Default::default() }, None)
                .map(|fs| serde_json::json!(yellowmist::apply(text, &fs))),
            "translate" => {
                let o = TranslateOptions {
                    precision,
                    size: match c["size"].as_str() { Some("mini") => Size::Mini, Some("standard") => Size::Standard, _ => Size::Auto },
                    pivot: c["pivot"].as_bool().unwrap_or(true),
                    allow_opt_in: c["allow_opt_in"].as_bool().unwrap_or(false),
                    ..Default::default()
                };
                yellowmist::translate_with(text, c["from"].as_str().unwrap_or(""), c["to"].as_str().unwrap_or(""), &o).map(|s| serde_json::json!(s))
            }
            "memory" => memory(&c),
            "busy" => busy(&c),
            "punct" => yellowmist::punct_with(text, lang, &yellowmist::Options { precision, ..Default::default() }).map(|s| serde_json::json!(s)),
            "segment" => yellowmist::segment_with(text, lang, &yellowmist::Options { precision, ..Default::default() }).map(|s| serde_json::json!(s)),
            "switch" => {
                let langs = c["langs"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect());
                yellowmist::switch_with(text, &SwitchOptions { langs, precision, ..Default::default() })
                    .map(|w| serde_json::json!(w.iter().map(|w| serde_json::json!([w.text, w.lang, (w.score * 1e4).round() / 1e4])).collect::<Vec<_>>()))
            }
            "suggest" => yellowmist::suggest_with(text, lang, &SuggestOptions { precision, ..Default::default() })
                .map(|s| serde_json::json!([s.text, s.source, (s.score * 1e4).round() / 1e4])),
            "mend" => {
                let o = yellowmist::MendOptions { precision, restore: c["restore"].as_bool().unwrap_or(true), eagerness: c["eagerness"].as_f64(), kinds: kinds.clone(), ..Default::default() };
                yellowmist::mend_with(text, lang, &o).map(|r| serde_json::json!([r.text, r.suggestion, r.mode]))
            }
            "flag" => yellowmist::flag_with(text, lang, &yellowmist::MendOptions { precision, ..Default::default() })
                .map(|v| serde_json::json!(v.iter().map(|(w, b)| serde_json::json!([w, b])).collect::<Vec<_>>())),
            t => Err(yellowmist::Error::YellowMist(format!("unknown task {t}"))),
        };
        if !ign.is_empty() {
            yellowmist::unignore(&ign_ref, Some(lang));
        }
        let out = match out {
            Ok(v) => serde_json::json!({"ok": v}),
            Err(e) => serde_json::json!({"error": e.to_string()}),
        };
        println!("{}", serde_json::json!({"case": c, "out": out}));
    }
}
