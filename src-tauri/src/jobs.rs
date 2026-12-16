//! 작업·시스템 명령: 대기 순서, 전원, 준비 상태, 모델 내려받기와 속도 재기.
//! 명령과 이벤트 모양은 `docs/redesign/jobs-api.md`에 정리되어 있다.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use ewu_core::db::Recording;
use ewu_core::audio;
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::App;
use crate::worker::{self, Benchmark, PowerStatus, Queue};

type CmdResult<T> = Result<T, String>;

fn text<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn recordings(app: &App) -> CmdResult<Vec<Recording>> {
    app.db.lock().unwrap().recordings().map_err(text)
}

// ---------- 대기열 ----------

#[tauri::command]
pub fn get_queue(app: State<App>) -> CmdResult<Queue> {
    Ok(app.worker.queue(&recordings(&app)?))
}

fn queue_changed(handle: &AppHandle, app: &App) -> CmdResult<Queue> {
    let queue = app.worker.queue(&recordings(app)?);
    let _ = handle.emit("queue-changed", &queue);
    Ok(queue)
}

#[tauri::command]
pub fn set_queue_order(handle: AppHandle, app: State<App>, ids: Vec<i64>) -> CmdResult<Queue> {
    app.worker.set_order(ids).map_err(text)?;
    queue_changed(&handle, &app)
}

/// "다음에 처리": 지금 하는 것이 끝나면 바로 이 녹음을 받아쓴다.
#[tauri::command]
pub fn prioritize(handle: AppHandle, app: State<App>, recording_id: i64) -> CmdResult<Queue> {
    {
        let db = app.db.lock().unwrap();
        let rec = db.recording(recording_id).map_err(text)?;
        match rec.status.as_str() {
            "done" => return Err("이미 받아쓰기가 끝난 녹음입니다".into()),
            "paused" | "failed" => db.set_status(recording_id, "queued", None).map_err(text)?,
            _ => {}
        }
    }
    app.worker.prioritize(recording_id).map_err(text)?;
    app.worker.wake();
    let _ = handle.emit("recording-changed", recording_id);
    queue_changed(&handle, &app)
}

#[tauri::command]
pub fn power_status() -> PowerStatus {
    worker::power_status()
}

// ---------- 준비 상태 ----------

#[derive(Serialize)]
pub struct FfmpegInfo {
    found: bool,
    /// 찾은 실행 파일. PATH에서 찾았으면 그 전체 경로.
    path: Option<PathBuf>,
    version: Option<String>,
}

#[derive(Serialize)]
pub struct ModelFile {
    path: PathBuf,
    exists: bool,
    size: Option<u64>,
}

#[derive(Serialize)]
pub struct Setup {
    ffmpeg: FfmpegInfo,
    model: ModelFile,
    power: PowerStatus,
    data_dir: PathBuf,
}

fn resolve_in_path(program: &Path) -> Option<PathBuf> {
    if program.components().count() > 1 {
        return program.is_file().then(|| program.to_path_buf());
    }
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|dir| dir.join(program))
        .find(|p| p.is_file())
}

fn ffmpeg_version(ffmpeg: &Path) -> Option<String> {
    let mut cmd = Command::new(ffmpeg);
    cmd.arg("-version").stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let out = cmd.output().ok().filter(|o| o.status.success())?;
    // "ffmpeg version 7.1-full_build-... Copyright ..."
    String::from_utf8_lossy(&out.stdout)
        .split_whitespace()
        .nth(2)
        .map(str::to_string)
}

#[tauri::command(async)]
pub fn check_setup(app: State<App>) -> CmdResult<Setup> {
    let settings = app.settings.lock().unwrap().clone();
    let program = settings.ffmpeg();
    let version = ffmpeg_version(&program);
    let meta = std::fs::metadata(&settings.model_path)
        .ok()
        .filter(|m| m.is_file());
    Ok(Setup {
        ffmpeg: FfmpegInfo {
            found: version.is_some(),
            path: resolve_in_path(&program),
            version,
        },
        model: ModelFile {
            exists: meta.is_some(),
            size: meta.map(|m| m.len()),
            path: settings.model_path,
        },
        power: worker::power_status(),
        data_dir: app.data_dir.clone(),
    })
}

