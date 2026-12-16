// 릴리스 빌드에서 콘솔 창을 띄우지 않는다.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod data;
mod folders;
mod transcripts;
mod jobs;
mod names;
mod settings;
mod update;
mod worker;

use std::path::PathBuf;
use std::sync::Mutex;

use ewu_core::db::{Db, Recording, SearchHit, Segment};
use ewu_core::{audio, pipeline};
use serde::Serialize;
use tauri::{Manager, State};

use settings::Settings;
use worker::Worker;

pub struct App {
    pub data_dir: PathBuf,
    /// 화면 조회용 연결. 받아쓰기 스레드는 자기 연결을 따로 연다.
    pub db: Mutex<Db>,
    pub settings: Mutex<Settings>,
    pub worker: Worker,
}

impl App {
    pub fn db_path(data_dir: &std::path::Path) -> PathBuf {
        data_dir.join("library.db")
    }
    pub fn audio_dir(data_dir: &std::path::Path) -> PathBuf {
        data_dir.join("audio")
    }
}

type CmdResult<T> = Result<T, String>;

fn text<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Serialize)]
struct Status {
    settings: Settings,
    model_found: bool,
    ffmpeg_found: bool,
    data_dir: String,
    /// 지금 받아쓰는 녹음
    current: Option<i64>,
}

/// 후원 페이지. 앱이 브라우저로 여는 주소는 이것과 릴리스 페이지(update.rs)뿐이다.
const SUPPORT_URL: &str = "https://dosakkhayo.cc/support/#work";

/// 후원 페이지를 기본 브라우저로 연다.
#[tauri::command]
fn open_support() -> CmdResult<()> {
    open_in_browser(SUPPORT_URL)
}

