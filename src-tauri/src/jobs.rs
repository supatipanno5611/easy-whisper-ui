//! 작업·시스템 명령: 대기 순서, 전원, 준비 상태, 모델 내려받기와 속도 재기, SD 카드.
//! 명령과 이벤트 모양은 `docs/redesign/jobs-api.md`에 정리되어 있다.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use ewu_core::db::Recording;
use ewu_core::{audio, pipeline};
use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::App;
use crate::worker::{self, Benchmark, KeepAwake, PowerStatus, Queue};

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

fn http() -> CmdResult<reqwest::Client> {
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

#[derive(Serialize)]
pub struct BenchmarkResult {
    #[serde(flatten)]
    benchmark: Benchmark,
    /// "file"(고른 파일) | "library"(최근 녹음) | "synthetic"(만든 소리)
    sample: &'static str,
}

/// 말소리가 없을 때 쓰는 30초짜리 소리: 음절처럼 끊기는 배음.
/// 실제 말과는 달라 결과는 대략의 값이다.
fn synthetic_sample() -> Vec<f32> {
    let rate = audio::SAMPLE_RATE as f32;
    (0..(SAMPLE_MS as usize / 1000) * audio::SAMPLE_RATE as usize)
        .map(|i| {
            let t = i as f32 / rate;
            let pitch = 120.0 + 30.0 * (t * 0.7).sin();
            let voice: f32 = (1..=12)
                .map(|h| (std::f32::consts::TAU * pitch * h as f32 * t).sin() / h as f32)
                .sum();
            let syllable = (std::f32::consts::PI * t * 4.0).sin().abs();
            voice * syllable * 0.12
        })
        .collect()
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
        None => match library_sample(&app, &ffmpeg) {
            Some(samples) => (samples, "library"),
            None => (synthetic_sample(), "synthetic"),
        },
    };
    if samples.is_empty() {
        return Err("고른 파일에서 음성을 읽지 못했습니다".into());
    }
    let benchmark =
        app.worker
            .benchmark(model, samples, settings.language, sample != "synthetic")?;
    Ok(BenchmarkResult { benchmark, sample })
}

// ---------- SD 카드 ----------

const AUDIO_EXTENSIONS: [&str; 11] = [
    "m4a", "mp3", "wav", "amr", "aac", "ogg", "opus", "flac", "3gp", "mp4", "wma",
];
/// 드라이브 맨 위에서 녹음 폴더를 찾아 내려가는 깊이
const FOLDER_DEPTH: usize = 4;
const DRIVE_POLL: Duration = Duration::from_secs(4);

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Drive {
    /// `E:\`
    path: String,
    label: String,
}

#[cfg(windows)]
fn is_removable(root: &str) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    const DRIVE_REMOVABLE: u32 = 2;
    let wide: Vec<u16> = root.encode_utf16().chain([0]).collect();
    // SAFETY: 0으로 끝나는 문자열을 넘긴다.
    unsafe { GetDriveTypeW(wide.as_ptr()) == DRIVE_REMOVABLE }
}

/// 꽂혀 있는 이동식 드라이브. 카드가 없는 빈 슬롯은 뺀다.
#[cfg(windows)]
fn removable_drives() -> Vec<Drive> {
    use windows_sys::Win32::Storage::FileSystem::{GetLogicalDrives, GetVolumeInformationW};
    // SAFETY: 인자가 없는 호출이다.
    let mask = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| mask & (1 << i) != 0)
        .map(|i| format!("{}:\\", (b'A' + i) as char))
        .filter(|root| is_removable(root))
        .filter_map(|path| {
            let wide: Vec<u16> = path.encode_utf16().chain([0]).collect();
            let mut label = [0u16; 261];
            // SAFETY: 버퍼 길이를 함께 넘기고, 필요 없는 값은 널이다.
            let ready = unsafe {
                GetVolumeInformationW(
                    wide.as_ptr(),
                    label.as_mut_ptr(),
                    label.len() as u32,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    0,
                )
            } != 0;
            let end = label.iter().position(|&c| c == 0).unwrap_or(0);
            ready.then(|| Drive {
                label: String::from_utf16_lossy(&label[..end]),
                path,
            })
        })
        .collect()
}

#[cfg(not(windows))]
fn is_removable(_root: &str) -> bool {
    false
}

#[cfg(not(windows))]
fn removable_drives() -> Vec<Drive> {
    Vec::new()
}

#[derive(Debug, Clone, Serialize)]
pub struct SdFile {
    path: PathBuf,
    name: String,
    size: u64,
    /// 수정 시각 (유닉스 시각, ms)
    modified_ms: Option<u64>,
}

fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| AUDIO_EXTENSIONS.iter().any(|a| a.eq_ignore_ascii_case(e)))
}

/// 폴더 경로의 끝부분이 패턴(`Call`, `Recordings/Call`)과 같은지.
fn folder_matches(parts: &[String], patterns: &[String]) -> bool {
    patterns.iter().any(|pattern| {
        let wanted: Vec<String> = pattern
            .split(['/', '\\'])
            .filter(|p| !p.is_empty())
            .map(str::to_lowercase)
            .collect();
        !wanted.is_empty() && parts.ends_with(&wanted)
    })
}

fn walk(
    dir: &Path,
    parts: &mut Vec<String>,
    patterns: &[String],
    inside: bool,
    out: &mut Vec<SdFile>,
) {
    let inside = inside || folder_matches(parts, patterns);
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "System Volume Information" {
            continue;
        }
        if kind.is_dir() {
            if inside || parts.len() < FOLDER_DEPTH {
                parts.push(name.to_lowercase());
                walk(&entry.path(), parts, patterns, inside, out);
                parts.pop();
            }
        } else if inside && kind.is_file() && is_audio(&entry.path()) {
            let Ok(meta) = entry.metadata() else { continue };
            out.push(SdFile {
                path: entry.path(),
                name,
                size: meta.len(),
                modified_ms: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as u64),
            });
        }
    }
}

/// 라이브러리에 이미 있는 것으로 보는지: 파일 이름이 같고, 원본이 남아 있으면 크기도 같다.
/// (카드의 모든 파일을 해시하면 너무 느려서, 정확한 중복 검사는 가져올 때 한다.)
fn already_added(file: &SdFile, library: &[Recording]) -> bool {
    library.iter().any(|r| {
        r.file_name == file.name
            && std::fs::metadata(&r.source_path).map_or(true, |m| m.len() == file.size)
    })
}

fn new_files(root: &Path, patterns: &[String], library: &[Recording]) -> Vec<SdFile> {
    let mut parts: Vec<String> = root
        .file_name()
        .map(|n| vec![n.to_string_lossy().to_lowercase()])
        .unwrap_or_default();
    let mut found = Vec::new();
    walk(root, &mut parts, patterns, false, &mut found);
    found.retain(|f| !already_added(f, library));
    found.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then(a.name.cmp(&b.name)));
    found
}

#[tauri::command(async)]
pub fn list_removable_drives() -> CmdResult<Vec<Drive>> {
    Ok(removable_drives())
}

/// `root`를 주면 그 폴더에서, 아니면 꽂힌 모든 이동식 드라이브에서 새 녹음을 찾는다.
#[tauri::command(async)]
pub fn scan_sd(app: State<App>, root: Option<PathBuf>) -> CmdResult<Vec<SdFile>> {
    let patterns = app.settings.lock().unwrap().sd_folders.clone();
    let library = recordings(&app)?;
    let roots = match root {
        Some(root) => vec![root],
        None => removable_drives()
            .into_iter()
            .map(|d| PathBuf::from(d.path))
            .collect(),
    };
    Ok(roots
        .iter()
        .flat_map(|root| new_files(root, &patterns, &library))
        .collect())
}

/// 드라이브가 꽂히고 빠지는 것을 지켜본다.
pub fn watch_drives(handle: AppHandle) {
    std::thread::Builder::new()
        .name("drives".into())
        .spawn(move || {
            let mut known: Vec<Drive> = Vec::new();
            loop {
                std::thread::sleep(DRIVE_POLL);
                let drives = removable_drives();
                if drives == known {
                    continue;
                }
                let Some(app) = handle.try_state::<App>() else {
                    continue;
                };
                let _ = handle.emit("removable-drives", &drives);
                for drive in drives.iter().filter(|d| !known.contains(d)) {
                    let patterns = app.settings.lock().unwrap().sd_folders.clone();
                    let Ok(library) = recordings(&app) else {
                        continue;
                    };
                    let files = new_files(Path::new(&drive.path), &patterns, &library);
                    if !files.is_empty() {
                        let _ = handle.emit(
                            "sd-new-recordings",
                            json!({ "drive": drive, "files": files }),
                        );
                    }
                }
                known = drives;
            }
        })
        .expect("드라이브 감시 스레드를 만들 수 없습니다");
}

#[derive(Serialize)]
pub struct ImportResult {
    path: PathBuf,
    /// "added" | "duplicate" | "failed"
    status: &'static str,
    recording_id: Option<i64>,
    error: Option<String>,
}

