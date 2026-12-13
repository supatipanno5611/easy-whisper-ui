use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Settings {
    pub model_path: PathBuf,
    /// 비워 두면 앱 옆이나 PATH에서 찾는다.
    pub ffmpeg_path: Option<PathBuf>,
    /// "auto", "ko", "en"
    pub language: String,
    /// 전원이 연결되어 있을 때만 받아쓴다.
    #[serde(default)]
    pub power_only: bool,
    /// 대기열을 다 처리하면 Windows 알림을 띄운다.
    #[serde(default = "yes")]
    pub notify_on_done: bool,
    /// SD 카드에서 녹음을 찾을 폴더 이름(대소문자 무시). `Recordings/Call`처럼 경로도 된다.
    #[serde(default = "default_sd_folders")]
    pub sd_folders: Vec<String>,
}

pub const DEFAULT_MODEL: &str = "ggml-large-v3-turbo-q5_0.bin";

fn yes() -> bool {
    true
}

fn default_sd_folders() -> Vec<String> {
    vec!["Call".into(), "Recordings".into()]
}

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
                power_only: false,
                notify_on_done: true,
                sd_folders: default_sd_folders(),
            })
    }

    pub fn save(&self, data_dir: &Path) -> std::io::Result<()> {
        std::fs::write(Self::file(data_dir), serde_json::to_vec_pretty(self)?)
    }

    pub fn ffmpeg(&self) -> PathBuf {
        ewu_core::audio::find_ffmpeg(self.ffmpeg_path.as_deref())
    }
}
