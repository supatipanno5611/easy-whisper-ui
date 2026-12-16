//! 받아쓰기 전용 스레드. 대기 중인 녹음을 한 번에 하나씩 처리한다.
//!
//! 처리 순서와 모델별 처리 속도는 core DB가 아니라 앱 자료 폴더의 `jobs.json`에 둔다.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ewu_core::db::{Db, Recording};
use ewu_core::pipeline::{self, CHUNK_MS, Event, Options};
use ewu_core::transcribe::Transcriber;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::settings::Settings;

const NONE: i64 = -1;
/// 전원 상태를 확인하는 간격.
const POWER_POLL: Duration = Duration::from_secs(3);

// ---------- 저장해 두는 값 ----------

#[derive(Default, Serialize, Deserialize)]
struct Store {
    /// 대기 순서. 여기 없는 녹음은 뒤에 등록 순으로 붙는다.
    #[serde(default)]
    order: Vec<i64>,
    /// 모델 파일 이름 → 실시간 대비 처리 배수
    #[serde(default)]
    speeds: HashMap<String, f64>,
}

impl Store {
    fn file(data_dir: &Path) -> PathBuf {
        data_dir.join("jobs.json")
    }

    fn load(data_dir: &Path) -> Self {
        std::fs::read(Self::file(data_dir))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn save(&self, data_dir: &Path) -> std::io::Result<()> {
        std::fs::write(Self::file(data_dir), serde_json::to_vec_pretty(self)?)
    }

    fn move_to_front(&mut self, id: i64) {
        self.order.retain(|&other| other != id);
        self.order.insert(0, id);
    }
}

fn model_key(model: &Path) -> String {
    model
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// 대기 중인 녹음을 처리할 순서대로 늘어놓는다.
/// 저장된 순서가 먼저이고, 나머지는 하다 만 것 → 등록 순이다.
fn pending_order<'a>(recordings: &'a [Recording], order: &[i64]) -> Vec<&'a Recording> {
    let mut pending: Vec<&Recording> = recordings
        .iter()
        .filter(|r| r.status == "queued" || r.status == "running")
        .collect();
    pending.sort_by_key(|r| {
        (
            order.iter().position(|&id| id == r.id).unwrap_or(usize::MAX),
            r.status != "running",
            r.id,
        )
    });
    pending
}

// ---------- 전원 ----------

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct PowerStatus {
    /// 전원 어댑터가 연결되어 있는지. 알 수 없으면 true.
    pub on_ac: bool,
    pub has_battery: bool,
    pub battery_percent: Option<u8>,
}

#[cfg(windows)]
pub fn power_status() -> PowerStatus {
    use windows_sys::Win32::System::Power::{GetSystemPowerStatus, SYSTEM_POWER_STATUS};
    let mut s: SYSTEM_POWER_STATUS = unsafe { std::mem::zeroed() };
    // SAFETY: 살아 있는 구조체의 포인터를 넘긴다.
    if unsafe { GetSystemPowerStatus(&mut s) } == 0 {
        return PowerStatus {
            on_ac: true,
            has_battery: false,
            battery_percent: None,
        };
    }
    PowerStatus {
        on_ac: s.ACLineStatus != 0,
        has_battery: s.BatteryFlag != 255 && s.BatteryFlag & 128 == 0,
        battery_percent: (s.BatteryLifePercent <= 100).then_some(s.BatteryLifePercent),
    }
}

#[cfg(not(windows))]
pub fn power_status() -> PowerStatus {
    PowerStatus {
        on_ac: true,
        has_battery: false,
        battery_percent: None,
    }
}

/// 살아 있는 동안 컴퓨터가 절전으로 들어가지 않게 한다. 만든 스레드에서 놓아야 한다.
pub struct KeepAwake;

impl KeepAwake {
    pub fn new() -> Self {
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Power::{
                ES_CONTINUOUS, ES_SYSTEM_REQUIRED, SetThreadExecutionState,
            };
            // SAFETY: 플래그만 넘기는 호출이다.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
        }
        Self
    }
}

impl Drop for KeepAwake {
    fn drop(&mut self) {
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Power::{ES_CONTINUOUS, SetThreadExecutionState};
            // SAFETY: 플래그만 넘기는 호출이다.
            unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
        }
    }
}