/// 파일 하나를 앱 자료 폴더로 복사해 해시를 확인하고 등록한다. 두 번째 값은 새로 넣었는지.
fn import_one(app: &App, ffmpeg: &Path, source: &Path) -> CmdResult<(i64, bool)> {
    let hash = pipeline::hash_file(source).map_err(text)?;
    if let Some(rec) = recordings(app)?.iter().find(|r| r.hash == hash) {
        return Ok((rec.id, false));
    }
    let name = source.file_name().ok_or("파일 이름이 없습니다")?;
    // 파일 이름은 통화 정보를 담고 있어 바꾸지 않고, 겹치지 않게 폴더를 나눈다.
    let dir = app.data_dir.join("imports").join(&hash[..16]);
    std::fs::create_dir_all(&dir).map_err(text)?;
    let dest = dir.join(name);
    let part = part_path(&dest);
    // Windows의 복사는 수정 시각을 그대로 둔다 (통화 시각을 알 수 없을 때 쓴다).
    let copied = std::fs::copy(source, &part)
        .map_err(text)
        .and_then(|_| pipeline::hash_file(&part).map_err(text))
        .and_then(|copy| {
            if copy != hash {
                return Err("복사한 파일이 원본과 다릅니다".into());
            }
            std::fs::rename(&part, &dest).map_err(text)
        });
    if let Err(e) = copied {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    let registered = pipeline::register_file(&app.db.lock().unwrap(), ffmpeg, &dest);
    registered.map_err(|e| {
        let _ = std::fs::remove_file(&dest);
        let _ = std::fs::remove_dir(&dir);
        e.to_string()
    })
}

#[tauri::command(async)]
pub fn import_sd_files(
    handle: AppHandle,
    app: State<App>,
    paths: Vec<PathBuf>,
) -> CmdResult<Vec<ImportResult>> {
    let ffmpeg = app.settings.lock().unwrap().ffmpeg();
    let _awake = KeepAwake::new();
    let total = paths.len();
    let results = paths
        .into_iter()
        .enumerate()
        .map(|(done, path)| {
            let _ = handle.emit(
                "sd-import-progress",
                json!({ "done": done, "total": total, "path": path }),
            );
            match import_one(&app, &ffmpeg, &path) {
                Ok((id, added)) => {
                    if added {
                        let _ = handle.emit("recording-changed", id);
                        app.worker.wake();
                    }
                    ImportResult {
                        status: if added { "added" } else { "duplicate" },
                        recording_id: Some(id),
                        error: None,
                        path,
                    }
                }
                Err(e) => ImportResult {
                    status: "failed",
                    recording_id: None,
                    error: Some(e),
                    path,
                },
            }
        })
        .collect();
    let _ = handle.emit(
        "sd-import-progress",
        json!({ "done": total, "total": total, "path": null }),
    );
    Ok(results)
}

#[derive(Serialize)]
pub struct DeleteResult {
    path: PathBuf,
    deleted: bool,
    error: Option<String>,
}

/// 이동식 드라이브의 음성 파일이고, 같은 내용이 PC에 남아 있을 때만 지운다.
fn delete_one(library: &[Recording], path: &Path) -> CmdResult<()> {
    let full = std::path::absolute(path).map_err(text)?;
    let root = match full.components().next() {
        Some(std::path::Component::Prefix(p)) => {
            format!("{}\\", p.as_os_str().to_string_lossy())
        }
        _ => return Err("드라이브를 알 수 없는 경로입니다".into()),
    };
    if !is_removable(&root) {
        return Err("이동식 드라이브의 파일만 지울 수 있습니다".into());
    }
    if !is_audio(&full) {
        return Err("음성 파일이 아닙니다".into());
    }
    let hash = pipeline::hash_file(&full).map_err(text)?;
    let kept = library.iter().any(|r| {
        r.hash == hash
            && [Some(&r.source_path), r.audio_path.as_ref()]
                .into_iter()
                .flatten()
                .map(Path::new)
                .any(|p| !p.starts_with(&root) && p.is_file())
    });
    if !kept {
        return Err("PC에 가져온 사본이 없어 지우지 않았습니다".into());
    }
    std::fs::remove_file(&full).map_err(text)
}

/// SD 카드에서 파일을 지운다. 사용자가 확인한 뒤에만 `confirm: true`로 부른다.
#[tauri::command(async)]
pub fn delete_sd_files(
    app: State<App>,
    paths: Vec<PathBuf>,
    confirm: bool,
) -> CmdResult<Vec<DeleteResult>> {
    if !confirm {
        return Err("지우려면 확인(confirm: true)이 필요합니다".into());
    }
    let library = recordings(&app)?;
    Ok(paths
        .into_iter()
        .map(|path| {
            let result = delete_one(&library, &path);
            DeleteResult {
                deleted: result.is_ok(),
                error: result.err(),
                path,
            }
        })
        .collect())
}
