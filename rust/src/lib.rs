//! # yellowmist
//!
//! Tiny on-device text models for hundreds of languages, run with ONNX Runtime: next-word and phrase suggestions
//! (Glide), punctuation and capitals (Punct), the language of every word in mixed text (Switch) and word boundaries
//! for Thai, Lao, Khmer and Burmese (Segment), and translation with Helsinki-NLP OPUS-MT models ([`translate`]). Models download once from the Hugging Face Hub, at the revision this
//! crate pins, and run on the device afterwards. The same models and settings as the Python and JavaScript packages.
//!
//! ```no_run
//! let s = yellowmist::suggest("I will see you at the", "eng_Latn")?;
//! let p = yellowmist::punct("how are you doing today i hope all is well", "eng_Latn")?;
//! let w = yellowmist::switch_langs("I dey come, abeg wait small", &["pcm_Latn", "eng_Latn"])?;
//! let t = yellowmist::segment("สวัสดีครับวันนี้อากาศดี", "tha_Thai")?;
//! let f = yellowmist::translate("Good morning, how are you?", "eng_Latn", "fra_Latn")?;
//! # Ok::<(), yellowmist::Error>(())
//! ```
//!
//! Autocorrect with tone marks and accents (Mend): [`mend()`] and [`flag`].
//!
//! Languages use FLORES-style labels ("yor_Latn", "hin_Deva"); see [`languages`].

mod eager;
mod error;
mod hub;
pub mod pool;
pub mod manifest;
pub mod mend;
mod runtime;
/// The task modules; their public functions are re-exported at the crate root.
pub mod tasks;
pub mod text;

pub use error::{Error, Result};
pub use manifest::{languages, prefer, preferences, ModelRef};
pub use runtime::Precision;
pub use pool::{loaded, memory_limit, set_memory_limit, LoadedModel};
pub use tasks::glide::{suggest, suggest_settings, suggest_with, SuggestOptions, Suggestion};
pub use mend::{Kind, MendResult};
pub use tasks::mend::{apply, check, check_with, flag, flag_with, ignore, ignored, mend, mend_with, unignore, Fix, MendOptions};
pub use tasks::punct::{punct, punct_with};
pub use tasks::segment::{segment, segment_with};
pub use manifest::{opt_in_default, translate_pairs, translate_sizes};
pub use tasks::translate::{translate, translate_with, Size, TranslateOptions};
pub use tasks::switch::{switch, switch_langs, switch_with, SwitchOptions, Word};

/// Options for [`punct_with`] and [`segment_with`]. `Options::default()` gives the built-in model for the language.
#[derive(Debug, Clone, Default)]
pub struct Options {
    /// Which ONNX file to run (default: the model's recommended one).
    pub precision: Precision,
    /// A region code (e.g. "WA") instead of the language's default (see [`prefer`]).
    pub region: Option<String>,
    /// Your own model for this call: a Hub repo id or a local folder.
    pub model: Option<String>,
    /// Hub revision (branch, tag or commit) of `model`; default "main".
    pub revision: Option<String>,
}

impl Options {
    pub(crate) fn revision(&self) -> String {
        self.revision.clone().unwrap_or_else(|| "main".into())
    }
}

/// Free every loaded model (each is freed once no call is still using it; they load again on the next call).
/// Returns how many. See [`unload_where`], [`loaded`] and [`set_memory_limit`].
pub fn unload() -> usize {
    pool::unload_where(None, None)
}

/// Free one task's models (`task`: e.g. "translate"), or the ones serving a language (`lang`: e.g. "hau_Latn"), or
/// both; `(None, None)` frees every one. Returns how many were freed. Never fails.
pub fn unload_where(task: Option<&str>, lang: Option<&str>) -> usize {
    pool::unload_where(task, lang)
}

/// The crate version.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
