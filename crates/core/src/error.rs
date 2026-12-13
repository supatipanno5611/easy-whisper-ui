use std::path::PathBuf;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("ffmpeg를 실행할 수 없습니다 ({path}): {source}")]
    FfmpegSpawn {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("ffmpeg 오류: {0}")]
    Ffmpeg(String),
    #[error("모델을 불러올 수 없습니다 ({path}): {message}")]
    ModelLoad { path: PathBuf, message: String },
    #[error("받아쓰기 오류: {0}")]
    Whisper(String),
    #[error("작업이 취소되었습니다")]
    Cancelled,
    #[error("녹음을 찾을 수 없습니다 (id {0})")]
    NotFound(i64),
    #[error("구간을 찾을 수 없습니다 (id {0})")]
    SegmentNotFound(i64),
    #[error("항목을 찾을 수 없습니다: {0}")]
    Missing(String),
    #[error("잘못된 입력: {0}")]
    Invalid(String),
    #[error("데이터베이스 오류: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("파일 오류: {0}")]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;