// ---------- 모델 내려받기 ----------

const MODEL_BASE_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
const MODELS: [&str; 3] = ["base", "large-v3-turbo-q5_0", "large-v3"];

/// 지금 내려받는 모델과 취소 깃발. 한 번에 하나만 받는다.
static DOWNLOAD: Mutex<Option<(String, Arc<AtomicBool>)>> = Mutex::new(None);

fn model_file_name(model: &str) -> CmdResult<String> {
    if MODELS.contains(&model) {
        Ok(format!("ggml-{model}.bin"))
    } else {
        Err(format!("알 수 없는 모델입니다: {model}"))
    }
}

fn model_url(file_name: &str) -> String {
    format!("{MODEL_BASE_URL}/{file_name}")
}

fn part_path(dest: &Path) -> PathBuf {
    let mut name = dest.as_os_str().to_owned();
    name.push(".part");
    PathBuf::from(name)
}

pub(crate) fn http() -> CmdResult<reqwest::Client> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(60))
        .user_agent("easy-whisper")
        .build()
        .map_err(text)
}

#[derive(Serialize)]
pub struct ModelInfo {
    id: &'static str,
    file_name: String,
    url: String,
    path: PathBuf,
    downloaded: bool,
    /// 내려받은 크기 (파일이 있을 때)
    size: Option<u64>,
    /// 받다 만 크기
    partial: Option<u64>,
    downloading: bool,
    /// 설정에 지정된 모델인지
    selected: bool,
}

#[tauri::command]
pub fn list_models(app: State<App>) -> Vec<ModelInfo> {
    let selected = app.settings.lock().unwrap().model_path.clone();
    let active = DOWNLOAD.lock().unwrap().as_ref().map(|(id, _)| id.clone());
    MODELS
        .iter()
        .map(|&id| {
            let file_name = format!("ggml-{id}.bin");
            let path = app.data_dir.join("models").join(&file_name);
            let size = std::fs::metadata(&path).ok().map(|m| m.len());
            ModelInfo {
                id,
                url: model_url(&file_name),
                downloaded: size.is_some(),
                size,
                partial: std::fs::metadata(part_path(&path)).ok().map(|m| m.len()),
                downloading: active.as_deref() == Some(id),
                selected: selected == path,
                file_name,
                path,
            }
        })
        .collect()
}

/// 서버에 물어본 모델 파일의 크기(바이트).
#[tauri::command]
pub async fn model_size(model: String) -> CmdResult<u64> {
    let url = model_url(&model_file_name(&model)?);
    let res = http()?
        .head(url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(text)?;
    header_number(&res, reqwest::header::CONTENT_LENGTH)
        .ok_or_else(|| "서버가 파일 크기를 알려 주지 않았습니다".into())
}

fn header_number(res: &reqwest::Response, name: reqwest::header::HeaderName) -> Option<u64> {
    res.headers().get(name)?.to_str().ok()?.parse().ok()
}

/// `Content-Range: bytes 100-999/1000` → (시작, 전체)
fn content_range(res: &reqwest::Response) -> Option<(u64, u64)> {
    let value = res
        .headers()
        .get(reqwest::header::CONTENT_RANGE)?
        .to_str()
        .ok()?;
    let (range, total) = value.strip_prefix("bytes ")?.split_once('/')?;
    Some((range.split_once('-')?.0.parse().ok()?, total.parse().ok()?))
}

/// `url`을 `dest`로 받는다. 받다 만 `.part`가 있으면 이어받는다.
/// 취소되면 `false`. 취소하거나 실패해도 `.part`는 남긴다.
async fn fetch(
    url: &str,
    dest: &Path,
    cancel: &AtomicBool,
    on_progress: &mut (dyn FnMut(u64, u64) + Send),
) -> CmdResult<bool> {
    let part = part_path(dest);
    let have = std::fs::metadata(&part).map_or(0, |m| m.len());
    let client = http()?;
    let mut request = client.get(url);
    if have > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut res = request.send().await.map_err(text)?;

    let (mut received, total) = match res.status().as_u16() {
        206 => match content_range(&res) {
            Some((start, total)) if start == have => (have, total),
            _ => return Err("서버의 이어받기 응답이 이상합니다".into()),
        },
        200 => {
            let total = header_number(&res, reqwest::header::CONTENT_LENGTH)
                .ok_or("서버가 파일 크기를 알려 주지 않았습니다")?;
            (0, total)
        }
        416 => {
            // 받다 만 파일이 서버의 파일과 맞지 않는다. 버리고 다음에 처음부터.
            std::fs::remove_file(&part).map_err(text)?;
            return Err("받다 만 파일이 맞지 않아 지웠습니다. 다시 내려받아 주세요.".into());
        }
        status => return Err(format!("내려받기 실패 (HTTP {status})")),
    };

    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .write(true)
        .append(received > 0)
        .truncate(received == 0)
        .open(&part)
        .map_err(text)?;
    on_progress(received, total);
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(false);
        }
        let Some(chunk) = res.chunk().await.map_err(text)? else {
            break;
        };
        file.write_all(&chunk).map_err(text)?;
        received += chunk.len() as u64;
        on_progress(received, total);
    }
    file.sync_all().map_err(text)?;
    drop(file);
    if received != total {
        return Err(format!("내려받기가 중간에 끊겼습니다 ({received}/{total})"));
    }
    std::fs::rename(&part, dest).map_err(text)?;
    Ok(true)
}