/// 정해 둔 주소를 기본 브라우저로 연다. 화면에서 받은 주소는 넘기지 않는다.
fn open_in_browser(url: &str) -> CmdResult<()> {
    let mut cmd = std::process::Command::new("rundll32");
    cmd.args(["url.dll,FileProtocolHandler", url]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd.spawn().map(|_| ()).map_err(text)
}

#[tauri::command]
fn get_status(app: State<App>) -> Status {
    let settings = app.settings.lock().unwrap().clone();
    Status {
        model_found: settings.model_path.is_file(),
        ffmpeg_found: audio::ffmpeg_works(&settings.ffmpeg()),
        data_dir: app.data_dir.to_string_lossy().into_owned(),
        current: app.worker.current(),
        settings,
    }
}

#[tauri::command]
fn save_settings(app: State<App>, settings: Settings) -> CmdResult<()> {
    settings.save(&app.data_dir).map_err(text)?;
    *app.settings.lock().unwrap() = settings;
    // 모델이 없어서 멈춰 있었다면 다시 시도한다.
    app.worker.wake();
    // 녹음 폴더가 바뀌었을 수 있다
    folders::kick();
    transcripts::kick();
    Ok(())
}

#[derive(Serialize)]
struct AddOutcome {
    added: usize,
    duplicates: usize,
    /// 등록하지 못한 파일과 그 이유
    failed: Vec<(String, String)>,
}

#[tauri::command]
fn add_files(app: State<App>, paths: Vec<String>) -> AddOutcome {
    let (ffmpeg, rules) = {
        let settings = app.settings.lock().unwrap();
        (settings.ffmpeg(), settings.rule_set())
    };
    let db = app.db.lock().unwrap();
    let mut outcome = AddOutcome {
        added: 0,
        duplicates: 0,
        failed: Vec::new(),
    };
    for path in paths {
        match pipeline::register_file(&db, &ffmpeg, PathBuf::from(&path).as_path(), &rules) {
            Ok((_, true)) => outcome.added += 1,
            Ok((_, false)) => outcome.duplicates += 1,
            Err(e) => outcome.failed.push((path, e.to_string())),
        }
    }
    drop(db);
    app.worker.wake();
    outcome
}

#[tauri::command]
fn list_recordings(app: State<App>) -> CmdResult<Vec<Recording>> {
    let mut list = app.db.lock().unwrap().recordings().map_err(text)?;
    if let Some(id) = app.worker.pending_delete() {
        list.retain(|r| r.id != id);
    }
    Ok(list)
}

#[tauri::command]
fn get_segments(app: State<App>, recording_id: i64) -> CmdResult<Vec<Segment>> {
    app.db.lock().unwrap().segments(recording_id).map_err(text)
}

#[tauri::command]
fn search(app: State<App>, query: String) -> CmdResult<Vec<SearchHit>> {
    app.db.lock().unwrap().search(&query, 200).map_err(text)
}

/// 지금 받아쓰는 녹음을 멈춘다. 진행 지점은 남는다.
#[tauri::command]
fn pause_current(app: State<App>) {
    app.worker.cancel_current();
}

/// 멈췄거나 실패한 녹음을 다시 대기열에 넣는다.
#[tauri::command]
fn requeue(app: State<App>, recording_id: i64) -> CmdResult<()> {
    app.db
        .lock()
        .unwrap()
        .set_status(recording_id, "queued", None)
        .map_err(text)?;
    app.worker.wake();
    Ok(())
}

/// 앱이 만든 소리 사본(audio 폴더 안)만 지운다. 원본 파일은 건드리지 않는다.
pub fn remove_archived_audio(data_dir: &std::path::Path, audio_path: Option<String>) {
    if let Some(path) = audio_path.map(PathBuf::from) {
        if path.starts_with(App::audio_dir(data_dir)) {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// 녹음을 지운다: 받아쓴 글·북마크·태그 연결과 앱이 만든 소리 사본까지.
/// 휴대폰에서 옮긴 원본 파일은 그대로 둔다.
/// 받아쓰는 중이면 멈추게 하고 바로 돌아온다: 멈추는 대로 받아쓰기 스레드가 지우고,
/// 그동안 목록에서는 숨긴다.
#[tauri::command]
fn delete_recording(app: State<App>, recording_id: i64) -> CmdResult<()> {
    // 녹음 폴더에 원본이 남아 있어도 다시 넣지 않도록 기억해 둔다
    let hash = app.db.lock().unwrap().recording(recording_id).map_err(text)?.hash;
    folders::dismiss(&app.data_dir, &hash);
    if app.worker.delete_when_stopped(recording_id) {
        return Ok(());
    }
    let audio = app
        .db
        .lock()
        .unwrap()
        .delete_recording(recording_id)
        .map_err(text)?;
    remove_archived_audio(&app.data_dir, audio);
    app.worker.wake();
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|handle| {
            let data_dir = handle.path().app_data_dir()?;
            std::fs::create_dir_all(App::audio_dir(&data_dir))?;
            // 보관함을 열기(구조 바꾸기) 전에 하루 한 번 사본을 남긴다. 실패해도 앱은 연다.
            let today = ewu_core::snapshot::today();
            if let Err(err) = ewu_core::snapshot::daily(
                &App::db_path(&data_dir),
                &data_dir.join("backups"),
                today,
                5,
            ) {
                eprintln!("[backup] 보관함 사본을 만들지 못했어요: {err}");
            }
            let db = Db::open(&App::db_path(&data_dir))?;
            let settings = Settings::load(&data_dir);
            let worker = Worker::spawn(handle.handle().clone(), data_dir.clone());
            handle.manage(App {
                data_dir,
                db: Mutex::new(db),
                settings: Mutex::new(settings),
                worker,
            });
            // 지난번에 끝내지 못한 작업을 이어간다.
            handle.state::<App>().worker.wake();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            save_settings,
            add_files,
            list_recordings,
            get_segments,
            search,
            pause_current,
            requeue,
            delete_recording,
            data::list_bookmarks,
            data::add_bookmark,
            data::update_bookmark,
            data::delete_bookmark,
            data::list_tags,
            data::recording_tags,
            data::all_recording_tags,
            data::attach_tag,
            data::detach_tag,
            data::filter_recordings,
            data::edit_segment,
            data::revert_segment,
            data::set_segment_speaker,
            data::swap_speakers,
            data::list_dictionary,
            data::add_dict_entry,
            data::update_dict_entry,
            data::delete_dict_entry,
            data::get_dict_auto_apply,
            data::set_dict_auto_apply,
            data::preview_dictionary,
            data::apply_dictionary,
            data::preview_replace,
            data::apply_replace,
            data::search_grouped,
            data::segment_context,
            data::contact_stats,
            data::daily_counts,
            data::export_recording,
            data::export_file_name,
            data::export_recording_to_file,
            jobs::get_queue,
            jobs::set_queue_order,
            jobs::prioritize,
            jobs::power_status,
            jobs::check_setup,
            jobs::list_models,
            jobs::model_size,
            jobs::download_model,
            jobs::cancel_model_download,
            jobs::delete_partial_model,
            jobs::run_benchmark,
            jobs::cancel_benchmark,
            folders::folder_status,
            folders::scan_folders_now,
            folders::source_exists,
            open_support,
            update::check_update,
            update::open_releases,
            transcripts::transcripts_held,
            transcripts::transcripts_backfill,
            names::filename_rules,
            names::check_filename_rule,
            names::preview_filename_rules,
            names::reapply_filename_rules,
        ])
        .run(tauri::generate_context!())
        .expect("앱을 시작할 수 없습니다");
}
