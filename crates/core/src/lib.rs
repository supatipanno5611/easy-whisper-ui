//! easy-whisper-ui의 핵심 로직. GUI와 명령줄 도구가 함께 쓴다.

pub mod audio;
pub mod db;
pub mod error;
pub mod export;
pub mod filename;
pub mod pipeline;
pub mod snapshot;
pub mod speaker;
pub mod transcribe;

pub use error::{Error, Result};