/// 내려받기를 시작하고 바로 돌아온다. 진행은 `model-download` 이벤트로 알린다.
#[tauri::command]
pub fn download_model(handle: AppHandle, app: State<App>, model: String) -> CmdResult<()> {
    let file_name = model_file_name(&model)?;
    let dir = app.data_dir.join("models");
    std::fs::create_dir_all(&dir).map_err(text)?;
    let dest = dir.join(&file_name);

    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut active = DOWNLOAD.lock().unwrap();
        if active.is_some() {
            return Err("이미 다른 모델을 내려받는 중입니다".into());
        }
        *active = Some((model.clone(), cancel.clone()));
    }

    tauri::async_runtime::spawn(async move {
        let emit = |state: &str, received: u64, total: u64, error: Option<&str>| {
            let _ = handle.emit(
                "model-download",
                json!({
                    "model": model,
                    "state": state,
                    "received": received,
                    "total": total,
                    "path": dest,
                    "error": error,
                }),
            );
        };
        let (mut received, mut total) = (0, 0);
        let mut last: Option<Instant> = None;
        let result = if dest.is_file() {
            Ok(true)
        } else {
            fetch(&model_url(&file_name), &dest, &cancel, &mut |r, t| {
                (received, total) = (r, t);
                if last.is_none_or(|at| at.elapsed() >= Duration::from_millis(250)) {
                    last = Some(Instant::now());
                    emit("downloading", r, t, None);
                }
            })
            .await
        };
        *DOWNLOAD.lock().unwrap() = None;
        let size = std::fs::metadata(&dest).map_or(received, |m| m.len());
        match result {
            Ok(true) => {
                if let Err(e) = select_model(&handle, &dest) {
                    emit("failed", size, size, Some(&e));
                } else {
                    emit("done", size, size, None);
                }
            }
            Ok(false) => emit("cancelled", received, total, None),
            Err(e) => emit("failed", received, total, Some(&e)),
        }
    });
    Ok(())
}

/// 받은 모델을 설정에 지정하고, 모델이 없어 멈춰 있던 대기열을 다시 돌린다.
fn select_model(handle: &AppHandle, path: &Path) -> CmdResult<()> {
    let app = handle.state::<App>();
    let settings = {
        let mut settings = app.settings.lock().unwrap();
        settings.model_path = path.to_path_buf();
        settings.save(&app.data_dir).map_err(text)?;
        settings.clone()
    };
    let _ = handle.emit("settings-changed", settings);
    app.worker.wake();
    Ok(())
}

#[tauri::command]
pub fn cancel_model_download() {
    if let Some((_, cancel)) = DOWNLOAD.lock().unwrap().as_ref() {
        cancel.store(true, Ordering::Relaxed);
    }
}