// ---------- 밖에서 쓰는 손잡이 ----------

#[derive(Debug, Clone, Serialize)]
pub struct Benchmark {
    /// 실시간 대비 처리 배수. 2.0이면 1분짜리를 30초에 받아쓴다.
    pub speed: f64,
    /// 1시간 통화를 받아쓰는 데 걸릴 예상 시간
    pub hour_ms: i64,
    pub sample_ms: i64,
    pub elapsed_ms: i64,
    /// 모델을 불러오는 데 걸린 시간 (이미 불러와 있었으면 0)
    pub load_ms: i64,
    pub model_path: PathBuf,
}

struct BenchmarkJob {
    model: PathBuf,
    samples: Vec<f32>,
    language: String,
    /// 실제 말소리라면 잰 속도를 남은 시간 추정에도 쓴다.
    remember: bool,
    reply: Sender<Result<Benchmark, String>>,
}

enum Msg {
    Wake,
    Benchmark(BenchmarkJob),
}

#[derive(Debug, Clone, Serialize)]
pub struct Queue {
    /// 지금 받아쓰는 녹음
    pub current: Option<i64>,
    /// 처리할 순서대로. 지금 받아쓰는 녹음이 있으면 맨 앞.
    pub ids: Vec<i64>,
    /// 배터리라서 기다리는 중
    pub waiting_power: bool,
}

struct Shared {
    data_dir: PathBuf,
    cancel: Arc<AtomicBool>,
    /// 속도 재기를 멈추게 한다 (취소 단추나 시간 제한)
    bench_cancel: Arc<AtomicBool>,
    current: AtomicI64,
    /// 받아쓰는 중에 지우라고 한 녹음: 멈추는 대로 받아쓰기 스레드가 지운다.
    delete_after: AtomicI64,
    user_stop: AtomicBool,
    power_stop: AtomicBool,
    waiting_power: AtomicBool,
    store: Mutex<Store>,
}

impl Shared {
    fn current(&self) -> Option<i64> {
        match self.current.load(Ordering::Relaxed) {
            NONE => None,
            id => Some(id),
        }
    }

    fn update_store(&self, change: impl FnOnce(&mut Store)) -> std::io::Result<()> {
        let mut store = self.store.lock().unwrap();
        change(&mut store);
        store.save(&self.data_dir)
    }

    fn emit_state(&self, handle: &AppHandle) {
        let _ = handle.emit(
            "worker-state",
            json!({
                "current": self.current(),
                "waiting_power": self.waiting_power.load(Ordering::Relaxed),
            }),
        );
    }
}

pub struct Worker {
    tx: Sender<Msg>,
    shared: Arc<Shared>,
}

impl Worker {
    pub fn spawn(handle: AppHandle, data_dir: PathBuf) -> Self {
        if let Err(e) = handle.plugin(tauri_plugin_notification::init()) {
            eprintln!("알림을 쓸 수 없습니다: {e}");
        }
        let (tx, rx) = mpsc::channel();
        let shared = Arc::new(Shared {
            store: Mutex::new(Store::load(&data_dir)),
            data_dir,
            cancel: Arc::new(AtomicBool::new(false)),
            bench_cancel: Arc::new(AtomicBool::new(false)),
            current: AtomicI64::new(NONE),
            delete_after: AtomicI64::new(NONE),
            user_stop: AtomicBool::new(false),
            power_stop: AtomicBool::new(false),
            waiting_power: AtomicBool::new(false),
        });

        let (h, s) = (handle.clone(), shared.clone());
        std::thread::Builder::new()
            .name("transcribe".into())
            .spawn(move || run(h, s, rx))
            .expect("받아쓰기 스레드를 만들 수 없습니다");

        crate::folders::watch(handle.clone());
        crate::transcripts::watch(handle.clone());

        let (s, wake) = (shared.clone(), tx.clone());
        std::thread::Builder::new()
            .name("power".into())
            .spawn(move || watch_power(handle, s, wake))
            .expect("전원 감시 스레드를 만들 수 없습니다");

        Self { tx, shared }
    }

