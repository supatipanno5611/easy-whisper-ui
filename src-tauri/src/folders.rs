//! 녹음 폴더: 설정에 적은 폴더들(하위 폴더 포함)을 지켜보다가 새 녹음 파일을 알아서 넣는다.
//!
//! - 원본 폴더는 건드리지 않는다 (이름 바꾸기·옮기기·지우기 없음). 앱은 받아쓰면서 따로 소리 사본을 만든다.
//! - 동기화 중이라 아직 커지고 있는 파일은 두 번 연달아 크기와 수정 시각이 같고,
//!   마지막으로 바뀐 지 조금 지났을 때 넣는다.
//! - 앱에서 지운 녹음은 다시 넣지 않는다 (`folders.json` 에 내용 해시를 적어 둔다).

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use ewu_core::pipeline;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::App;

type CmdResult<T> = Result<T, String>;

/// 지켜볼 녹음 파일 형식. mp4 는 대개 동영상(메신저로 받은 영상 등)이라 넣지 않는다.
/// ("녹음 파일 고르기"로 직접 고르면 mp4 도 넣을 수 있다.)
const AUDIO_EXTENSIONS: [&str; 10] = [
    "m4a", "mp3", "wav", "amr", "aac", "ogg", "opus", "flac", "3gp", "wma",
];
/// 평소에 폴더를 다시 훑는 간격
const SCAN_EVERY: Duration = Duration::from_secs(15);
/// 크기가 멈췄는지 다시 볼 때의 간격
const RECHECK_EVERY: Duration = Duration::from_secs(3);
/// 마지막으로 바뀐 뒤 이만큼 지나야 다 받은 파일로 본다
const SETTLE: Duration = Duration::from_secs(5);
/// 하위 폴더를 내려가는 깊이
const MAX_DEPTH: usize = 8;

/// 설정이 바뀌면 바로 다시 훑게 한다.
static KICK: AtomicBool = AtomicBool::new(false);

pub fn kick() {
    KICK.store(true, Ordering::Relaxed);
}

// ---------- 지운 녹음 기억 ----------

#[derive(Default, Serialize, Deserialize)]
struct Dismissed {
    hashes: HashSet<String>,
}

fn dismissed_file(data_dir: &Path) -> PathBuf {
    data_dir.join("folders.json")
}

fn load_dismissed(data_dir: &Path) -> Dismissed {
    std::fs::read(dismissed_file(data_dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// 앱에서 지운 녹음: 녹음 폴더에 원본이 남아 있어도 다시 넣지 않는다.
pub fn dismiss(data_dir: &Path, hash: &str) {
    let mut dismissed = load_dismissed(data_dir);
    if dismissed.hashes.insert(hash.to_string()) {
        if let Ok(bytes) = serde_json::to_vec(&dismissed) {
            let _ = std::fs::write(dismissed_file(data_dir), bytes);
        }
    }
}

// ---------- 폴더 훑기 ----------

fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| AUDIO_EXTENSIONS.iter().any(|a| a.eq_ignore_ascii_case(e)))
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Stamp {
    size: u64,
    modified: Option<SystemTime>,
}

fn walk(dir: &Path, depth: usize, out: &mut Vec<(PathBuf, Stamp)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') || name == "System Volume Information" || name == "$RECYCLE.BIN" {
            continue;
        }
        let path = entry.path();
        if kind.is_dir() {
            if depth < MAX_DEPTH {
                walk(&path, depth + 1, out);
            }
        } else if kind.is_file() && is_audio(&path) {
            // 동기화 앱이 받는 중에 쓰는 임시 파일 이름은 확장자가 달라 여기서 걸러진다.
            if let Ok(meta) = entry.metadata() {
                out.push((
                    path,
                    Stamp {
                        size: meta.len(),
                        modified: meta.modified().ok(),
                    },
                ));
            }
        }
    }
}

/// 녹음 폴더의 녹음 파일 가운데 최근에 바뀐 것부터 `limit` 개 (파일 이름 규칙 미리보기용).
pub fn newest_audio(folders: &[PathBuf], limit: usize) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for folder in folders {
        walk(folder, 0, &mut files);
    }
    files.sort_by(|a, b| b.1.modified.cmp(&a.1.modified));
    files.into_iter().take(limit).map(|(path, _)| path).collect()
}

/// 한 번 훑는 동안의 기억 (앱이 켜져 있는 동안만)
#[derive(Default)]
struct Memory {
    /// 지난번에 본 크기·시각
    last_seen: HashMap<PathBuf, Stamp>,
    /// 이미 따져 본 파일 (넣었거나, 이미 있거나, 넣지 못한 것): 같은 모양이면 다시 해시하지 않는다
    handled: HashMap<PathBuf, Stamp>,
}

