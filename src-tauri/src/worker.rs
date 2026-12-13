//! 받아쓰기 전용 스레드. 대기 중인 녹음을 한 번에 하나씩 처리한다.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Arc;

use ewu_core::db::Db;
use ewu_core::pipeline::{self, Event, Options};
use ewu_core::transcribe::Transcriber;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};

const NONE: i64 = -1;

pub struct Worker {
    wake: Sender<()>,
    cancel: Arc<AtomicBool>,
    current: Arc<AtomicI64>,
}

impl Worker {
    pub fn spawn(handle: AppHandle, data_dir: PathBuf) -> Self {
        let (wake, rx) = mpsc::channel();
        let cancel = Arc::new(AtomicBool::new(false));
        let current = Arc::new(AtomicI64::new(NONE));
        let (c, cur) = (cancel.clone(), current.clone());
        std::thread::Builder::new()
            .name("transcribe".into())
            .spawn(move || run(handle, data_dir, rx, c, cur))
            .expect("받아쓰기 스레드를 만들 수 없습니다");
        Self {
            wake,
            cancel,
            current,
        }
    }

    /// 대기열을 다시 확인하게 한다.
    pub fn wake(&self) {
        let _ = self.wake.send(());
    }

    pub fn cancel_current(&self) {
        if self.current().is_some() {
            self.cancel.store(true, Ordering::Relaxed);
        }
    }

    pub fn current(&self) -> Option<i64> {
        match self.current.load(Ordering::Relaxed) {
            NONE => None,
            id => Some(id),
        }
    }
}

fn run(
    handle: AppHandle,
    data_dir: PathBuf,
    rx: Receiver<()>,
    cancel: Arc<AtomicBool>,
    current: Arc<AtomicI64>,
) {
    let mut db = match Db::open(&crate::App::db_path(&data_dir)) {
        Ok(db) => db,
        Err(e) => {
            let _ = handle.emit("worker-error", e.to_string());
            return;
        }
    };
    // 불러온 모델은 경로가 바뀌지 않는 한 계속 쓴다.
    let mut loaded: Option<(PathBuf, Transcriber)> = None;

    while rx.recv().is_ok() {
        // 쌓인 신호는 한 번으로 친다.
        while rx.try_recv().is_ok() {}

        loop {
            let id = match db.next_pending() {
                Ok(Some(id)) => id,
                Ok(None) => break,
                Err(e) => {
                    let _ = handle.emit("worker-error", e.to_string());
                    break;
                }
            };
            let settings = handle.state::<crate::App>().settings.lock().unwrap().clone();

            if loaded.as_ref().map(|(p, _)| p) != Some(&settings.model_path) {
                loaded = None; // 이전 모델의 메모리를 먼저 돌려준다.
                match Transcriber::load(&settings.model_path, None) {
                    Ok(t) => loaded = Some((settings.model_path.clone(), t)),
                    Err(e) => {
                        // 녹음 탓이 아니므로 대기 상태로 두고, 설정이 바뀌면 다시 시도한다.
                        let _ = handle.emit("worker-error", e.to_string());
                        break;
                    }
                }
            }
            let transcriber = &loaded.as_ref().unwrap().1;

            let opts = Options {
                ffmpeg: settings.ffmpeg(),
                archive_dir: Some(crate::App::audio_dir(&data_dir)),
                language: settings.language.clone(),
            };
            cancel.store(false, Ordering::Relaxed);
            current.store(id, Ordering::Relaxed);
            let _ = handle.emit("recording-changed", id);

            let emitter = handle.clone();
            let result = pipeline::process(&mut db, transcriber, id, &opts, &cancel, &mut |event| {
                let _ = match event {
                    Event::Encoding => emitter.emit("recording-changed", id),
                    Event::Segments(segments) => emitter.emit(
                        "segments",
                        json!({ "recording_id": id, "segments": segments }),
                    ),
                    Event::Progress { done_ms, total_ms } => emitter.emit(
                        "progress",
                        json!({ "recording_id": id, "done_ms": done_ms, "total_ms": total_ms }),
                    ),
                };
            });

            current.store(NONE, Ordering::Relaxed);
            let _ = handle.emit("recording-changed", id);
            // 실패했다면 그 내용은 녹음에 기록되어 있다. 다음 녹음으로 넘어간다.
            let _ = result;
        }
    }
}