    /// 대기열을 다시 확인하게 한다.
    pub fn wake(&self) {
        let _ = self.tx.send(Msg::Wake);
    }

    /// 돌고 있는 속도 재기를 멈춘다. 돌고 있지 않으면 아무 일도 없다.
    pub fn cancel_benchmark(&self) {
        self.shared.bench_cancel.store(true, Ordering::Relaxed);
    }

    pub fn cancel_current(&self) {
        if self.current().is_some() {
            self.shared.user_stop.store(true, Ordering::Relaxed);
            self.shared.cancel.store(true, Ordering::Relaxed);
        }
    }

    pub fn current(&self) -> Option<i64> {
        self.shared.current()
    }

    /// 받아쓰는 중인 녹음을 멈추고, 멈추는 대로 지우게 한다.
    /// whisper 는 하던 조각을 끝내야 멈추므로 기다리지 않고 돌아온다.
    /// 그 사이 받아쓰기가 이미 끝났으면 false: 부르는 쪽이 바로 지운다.
    pub fn delete_when_stopped(&self, id: i64) -> bool {
        if self.current() != Some(id) {
            return false;
        }
        self.shared.delete_after.store(id, Ordering::SeqCst);
        self.cancel_current();
        if self.current() == Some(id) {
            return true;
        }
        // 그 사이 끝났다: 스레드가 가져가지 않았으면 되돌리고 부르는 쪽에 맡긴다
        self.shared
            .delete_after
            .compare_exchange(id, NONE, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
    }

    /// 지우기를 기다리는 녹음 (목록에서 숨긴다)
    pub fn pending_delete(&self) -> Option<i64> {
        match self.shared.delete_after.load(Ordering::SeqCst) {
            NONE => None,
            id => Some(id),
        }
    }

    pub fn queue(&self, recordings: &[Recording]) -> Queue {
        let current = self.current();
        let order = self.shared.store.lock().unwrap().order.clone();
        let mut ids: Vec<i64> = pending_order(recordings, &order)
            .iter()
            .map(|r| r.id)
            .collect();
        if let Some(id) = current {
            ids.retain(|&other| other != id);
            ids.insert(0, id);
        }
        Queue {
            current,
            ids,
            waiting_power: self.shared.waiting_power.load(Ordering::Relaxed),
        }
    }

    pub fn set_order(&self, ids: Vec<i64>) -> std::io::Result<()> {
        let mut order = Vec::with_capacity(ids.len());
        for id in ids {
            if !order.contains(&id) {
                order.push(id);
            }
        }
        self.shared.update_store(|store| store.order = order)
    }

    pub fn prioritize(&self, id: i64) -> std::io::Result<()> {
        self.shared.update_store(|store| store.move_to_front(id))
    }

    pub fn last_speed(&self, model: &Path) -> Option<f64> {
        self.shared
            .store
            .lock()
            .unwrap()
            .speeds
            .get(&model_key(model))
            .copied()
    }

    /// 받아쓰기 스레드에서 속도를 재고 결과를 기다린다.
    pub fn benchmark(
        &self,
        model: PathBuf,
        samples: Vec<f32>,
        language: String,
        remember: bool,
    ) -> Result<Benchmark, String> {
        let busy = "받아쓰는 중에는 속도를 잴 수 없습니다. 끝나거나 멈춘 뒤에 다시 해 주세요.";
        if self.current().is_some() {
            return Err(busy.into());
        }
        let (reply, result) = mpsc::channel();
        let job = BenchmarkJob {
            model,
            samples,
            language,
            remember,
            reply,
        };
        self.tx
            .send(Msg::Benchmark(job))
            .map_err(|e| e.to_string())?;
        result
            .recv()
            .map_err(|_| "받아쓰기 스레드가 응답하지 않습니다".to_string())?
    }
}

fn watch_power(handle: AppHandle, shared: Arc<Shared>, wake: Sender<Msg>) {
    let mut last = power_status();
    loop {
        std::thread::sleep(POWER_POLL);
        let status = power_status();
        if status.on_ac != last.on_ac {
            let _ = handle.emit("power-changed", status);
        }
        last = status;

        let Some(app) = handle.try_state::<crate::App>() else {
            continue;
        };
        let power_only = app.settings.lock().unwrap().power_only;
        let blocked = power_only && !status.on_ac;
        if blocked {
            if shared.current().is_some() && !shared.power_stop.swap(true, Ordering::Relaxed) {
                shared.cancel.store(true, Ordering::Relaxed);
            }
        } else if shared.waiting_power.swap(false, Ordering::Relaxed) {
            shared.emit_state(&handle);
            let _ = wake.send(Msg::Wake);
        }
    }
}

/// 불러온 모델은 경로가 바뀌지 않는 한 계속 쓴다. 두 번째 값은 불러오는 데 걸린 시간.
fn load_model<'a>(
    loaded: &'a mut Option<(PathBuf, Transcriber)>,
    model: &Path,
) -> ewu_core::Result<(&'a Transcriber, i64)> {
    let mut load_ms = 0;
    if loaded.as_ref().map(|(p, _)| p.as_path()) != Some(model) {
        *loaded = None; // 이전 모델의 메모리를 먼저 돌려준다.
        let started = Instant::now();
        *loaded = Some((model.to_path_buf(), Transcriber::load(model, None)?));
        load_ms = started.elapsed().as_millis() as i64;
    }
    Ok((&loaded.as_ref().unwrap().1, load_ms))
}