/// 폴더들을 한 번 훑어 다 받은 새 녹음을 넣는다. 돌려주는 값: (넣은 수, 아직 받는 중인 파일이 있는지)
fn scan_once(handle: &AppHandle, app: &App, memory: &mut Memory) -> (usize, bool) {
    let (folders, ffmpeg, rules) = {
        let settings = app.settings.lock().unwrap();
        (settings.watch_folders.clone(), settings.ffmpeg(), settings.rule_set())
    };
    if folders.is_empty() {
        return (0, false);
    }
    let Ok(library) = app.db.lock().unwrap().recordings() else {
        return (0, false);
    };
    let known_paths: HashSet<PathBuf> = library.iter().map(|r| PathBuf::from(&r.source_path)).collect();
    let mut known_hashes: HashSet<String> = library.iter().map(|r| r.hash.clone()).collect();
    known_hashes.extend(load_dismissed(&app.data_dir).hashes);

    let mut files = Vec::new();
    for folder in &folders {
        walk(folder, 0, &mut files);
    }
    let now = SystemTime::now();
    let (mut added, mut waiting) = (0, false);
    for (path, stamp) in files {
        if known_paths.contains(&path) || memory.handled.get(&path) == Some(&stamp) {
            continue;
        }
        // 지난번과 모양이 같고, 마지막으로 바뀐 지 조금 지났을 때만 다 받은 것으로 본다
        let steady = memory.last_seen.insert(path.clone(), stamp) == Some(stamp);
        let settled = stamp
            .modified
            .and_then(|m| now.duration_since(m).ok())
            .is_none_or(|age| age >= SETTLE);
        if !(steady && settled) {
            waiting = true;
            continue;
        }
        memory.handled.insert(path.clone(), stamp);
        let Ok(hash) = pipeline::hash_file(&path) else {
            continue;
        };
        if known_hashes.contains(&hash) {
            continue;
        }
        let registered = pipeline::register_file(&app.db.lock().unwrap(), &ffmpeg, &path, &rules);
        match registered {
            Ok((id, true)) => {
                added += 1;
                known_hashes.insert(hash);
                let _ = handle.emit("recording-changed", id);
            }
            Ok((_, false)) => {}
            Err(e) => {
                let _ = handle.emit(
                    "folder-add-failed",
                    json!({ "path": path, "error": e.to_string() }),
                );
            }
        }
    }
    (added, waiting)
}

/// 녹음 폴더를 지켜보는 스레드를 띄운다.
pub fn watch(handle: AppHandle) {
    std::thread::Builder::new()
        .name("folders".into())
        .spawn(move || {
            let mut memory = Memory::default();
            let mut wait = Duration::ZERO;
            loop {
                // 기다리는 동안에도 설정이 바뀌면 바로 훑는다
                let mut slept = Duration::ZERO;
                while slept < wait && !KICK.swap(false, Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(500));
                    slept += Duration::from_millis(500);
                }
                let Some(app) = handle.try_state::<App>() else {
                    wait = Duration::from_secs(1);
                    continue;
                };
                let (added, waiting) = scan_once(&handle, &app, &mut memory);
                if added > 0 {
                    app.worker.wake();
                    let _ = handle.emit("folder-recordings-added", json!({ "count": added }));
                }
                wait = if waiting { RECHECK_EVERY } else { SCAN_EVERY };
            }
        })
        .expect("녹음 폴더 감시 스레드를 만들 수 없습니다");
}

// ---------- 명령 ----------

#[derive(Serialize)]
pub struct FolderStatus {
    path: PathBuf,
    exists: bool,
    /// 이 폴더에서 온 녹음 수
    recordings: usize,
}

/// 녹음 폴더마다 있는지, 몇 개를 넣었는지.
#[tauri::command(async)]
pub fn folder_status(app: State<App>) -> CmdResult<Vec<FolderStatus>> {
    let folders = app.settings.lock().unwrap().watch_folders.clone();
    let library = app.db.lock().unwrap().recordings().map_err(|e| e.to_string())?;
    Ok(folders
        .into_iter()
        .map(|path| FolderStatus {
            exists: path.is_dir(),
            recordings: library
                .iter()
                .filter(|r| Path::new(&r.source_path).starts_with(&path))
                .count(),
            path,
        })
        .collect())
}

/// 녹음 폴더를 바로 다시 훑게 한다.
#[tauri::command]
pub fn scan_folders_now() {
    kick();
}

/// 원본 파일이 아직 그 자리에 있는지.
#[tauri::command(async)]
pub fn source_exists(path: String) -> bool {
    Path::new(&path).is_file()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn watches_phone_audio_but_not_video() {
        for name in ["a.m4a", "b.AMR", "c.mp3", "d.3gp", "e.wav"] {
            assert!(is_audio(Path::new(name)), "{name}");
        }
        for name in ["clip.mp4", "clip.MP4", "note.txt", "noext"] {
            assert!(!is_audio(Path::new(name)), "{name}");
        }
    }
}
