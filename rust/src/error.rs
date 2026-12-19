use thiserror::Error;

/// Every error the crate returns.
#[derive(Debug, Error)]
pub enum Error {
    /// A wrong language, region, task or translation pair, or an option out of range (the message says what is
    /// available or allowed).
    #[error("{0}")]
    YellowMist(String),
    /// A model file could not be downloaded: the file ("repo/path"), and the reason (with a hint when offline).
    #[error("download failed for {0}: {1}")]
    Download(String, String),
    /// ONNX Runtime could not load or run a model.
    #[error("onnx runtime: {0}")]
    Onnx(#[from] ort::Error),
    /// The Glide tokenizer could not be loaded or could not encode the text.
    #[error("tokenizer: {0}")]
    Tokenizer(String),
    /// A file could not be read (e.g. a local model folder without the file).
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    /// A model's JSON file could not be parsed.
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
}

/// `Result` with this crate's [`enum@Error`].
pub type Result<T> = std::result::Result<T, Error>;

pub(crate) fn err<T>(msg: impl Into<String>) -> Result<T> {
    Err(Error::YellowMist(msg.into()))
}
