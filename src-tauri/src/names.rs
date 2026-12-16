//! 파일 이름 규칙: 설정 화면의 미리보기와 "이미 넣은 녹음에도 다시 적용하기".
//!
//! 규칙을 고르고 읽는 일은 `ewu_core::filename` 이 한다. 미리보기도 같은 Rust 정규식으로
//! 돌려야 화면에서 본 결과와 실제로 넣을 때의 결과가 같다.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use chrono::NaiveDateTime;
use ewu_core::filename::{self, Rule, RuleSet};
use ewu_core::{audio, pipeline};
use serde::Serialize;
use tauri::State;

use crate::{App, folders};

type CmdResult<T> = Result<T, String>;

/// 미리보기에 쓰는 파일 수
const SAMPLES: usize = 30;

#[derive(Serialize)]
pub struct FilenameRules {
    /// 지금 쓰는 규칙
    rules: Vec<Rule>,
    /// 앱에 들어 있는 기본 규칙 (지운 것을 되살릴 때)
    builtins: Vec<Rule>,
}

#[tauri::command]
pub fn filename_rules(app: State<App>) -> FilenameRules {
    FilenameRules {
        rules: app.settings.lock().unwrap().rules(),
        builtins: filename::builtins(),
    }
}

/// 정규식을 규칙으로 쓸 수 없으면 그 까닭.
#[tauri::command]
pub fn check_filename_rule(regex: String) -> Option<String> {
    filename::check(&regex).err()
}

#[derive(Serialize)]
pub struct PreviewRow {
    file: String,
    /// `YYYY-MM-DD HH:MM`
    when: Option<String>,
    contact: Option<String>,
    /// 읽는 데 쓴 규칙의 이름
    rule: Option<String>,
    builtin: bool,
    /// 함께 맞았지만 고르지 않은 규칙들
    others: Vec<String>,
    /// rule | embedded(파일에 적힌 녹음 시각) | modified(파일을 고친 시각) | none
    source: &'static str,
}

#[derive(Serialize)]
pub struct Preview {
    rows: Vec<PreviewRow>,
    /// 파일을 어디서 가져왔는지: folders(녹음 폴더) | library(넣어 둔 녹음)
    from: &'static str,
}

/// 파일에 적힌 녹음 시각은 ffmpeg 로 열어야 알 수 있어, 한 번 읽은 것은 기억해 둔다.
fn embedded_time(ffmpeg: &Path, path: &Path) -> Option<NaiveDateTime> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Option<NaiveDateTime>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if let Some(hit) = cache.lock().unwrap().get(path) {
        return *hit;
    }
    let created = audio::probe(ffmpeg, path).ok().and_then(|p| p.created);
    cache.lock().unwrap().insert(path.to_path_buf(), created);
    created
}

fn minutes(t: NaiveDateTime) -> String {
    t.format("%Y-%m-%d %H:%M").to_string()
}

/// 주어진 규칙으로 녹음 폴더의 파일(없으면 넣어 둔 녹음)을 읽어 본다. 저장하지는 않는다.
#[tauri::command(async)]
pub fn preview_filename_rules(app: State<App>, rules: Vec<Rule>) -> CmdResult<Preview> {
    let (folders, ffmpeg) = {
        let settings = app.settings.lock().unwrap();
        (settings.watch_folders.clone(), settings.ffmpeg())
    };
    let mut paths = folders::newest_audio(&folders, SAMPLES);
    let from = if paths.is_empty() {
        let library = app.db.lock().unwrap().recordings().map_err(|e| e.to_string())?;
        paths = library.into_iter().take(SAMPLES).map(|r| PathBuf::from(r.source_path)).collect();
        "library"
    } else {
        "folders"
    };
    let set = RuleSet::new(&filename::resolve(&rules));
    let rows = paths
        .iter()
        .map(|path| {
            let file = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let parsed = set.parse(&file);
            let (when, source) = match parsed.recorded_at {
                Some(t) => (Some(t), "rule"),
                None => match embedded_time(&ffmpeg, path) {
                    Some(t) => (Some(t), "embedded"),
                    None => match pipeline::file_modified(path) {
                        Some(t) => (Some(t), "modified"),
                        None => (None, "none"),
                    },
                },
            };
            PreviewRow {
                file,
                when: when.map(minutes),
                contact: parsed.contact,
                rule: parsed.rule,
                builtin: parsed.builtin,
                others: parsed.others,
                source,
            }
        })
        .collect();
    Ok(Preview { rows, from })
}

/// 지금 규칙으로 이미 넣은 녹음의 사람 이름과 녹음 시각을 다시 읽는다.
/// 맞는 규칙이 없는 녹음은 그대로 둔다. 바뀐 녹음 수를 돌려준다.
#[tauri::command(async)]
pub fn reapply_filename_rules(app: State<App>) -> CmdResult<usize> {
    let set = app.settings.lock().unwrap().rule_set();
    let db = app.db.lock().unwrap();
    let mut changed = 0;
    for rec in db.recordings().map_err(|e| e.to_string())? {
        let parsed = set.parse(&rec.file_name);
        let Some(at) = parsed.recorded_at else {
            continue;
        };
        let at = at.format("%Y-%m-%d %H:%M:%S").to_string();
        if db
            .set_name_and_time(rec.id, parsed.contact.as_deref(), &at)
            .map_err(|e| e.to_string())?
        {
            changed += 1;
        }
    }
    drop(db);
    crate::transcripts::kick();
    Ok(changed)
}