/// 받다 만 파일을 지운다.
#[tauri::command]
pub fn delete_partial_model(app: State<App>, model: String) -> CmdResult<()> {
    let part = part_path(&app.data_dir.join("models").join(model_file_name(&model)?));
    let active = DOWNLOAD.lock().unwrap();
    if active.as_ref().is_some_and(|(id, _)| *id == model) {
        return Err("내려받는 중입니다. 먼저 취소하세요.".into());
    }
    match std::fs::remove_file(part) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(text(e)),
        _ => Ok(()),
    }
}

// ---------- 속도 재기 ----------

const SAMPLE_MS: i64 = 30 * 1000;

/// 앱에 녹음이 없을 때(처음 설치) 재는 11초 영어 음성. `assets/README.md` 참고.
const BUNDLED_SAMPLE: &[u8] = include_bytes!("../assets/jfk.opus");

/// 넣어 둔 음성을 자료 폴더에 꺼내 두고 읽는다 (ffmpeg 는 파일로 읽는다).
fn bundled_sample(app: &App, ffmpeg: &Path) -> CmdResult<Vec<f32>> {
    let path = app.data_dir.join("speed-sample.opus");
    if std::fs::metadata(&path).map(|m| m.len()).ok() != Some(BUNDLED_SAMPLE.len() as u64) {
        std::fs::write(&path, BUNDLED_SAMPLE).map_err(text)?;
    }
    audio::decode_chunk(ffmpeg, &path, 0, SAMPLE_MS).map_err(text)
}

#[derive(Serialize)]
pub struct BenchmarkResult {
    #[serde(flatten)]
    benchmark: Benchmark,
    /// "file"(고른 파일) | "library"(최근 녹음) | "bundled"(앱에 넣어 둔 음성)
    sample: &'static str,
}

fn library_sample(app: &App, ffmpeg: &Path) -> Option<Vec<f32>> {
    recordings(app)
        .ok()?
        .iter()
        .filter(|r| r.duration_ms >= 10_000)
        .find_map(|r| {
            let path = [Some(&r.source_path), r.audio_path.as_ref()]
                .into_iter()
                .flatten()
                .map(Path::new)
                .find(|p| p.is_file())?;
            audio::decode_chunk(ffmpeg, path, 0, SAMPLE_MS)
                .ok()
                .filter(|s| !s.is_empty())
        })
}

#[tauri::command(async)]
pub fn run_benchmark(
    app: State<App>,
    model_path: Option<PathBuf>,
    file: Option<PathBuf>,
) -> CmdResult<BenchmarkResult> {
    let settings = app.settings.lock().unwrap().clone();
    let model = model_path.unwrap_or_else(|| settings.model_path.clone());
    if !model.is_file() {
        return Err(format!("모델 파일이 없습니다: {}", model.display()));
    }
    let ffmpeg = settings.ffmpeg();
    let (samples, sample) = match file {
        Some(path) => (
            audio::decode_chunk(&ffmpeg, &path, 0, SAMPLE_MS).map_err(text)?,
            "file",
        ),
        // 말이 아닌 소리로 재면 whisper가 끝나지 않을 수 있어, 실제 녹음으로만 잰다.
        None => match library_sample(&app, &ffmpeg) {
            Some(samples) => (samples, "library"),
            None => (bundled_sample(&app, &ffmpeg)?, "bundled"),
        },
    };
    if samples.is_empty() {
        return Err("고른 파일에서 음성을 읽지 못했습니다".into());
    }
    // 자동 감지는 언어를 찾느라 더 오래 걸리고 헤맬 수 있다. 재는 동안에는 한국어로 고정한다.
    // 넣어 둔 음성은 영어라 영어로 잰다.
    let language = if sample == "bundled" {
        "en".to_string()
    } else if settings.language == "auto" {
        "ko".to_string()
    } else {
        settings.language
    };
    let benchmark = app.worker.benchmark(model, samples, language, true)?;
    Ok(BenchmarkResult { benchmark, sample })
}

/// 돌고 있는 속도 재기를 멈춘다. `run_benchmark` 는 "속도 재기를 멈췄습니다." 오류로 끝난다.
#[tauri::command]
pub fn cancel_benchmark(app: State<App>) {
    app.worker.cancel_benchmark();
}
