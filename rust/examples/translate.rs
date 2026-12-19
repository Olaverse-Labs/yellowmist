//! The translate parity cases through the Rust crate (proof of concept):
//!   YELLOWMIST_MANIFEST=man.json cargo run --release --example translate < cases.jsonl
//! Each input line: {"text": ..., "from": ..., "to": ..., "punct": true|false (absent = auto), "precision": ...,
//!                   "size": "mini"|"standard", "pivot": false, "allow_opt_in": true, "model_local": "/path"}

use std::io::BufRead;

use yellowmist::{Precision, Size, TranslateOptions};

fn main() {
    let t0 = std::time::Instant::now();
    for line in std::io::stdin().lock().lines() {
        let c: serde_json::Value = serde_json::from_str(&line.unwrap()).unwrap();
        let o = TranslateOptions {
            punct: c["punct"].as_bool(),
            precision: match c["precision"].as_str() {
                Some("fp32") => Precision::Fp32,
                Some("int8") => Precision::Int8,
                _ => Precision::Auto,
            },
            size: match c["size"].as_str() {
                Some("mini") => Size::Mini,
                Some("standard") => Size::Standard,
                _ => Size::Auto,
            },
            pivot: c["pivot"].as_bool().unwrap_or(true),
            allow_opt_in: c["allow_opt_in"].as_bool().unwrap_or(false),
            model: c["model_local"].as_str().map(String::from),
            ..Default::default()
        };
        let out = yellowmist::translate_with(c["text"].as_str().unwrap_or(""), c["from"].as_str().unwrap_or(""), c["to"].as_str().unwrap_or(""), &o)
            .unwrap_or_else(|e| format!("ERROR {e}"));
        println!("{}", serde_json::json!({ "out": out }));
    }
    eprintln!("TIME rust {:.1}s for all cases (models load included)", t0.elapsed().as_secs_f64());
}
