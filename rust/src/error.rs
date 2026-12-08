use thiserror::Error;

#[derive(Debug, Error)]
pub enum Error {
    /// A wrong language, region or task (the message says what is available).
    #[error("{0}")]
    YellowMist(String),
    #[error("download failed for {0}: {1}")]
    Download(String, String),
    #[error("onnx runtime: {0}")]
    Onnx(#[from] ort::Error),
    #[error("tokenizer: {0}")]
    Tokenizer(String),
    #[error("io: {0}")]
    Io(#[from] std::io::Error),
    #[error("json: {0}")]
    Json(#[from] serde_json::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

pub(crate) fn err<T>(msg: impl Into<String>) -> Result<T> {
    Err(Error::YellowMist(msg.into()))
}
