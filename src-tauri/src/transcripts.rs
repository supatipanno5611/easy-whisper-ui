//! 받아쓴 글 폴더: 받아쓰기가 끝난 통화를 설정한 폴더에 텍스트 파일로 써 둔다.
//!
//! - 앱 → 폴더 한쪽으로만 쓴다. 폴더의 파일을 고쳐도 앱으로 읽어 오지 않는다.
//! - 앱에서 글을 고치면(고치기·화자·사전·찾아 바꾸기) 그 파일을 다시 쓴다.
//! - 앱에서 녹음을 지워도 이미 쓴 파일은 남긴다.
//! - 폴더를 새로 정하면, 그때 이미 받아쓴 통화는 묻고 나서(`transcripts_backfill`) 쓴다.
//! - 어떤 통화를 어떤 파일 이름으로, 어떤 내용으로 썼는지는 `transcripts.json` 에 적어 둔다.

use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ewu_core::db::Recording;
use ewu_core::export::{Format, render};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::App;

type CmdResult<T> = Result<T, String>;

static KICK: AtomicBool = AtomicBool::new(false);
/// 감시 스레드와 명령이 동시에 쓰지 않게 한다.
static SYNC: Mutex<()> = Mutex::new(());

/// 글이 바뀌었을 수 있다: 곧 폴더를 맞춘다.
pub fn kick() {
    KICK.store(true, Ordering::Relaxed);
}

#[derive(Default, Serialize, Deserialize)]
struct State_ {
    /// 아래 기록이 가리키는 폴더. 설정의 폴더와 다르면 새로 정한 것이다.
    folder: Option<PathBuf>,
    /// 통화 id → 쓴 파일
    files: HashMap<i64, Written>,
    /// 폴더를 정할 때 이미 받아쓴 통화: 사용자가 넣자고 하기 전에는 쓰지 않는다.
    held: HashSet<i64>,
}

#[derive(Clone, Serialize, Deserialize)]
struct Written {
    name: String,
    digest: u64,
}

fn state_file(data_dir: &Path) -> PathBuf {
    data_dir.join("transcripts.json")
}

fn load(data_dir: &Path) -> State_ {
    std::fs::read(state_file(data_dir))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn store(data_dir: &Path, state: &State_) {
    if let Ok(bytes) = serde_json::to_vec(state) {
        let _ = std::fs::write(state_file(data_dir), bytes);
    }
}

/// 파일 이름에 못 쓰는 글자를 바꾼다.
fn clean(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if "\\/:*?\"<>|".contains(c) || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.').trim();
    if trimmed.is_empty() {
        "통화".into()
    } else {
        trimmed.into()
    }
}

fn display_name(rec: &Recording) -> String {
    rec.contact
        .clone()
        .filter(|c| !c.trim().is_empty())
        .unwrap_or_else(|| {
            Path::new(&rec.file_name)
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| format!("통화 {}", rec.id))
        })
}

/// `2024-12-14 14.31 김민수` (통화 시각을 모르면 이름만)
fn base_name(rec: &Recording) -> String {
    let name = display_name(rec);
    let when = rec
        .recorded_at
        .as_deref()
        .filter(|t| t.len() >= 16)
        .map(|t| format!("{} {}.{} ", &t[..10], &t[11..13], &t[14..16]))
        .unwrap_or_default();
    clean(&format!("{when}{name}"))
}

fn length(ms: i64) -> String {
    let s = ms.max(0) / 1000;
    if s >= 3600 {
        format!("{}시간 {}분", s / 3600, s / 60 % 60)
    } else if s >= 60 {
        format!("{}분 {}초", s / 60, s % 60)
    } else {
        format!("{s}초")
    }
}