/// 속도 재기가 이보다 오래 걸리면 멈춘다. 말이 아닌 소리에서 whisper가 같은 글을
/// 되풀이하며 끝나지 않는 일이 있어서다.
const BENCH_TIMEOUT: Duration = Duration::from_secs(120);

fn benchmark(
    shared: &Shared,
    loaded: &mut Option<(PathBuf, Transcriber)>,
    job: BenchmarkJob,
) {
    let _awake = KeepAwake::new();
    shared.bench_cancel.store(false, Ordering::Relaxed);
    let result = (|| {
        let (transcriber, load_ms) = load_model(loaded, &job.model).map_err(|e| e.to_string())?;
        let cancel = shared.bench_cancel.clone();
        // 시간 제한: 감시 스레드가 BENCH_TIMEOUT 뒤에 cancel 을 세운다. 먼저 끝나면 done 으로 놓아준다.
        let done = Arc::new(AtomicBool::new(false));
        let timed_out = Arc::new(AtomicBool::new(false));
        {
            let (cancel, done, timed_out) = (cancel.clone(), done.clone(), timed_out.clone());
            let _ = std::thread::Builder::new().name("bench-timeout".into()).spawn(move || {
                let until = Instant::now() + BENCH_TIMEOUT;
                while Instant::now() < until {
                    if done.load(Ordering::Relaxed) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(200));
                }
                timed_out.store(true, Ordering::Relaxed);
                cancel.store(true, Ordering::Relaxed);
            });
        }
        let started = Instant::now();
        let outcome = transcriber.transcribe(&job.samples, &job.language, &cancel);
        done.store(true, Ordering::Relaxed);
        let timed_out = timed_out.load(Ordering::Relaxed);
        if cancel.load(Ordering::Relaxed) {
            return Err(if timed_out {
                format!(
                    "{}초 안에 끝나지 않아 멈췄습니다. 말소리가 또렷한 녹음으로 다시 재 보세요.",
                    BENCH_TIMEOUT.as_secs()
                )
            } else {
                "속도 재기를 멈췄습니다.".to_string()
            });
        }
        outcome.map_err(|e| e.to_string())?;
        let elapsed_ms = (started.elapsed().as_millis() as i64).max(1);
        let sample_ms = job.samples.len() as i64 * 1000 / ewu_core::audio::SAMPLE_RATE as i64;
        let speed = sample_ms as f64 / elapsed_ms as f64;
        Ok(Benchmark {
            speed,
            hour_ms: (3_600_000.0 / speed).round() as i64,
            sample_ms,
            elapsed_ms,
            load_ms,
            model_path: job.model.clone(),
        })
    })();
    if let (Ok(b), true) = (&result, job.remember) {
        let _ = shared.update_store(|store| {
            store.speeds.insert(model_key(&job.model), b.speed);
        });
    }
    let _ = job.reply.send(result);
}

