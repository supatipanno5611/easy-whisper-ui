use std::path::{Path, PathBuf};

use ewu_core::filename::{self, Rule, RuleSet};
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
    /// 녹음 폴더: 이 폴더들(하위 폴더 포함)에 생기는 녹음을 알아서 넣는다.
    #[serde(default)]
    pub watch_folders: Vec<PathBuf>,
    /// 받아쓴 글 폴더: 받아쓰기가 끝난 녹음을 이 폴더에 텍스트 파일로 써 둔다. 비워 두면 쓰지 않는다.
    #[serde(default)]
    pub transcript_folder: Option<PathBuf>,
    /// 파일 이름 규칙. 한 번도 고치지 않았으면(None) 기본 규칙을 모두 쓴다.
    #[serde(default)]
    pub filename_rules: Option<Vec<Rule>>,
    /// 켤 때 GitHub에 최신 버전 번호를 물어 새 버전이 있으면 알린다.
    #[serde(default = "yes")]
    pub check_updates: bool,
}

pub const DEFAULT_MODEL: &str = "ggml-large-v3-turbo-q5_0.bin";

fn yes() -> bool {
    true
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
                watch_folders: Vec::new(),
                transcript_folder: None,
                filename_rules: None,
                check_updates: true,
            })
    }

    pub fn save(&self, data_dir: &Path) -> std::io::Result<()> {
        std::fs::write(Self::file(data_dir), serde_json::to_vec_pretty(self)?)
    }

    /// 지금 쓰는 파일 이름 규칙 (기본 규칙은 앱에 든 정규식으로).
    pub fn rules(&self) -> Vec<Rule> {
        match &self.filename_rules {
            Some(saved) => filename::resolve(saved),
            None => filename::builtins(),
        }
    }

    pub fn rule_set(&self) -> RuleSet {
        RuleSet::new(&self.rules())
    }

    pub fn ffmpeg(&self) -> PathBuf {
        ewu_core::audio::find_ffmpeg(self.ffmpeg_path.as_deref())
    }
}