/// 맨 위 한 줄에 누구와 언제 얼마나 통화했는지, 그 아래 `[mm:ss] 나: …`
fn document(rec: &Recording, body: &str) -> String {
    let mut head = vec![format!("{} 통화", display_name(rec))];
    if let Some(t) = rec.recorded_at.as_deref().filter(|t| t.len() >= 16) {
        head.push(t[..16].to_string());
    }
    head.push(length(rec.duration_ms));
    // 메모장에서도 줄이 바뀌어 보이게 CRLF 로 쓴다
    format!("{}\n\n{}", head.join(" · "), body).replace('\n', "\r\n")
}

fn digest(text: &str) -> u64 {
    let mut h = DefaultHasher::new();
    text.hash(&mut h);
    h.finish()
}

/// 다른 통화가 이미 쓰는 이름이면 ` (2)` 를 붙인다.
fn free_name(base: &str, id: i64, state: &State_) -> String {
    let taken: HashSet<&str> = state
        .files
        .iter()
        .filter(|(other, _)| **other != id)
        .map(|(_, w)| w.name.as_str())
        .collect();
    let mut n = 1;
    loop {
        let name = if n == 1 {
            format!("{base}.txt")
        } else {
            format!("{base} ({n}).txt")
        };
        if !taken.contains(name.as_str()) {
            return name;
        }
        n += 1;
    }
}

pub struct Outcome {
    pub written: usize,
    pub error: Option<String>,
}

/// 설정의 폴더와 받아쓴 통화를 맞춘다.
fn sync(app: &App) -> Outcome {
    let _guard = SYNC.lock().unwrap();
    let folder = app.settings.lock().unwrap().transcript_folder.clone();
    let mut state = load(&app.data_dir);
    let mut changed = false;
    let mut outcome = Outcome {
        written: 0,
        error: None,
    };

    let recordings = match app.db.lock().unwrap().recordings() {
        Ok(r) => r,
        Err(e) => {
            outcome.error = Some(e.to_string());
            return outcome;
        }
    };
    let done: Vec<&Recording> = recordings.iter().filter(|r| r.status == "done").collect();

    // 폴더를 새로 정했거나 뺐다: 예전 기록은 버리고, 이미 받아쓴 통화는 물어볼 때까지 둔다.
    if state.folder != folder {
        state = State_ {
            held: if folder.is_some() {
                done.iter().map(|r| r.id).collect()
            } else {
                HashSet::new()
            },
            folder: folder.clone(),
            files: HashMap::new(),
        };
        changed = true;
    }
    let Some(folder) = folder else {
        if changed {
            store(&app.data_dir, &state);
        }
        return outcome;
    };

    // 앱에서 지운 통화: 파일은 남기고 기록만 지운다.
    let alive: HashSet<i64> = recordings.iter().map(|r| r.id).collect();
    let before = (state.files.len(), state.held.len());
    state.files.retain(|id, _| alive.contains(id));
    state.held.retain(|id| alive.contains(id));
    changed |= before != (state.files.len(), state.held.len());

    if !folder.is_dir() {
        outcome.error = Some(format!(
            "받아쓴 글 폴더를 찾을 수 없어요: {}",
            folder.display()
        ));
        if changed {
            store(&app.data_dir, &state);
        }
        return outcome;
    }

    for rec in done {
        if state.held.contains(&rec.id) {
            continue;
        }
        let segments = match app.db.lock().unwrap().segments(rec.id) {
            Ok(s) => s,
            Err(e) => {
                outcome.error = Some(e.to_string());
                continue;
            }
        };
        let text = document(rec, &render(&segments, Format::Timestamped));
        let sum = digest(&text);
        let base = base_name(rec);
        let old = state.files.get(&rec.id).cloned();
        // 이름(앞부분)이 그대로고 내용도 같고 파일도 있으면 그대로 둔다
        if let Some(w) = &old {
            let same_base =
                w.name == format!("{base}.txt") || w.name.starts_with(&format!("{base} ("));
            if same_base && w.digest == sum && folder.join(&w.name).is_file() {
                continue;
            }
        }
        let name = match &old {
            Some(w)
                if w.name == format!("{base}.txt") || w.name.starts_with(&format!("{base} (")) =>
            {
                w.name.clone()
            }
            _ => free_name(&base, rec.id, &state),
        };
        match std::fs::write(folder.join(&name), text.as_bytes()) {
            Ok(()) => {
                if let Some(w) = old.filter(|w| w.name != name) {
                    let _ = std::fs::remove_file(folder.join(w.name));
                }
                state.files.insert(rec.id, Written { name, digest: sum });
                outcome.written += 1;
                changed = true;
            }
            Err(e) => outcome.error = Some(format!("받아쓴 글을 쓰지 못했어요: {e}")),
        }
    }
    if changed {
        store(&app.data_dir, &state);
    }
    outcome
}

