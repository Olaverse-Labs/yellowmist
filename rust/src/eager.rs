//! One knob for how often suggestions appear: `eagerness`, 0-1. 0.5 keeps each language's calibrated settings;
//! higher shows more (confidence bars scaled down to a quarter at 1, shorter suggestions allowed), lower shows fewer.

use serde_json::{Map, Value};

use crate::error::{err, Result};

/// Multiplier for confidence bars: 4 at 0, 1 at 0.5, 0.25 at 1.
pub fn factor(e: f64) -> Result<f64> {
    if !(0.0..=1.0).contains(&e) {
        return err("eagerness must be between 0 and 1");
    }
    Ok(4f64.powf(1.0 - 2.0 * e))
}

fn prob(x: f64, f: f64) -> f64 {
    (x * f).clamp(0.005, 0.99)
}

/// Python's round(): halves go to the even neighbour.
fn round_half_even(x: f64) -> f64 {
    let r = x.round();
    if (x - x.trunc()).abs() == 0.5 && r % 2.0 != 0.0 { r - x.signum() } else { r }
}

/// Shortest suggestion shown: up to 2 characters shorter at 1 (never below 2), up to 2 longer at 0.
pub fn min_chars(mc: i64, e: f64) -> i64 {
    (mc - round_half_even((e - 0.5) * 4.0) as i64).max(2)
}

pub fn glide_settings(s: &Map<String, Value>, e: f64) -> Result<Map<String, Value>> {
    let f = factor(e)?;
    let mut s = s.clone();
    for k in ["glide_cutoff", "bigram_cutoff"] {
        if let Some(v) = s.get(k).and_then(|v| v.as_f64()) {
            s.insert(k.into(), prob(v, f).into());
        }
    }
    let mc = s.get("min_chars").and_then(|v| v.as_i64()).unwrap_or(4);
    s.insert("min_chars".into(), min_chars(mc, e).into());
    Ok(s)
}
