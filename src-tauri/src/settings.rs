use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub model_path: PathBuf,
    /// 비워 두면 앱 옆이나 PATH에서 찾는다.
    pub ffmpeg_path: Option<PathBuf>,
    /// "auto", "ko", "en"
    pub language: String,
}

pub const DEFAULT_MODEL: &str = "ggml-large-v3-turbo-q5_0.bin";

impl Settings {
    fn file(data_dir: &Path) -> PathBuf {
        data_dir.join("settings.json")
    }

    pub fn load(data_dir: &Path) -> Self {
        std::fs::read(Self::file(data_dir))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_else(|| Self {
                model_path: data_dir.join("models").join(DEFAULT_MODEL),
                ffmpeg_path: None,
                language: "auto".into(),
            })
    }

    pub fn save(&self, data_dir: &Path) -> std::io::Result<()> {
        std::fs::write(Self::file(data_dir), serde_json::to_vec_pretty(self)?)
    }

    pub fn ffmpeg(&self) -> PathBuf {
        ewu_core::audio::find_ffmpeg(self.ffmpeg_path.as_deref())
    }
}