/// 글이 바뀔 때(kick)와 켤 때 폴더를 맞춘다.
pub fn watch(handle: AppHandle) {
    kick();
    std::thread::Builder::new()
        .name("transcripts".into())
        .spawn(move || {
            let mut last_error: Option<String> = None;
            loop {
                while !KICK.swap(false, Ordering::Relaxed) {
                    std::thread::sleep(Duration::from_millis(700));
                }
                let Some(app) = handle.try_state::<App>() else {
                    kick();
                    continue;
                };
                let outcome = sync(&app);
                // 같은 오류를 계속 알리지 않는다
                if outcome.error != last_error {
                    if let Some(e) = &outcome.error {
                        let _ = handle.emit("transcripts-failed", e);
                    }
                    last_error = outcome.error;
                }
            }
        })
        .expect("받아쓴 글 폴더 스레드를 만들 수 없습니다");
}

// ---------- 명령 ----------

/// 폴더를 정했을 때 이미 받아쓴 통화 가운데 아직 쓰지 않은 수
#[tauri::command(async)]
pub fn transcripts_held(app: State<App>) -> usize {
    sync(&app);
    load(&app.data_dir).held.len()
}

/// 이미 받아쓴 통화도 폴더에 쓴다. 쓴 수를 돌려준다.
#[tauri::command(async)]
pub fn transcripts_backfill(app: State<App>) -> CmdResult<usize> {
    {
        let _guard = SYNC.lock().unwrap();
        let mut state = load(&app.data_dir);
        state.held.clear();
        store(&app.data_dir, &state);
    }
    let outcome = sync(&app);
    match outcome.error {
        Some(e) if outcome.written == 0 => Err(e),
        _ => Ok(outcome.written),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(contact: Option<&str>, at: Option<&str>) -> Recording {
        Recording {
            id: 1,
            hash: String::new(),
            source_path: String::new(),
            file_name: "통화 녹음 김민수_241214_143100.m4a".into(),
            contact: contact.map(Into::into),
            recorded_at: at.map(Into::into),
            duration_ms: 75_000,
            audio_path: None,
            status: "done".into(),
            progress_ms: 0,
            language: None,
            error: None,
        }
    }

    #[test]
    fn file_name_starts_with_the_call_time() {
        assert_eq!(
            base_name(&rec(Some("김민수"), Some("2024-12-14 14:31:00"))),
            "2024-12-14 14.31 김민수"
        );
        assert_eq!(
            base_name(&rec(None, None)),
            "통화 녹음 김민수_241214_143100"
        );
        assert_eq!(base_name(&rec(Some("A/B: C?"), None)), "A_B_ C_");
    }

    #[test]
    fn document_has_a_header_and_crlf() {
        let text = document(
            &rec(Some("김민수"), Some("2024-12-14 14:31:00")),
            "[00:00] 나: 여보세요\n",
        );
        assert_eq!(
            text,
            "김민수 통화 · 2024-12-14 14:31 · 1분 15초\r\n\r\n[00:00] 나: 여보세요\r\n"
        );
    }
}