/// `progress` 이벤트에 붙일 속도와 남은 시간을 셈한다.
struct Meter {
    /// 첫 진행 소식의 시각과 그때의 위치 (모델 불러오기와 변환 시간은 뺀다)
    anchor: Option<(Instant, i64)>,
    previous: Option<f64>,
    measured: Option<f64>,
    /// 뒤에 기다리는 녹음들의 남은 길이 합
    others_ms: i64,
}

impl Meter {
    fn progress(&mut self, id: i64, done_ms: i64, total_ms: i64) -> serde_json::Value {
        match self.anchor {
            None => self.anchor = Some((Instant::now(), done_ms)),
            Some((at, from)) => {
                let elapsed = at.elapsed().as_millis() as f64;
                if done_ms > from && elapsed > 0.0 {
                    self.measured = Some((done_ms - from) as f64 / elapsed);
                }
            }
        }
        let speed = self.measured.or(self.previous);
        let eta = |audio_ms: i64| speed.map(|s| (audio_ms.max(0) as f64 / s).round() as i64);
        // 저장은 5분 조각마다 한다. 말이 잘리지 않게 끊느라 조금 앞당겨질 수 있다.
        let next_save_ms = (done_ms + CHUNK_MS).min(total_ms);
        json!({
            "recording_id": id,
            "done_ms": done_ms,
            "total_ms": total_ms,
            "speed": speed,
            "speed_measured": self.measured.is_some(),
            "eta_ms": eta(total_ms - done_ms),
            "queue_eta_ms": eta(total_ms - done_ms + self.others_ms),
            "next_save_ms": next_save_ms,
            "next_save_eta_ms": eta(next_save_ms - done_ms),
        })
    }
}

fn notify_finished(handle: &AppHandle, done: u32, failed: u32) {
    let _ = handle.emit("queue-finished", json!({ "done": done, "failed": failed }));
    let notify = handle.state::<crate::App>().settings.lock().unwrap().notify_on_done;
    if !notify {
        return;
    }
    let body = match (done, failed) {
        (done, 0) => format!("녹음 {done}개의 받아쓰기를 마쳤습니다."),
        (0, failed) => format!("녹음 {failed}개를 받아쓰지 못했습니다."),
        (done, failed) => format!("받아쓰기 {done}개 완료, {failed}개 실패"),
    };
    if let Err(e) = handle
        .notification()
        .builder()
        .title("Easy Whisper")
        .body(body)
        .show()
    {
        eprintln!("알림을 띄우지 못했습니다: {e}");
    }
}

fn run(handle: AppHandle, shared: Arc<Shared>, rx: Receiver<Msg>) {
    let data_dir = shared.data_dir.clone();
    let mut db = match Db::open(&crate::App::db_path(&data_dir)) {
        Ok(db) => db,
        Err(e) => {
            let _ = handle.emit("worker-error", e.to_string());
            return;
        }
    };
    let mut loaded: Option<(PathBuf, Transcriber)> = None;
    // 마지막 알림 뒤로 끝난 녹음 수
    let (mut done, mut failed) = (0u32, 0u32);

    while let Ok(first) = rx.recv() {
        let mut inbox = vec![first];
        let mut awake: Option<KeepAwake> = None;

        loop {
            // 쌓인 신호는 한 번으로 치고, 속도 재기는 녹음 사이에 한다.
            inbox.extend(rx.try_iter());
            for msg in inbox.drain(..) {
                if let Msg::Benchmark(job) = msg {
                    benchmark(&shared, &mut loaded, job);
                }
            }

            let recordings = match db.recordings() {
                Ok(list) => list,
                Err(e) => {
                    let _ = handle.emit("worker-error", e.to_string());
                    break;
                }
            };
            let order = shared.store.lock().unwrap().order.clone();
            let pending = pending_order(&recordings, &order);
            let Some(next) = pending.first() else {
                if done + failed > 0 {
                    notify_finished(&handle, done, failed);
                    (done, failed) = (0, 0);
                }
                break;
            };
            let id = next.id;
            let settings: Settings = handle.state::<crate::App>().settings.lock().unwrap().clone();

            if settings.power_only && !power_status().on_ac {
                shared.waiting_power.store(true, Ordering::Relaxed);
                shared.emit_state(&handle);
                break;
            }
            shared.waiting_power.store(false, Ordering::Relaxed);

            let transcriber = match load_model(&mut loaded, &settings.model_path) {
                Ok((t, _)) => t,
                Err(e) => {
                    // 녹음 탓이 아니므로 대기 상태로 두고, 설정이 바뀌면 다시 시도한다.
                    let _ = handle.emit("worker-error", e.to_string());
                    break;
                }
            };

            let mut meter = Meter {
                anchor: None,
                previous: shared
                    .store
                    .lock()
                    .unwrap()
                    .speeds
                    .get(&model_key(&settings.model_path))
                    .copied(),
                measured: None,
                others_ms: pending[1..]
                    .iter()
                    .map(|r| (r.duration_ms - r.progress_ms).max(0))
                    .sum(),
            };
            // 맨 앞으로 옮겨 두면, 꺼졌다 켜져도 하던 것부터 이어간다.
            let _ = shared.update_store(|store| store.move_to_front(id));

            let opts = Options {
                ffmpeg: settings.ffmpeg(),
                archive_dir: Some(crate::App::audio_dir(&data_dir)),
                language: settings.language.clone(),
            };
            shared.user_stop.store(false, Ordering::Relaxed);
            shared.power_stop.store(false, Ordering::Relaxed);
            shared.cancel.store(false, Ordering::Relaxed);
            shared.current.store(id, Ordering::Relaxed);
            awake.get_or_insert_with(KeepAwake::new);
            shared.emit_state(&handle);
            let _ = handle.emit("recording-changed", id);

            let emitter = handle.clone();
            let result = pipeline::process(
                &mut db,
                transcriber,
                id,
                &opts,
                &shared.cancel,
                &mut |event| {
                    let _ = match event {
                        Event::Encoding => emitter.emit("recording-changed", id),
                        Event::Segments(segments) => emitter.emit(
                            "segments",
                            json!({ "recording_id": id, "segments": segments }),
                        ),
                        Event::Progress { done_ms, total_ms } => {
                            emitter.emit("progress", meter.progress(id, done_ms, total_ms))
                        }
                    };
                },
            );

            match result {
                Ok(()) => done += 1,
                Err(ewu_core::Error::Cancelled) => {
                    // 전원 때문에 멈춘 것은 대기로 되돌려 연결되면 이어서 한다.
                    if shared.power_stop.load(Ordering::Relaxed)
                        && !shared.user_stop.load(Ordering::Relaxed)
                    {
                        if let Err(e) = db.set_status(id, "queued", None) {
                            let _ = handle.emit("worker-error", e.to_string());
                        }
                    }
                }
                // 실패 내용은 녹음에 기록되어 있다. 다음 녹음으로 넘어간다.
                Err(_) => failed += 1,
            }
            if let Some(speed) = meter.measured {
                let _ = shared.update_store(|store| {
                    store.speeds.insert(model_key(&settings.model_path), speed);
                });
            }
            if shared
                .delete_after
                .compare_exchange(id, NONE, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
            {
                match db.delete_recording(id) {
                    Ok(audio) => crate::remove_archived_audio(&data_dir, audio),
                    Err(e) => {
                        let _ = handle.emit("worker-error", e.to_string());
                    }
                }
            }
            shared.current.store(NONE, Ordering::Relaxed);
            shared.emit_state(&handle);
            let _ = handle.emit("recording-changed", id);
            crate::transcripts::kick();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(id: i64, status: &str) -> Recording {
        Recording {
            id,
            hash: String::new(),
            source_path: String::new(),
            file_name: String::new(),
            contact: None,
            recorded_at: None,
            duration_ms: 0,
            audio_path: None,
            status: status.into(),
            progress_ms: 0,
            language: None,
            error: None,
        }
    }

    #[test]
    fn saved_order_comes_first_then_interrupted_then_by_id() {
        let list = [
            rec(1, "queued"),
            rec(2, "done"),
            rec(3, "queued"),
            rec(4, "running"),
            rec(5, "queued"),
        ];
        let ids: Vec<i64> = pending_order(&list, &[5, 2, 3]).iter().map(|r| r.id).collect();
        assert_eq!(ids, [5, 3, 4, 1]);
    }
}
