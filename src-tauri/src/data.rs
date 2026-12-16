//! 데이터 명령: 북마크·태그·행 수정·단어 사전·찾아 바꾸기·검색·집계·내보내기.
//!
//! 명령 이름, 인자, 반환 모양은 `docs/redesign/data-api.md` 에 정리해 둔다.
//! 인자 이름은 JS에서 camelCase(`recordingId`)로 넘긴다. 반환 JSON 필드는 snake_case.

use std::path::PathBuf;

use ewu_core::db::{
    Bookmark, ContactStat, DayCount, DictEntry, DictPreview, Recording, RecordingFilter,
    ReplacePreview, SearchQuery, SearchResults, Segment, TagCount,
};
use ewu_core::export::{self, Format};
use serde::Serialize;
use tauri::State;

use crate::App;

type CmdResult<T> = Result<T, String>;

fn text<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

// ---------- 북마크 ----------

#[tauri::command]
pub fn list_bookmarks(app: State<App>, recording_id: i64) -> CmdResult<Vec<Bookmark>> {
    app.db.lock().unwrap().bookmarks(recording_id).map_err(text)
}

#[tauri::command]
pub fn add_bookmark(
    app: State<App>,
    recording_id: i64,
    at_ms: i64,
    note: Option<String>,
) -> CmdResult<Bookmark> {
    app.db
        .lock()
        .unwrap()
        .add_bookmark(recording_id, at_ms, note.as_deref().unwrap_or(""))
        .map_err(text)
}

#[tauri::command]
pub fn update_bookmark(
    app: State<App>,
    id: i64,
    at_ms: Option<i64>,
    note: Option<String>,
) -> CmdResult<Bookmark> {
    app.db
        .lock()
        .unwrap()
        .update_bookmark(id, at_ms, note.as_deref())
        .map_err(text)
}

#[tauri::command]
pub fn delete_bookmark(app: State<App>, id: i64) -> CmdResult<()> {
    app.db.lock().unwrap().delete_bookmark(id).map_err(text)
}

// ---------- 태그 ----------

#[tauri::command]
pub fn list_tags(app: State<App>) -> CmdResult<Vec<TagCount>> {
    app.db.lock().unwrap().tag_counts().map_err(text)
}

#[tauri::command]
pub fn recording_tags(app: State<App>, recording_id: i64) -> CmdResult<Vec<String>> {
    app.db.lock().unwrap().tags_for(recording_id).map_err(text)
}

#[derive(Serialize)]
pub struct RecordingTag {
    recording_id: i64,
    tag: String,
}

#[tauri::command]
pub fn all_recording_tags(app: State<App>) -> CmdResult<Vec<RecordingTag>> {
    Ok(app
        .db
        .lock()
        .unwrap()
        .all_recording_tags()
        .map_err(text)?
        .into_iter()
        .map(|(recording_id, tag)| RecordingTag { recording_id, tag })
        .collect())
}

/// 붙인 뒤 그 통화의 태그 목록을 돌려준다.
#[tauri::command]
pub fn attach_tag(app: State<App>, recording_id: i64, name: String) -> CmdResult<Vec<String>> {
    let db = app.db.lock().unwrap();
    db.attach_tag(recording_id, &name).map_err(text)?;
    db.tags_for(recording_id).map_err(text)
}

/// 뗀 뒤 그 통화의 태그 목록을 돌려준다.
#[tauri::command]
pub fn detach_tag(app: State<App>, recording_id: i64, name: String) -> CmdResult<Vec<String>> {
    let db = app.db.lock().unwrap();
    db.detach_tag(recording_id, &name).map_err(text)?;
    db.tags_for(recording_id).map_err(text)
}

#[tauri::command]
pub fn filter_recordings(app: State<App>, filter: RecordingFilter) -> CmdResult<Vec<Recording>> {
    app.db.lock().unwrap().recordings_filtered(&filter).map_err(text)
}

// ---------- 행 수정·화자 ----------

#[tauri::command]
pub fn edit_segment(app: State<App>, segment_id: i64, text: String) -> CmdResult<Segment> {
    let result = app.db.lock().unwrap().edit_segment(segment_id, &text).map_err(self::text);
    crate::transcripts::kick();
    result
}

#[tauri::command]
pub fn revert_segment(app: State<App>, segment_id: i64) -> CmdResult<Segment> {
    let result = app.db.lock().unwrap().revert_segment(segment_id).map_err(text);
    crate::transcripts::kick();
    result
}

#[tauri::command]
pub fn set_segment_speaker(
    app: State<App>,
    segment_id: i64,
    speaker: Option<String>,
) -> CmdResult<Segment> {
    let result = app.db.lock().unwrap().set_segment_speaker(segment_id, speaker.as_deref()).map_err(text);
    crate::transcripts::kick();
    result
}

#[tauri::command]
pub fn swap_speakers(app: State<App>, recording_id: i64) -> CmdResult<i64> {
    let result = app.db.lock().unwrap().swap_speakers(recording_id).map_err(text);
    crate::transcripts::kick();
    result
}

// ---------- 단어 사전 ----------

#[tauri::command]
pub fn list_dictionary(app: State<App>) -> CmdResult<Vec<DictEntry>> {
    app.db.lock().unwrap().dictionary().map_err(text)
}

#[tauri::command]
pub fn add_dict_entry(app: State<App>, wrong: String, right: String) -> CmdResult<DictEntry> {
    app.db.lock().unwrap().add_dict_entry(&wrong, &right).map_err(text)
}

#[tauri::command]
pub fn update_dict_entry(
    app: State<App>,
    id: i64,
    wrong: String,
    right: String,
) -> CmdResult<DictEntry> {
    app.db
        .lock()
        .unwrap()
        .update_dict_entry(id, &wrong, &right)
        .map_err(text)
}

#[tauri::command]
pub fn delete_dict_entry(app: State<App>, id: i64) -> CmdResult<()> {
    app.db.lock().unwrap().delete_dict_entry(id).map_err(text)
}

#[tauri::command]
pub fn get_dict_auto_apply(app: State<App>) -> CmdResult<bool> {
    app.db.lock().unwrap().dict_auto_apply().map_err(text)
}

#[tauri::command]
pub fn set_dict_auto_apply(app: State<App>, on: bool) -> CmdResult<()> {
    app.db.lock().unwrap().set_dict_auto_apply(on).map_err(text)
}

#[tauri::command]
pub fn preview_dictionary(app: State<App>, recording_id: Option<i64>) -> CmdResult<DictPreview> {
    app.db.lock().unwrap().dict_preview(recording_id).map_err(text)
}

#[tauri::command]
pub fn apply_dictionary(app: State<App>, recording_id: Option<i64>) -> CmdResult<i64> {
    let result = app.db.lock().unwrap().dict_apply(recording_id).map_err(text);
    crate::transcripts::kick();
    result
}

// ---------- 찾아 바꾸기 ----------

#[tauri::command]
pub fn preview_replace(
    app: State<App>,
    find: String,
    replace: String,
    recording_id: Option<i64>,
) -> CmdResult<ReplacePreview> {
    app.db
        .lock()
        .unwrap()
        .replace_preview(&find, &replace, recording_id)
        .map_err(text)
}

#[tauri::command]
pub fn apply_replace(
    app: State<App>,
    find: String,
    replace: String,
    recording_id: Option<i64>,
) -> CmdResult<i64> {
    let result = app.db
        .lock()
        .unwrap()
        .replace_apply(&find, &replace, recording_id)
        .map_err(text);
    crate::transcripts::kick();
    result
}

// ---------- 검색 ----------

#[tauri::command]
pub fn search_grouped(app: State<App>, query: SearchQuery) -> CmdResult<SearchResults> {
    app.db.lock().unwrap().search_grouped(&query).map_err(text)
}

#[tauri::command]
pub fn segment_context(app: State<App>, segment_id: i64, n: Option<i64>) -> CmdResult<Vec<Segment>> {
    app.db
        .lock()
        .unwrap()
        .segment_context(segment_id, n.unwrap_or(2))
        .map_err(text)
}

// ---------- 집계 ----------

#[tauri::command]
pub fn contact_stats(app: State<App>) -> CmdResult<Vec<ContactStat>> {
    app.db.lock().unwrap().contact_stats().map_err(text)
}

#[tauri::command]
pub fn daily_counts(
    app: State<App>,
    from: Option<String>,
    to: Option<String>,
) -> CmdResult<Vec<DayCount>> {
    app.db
        .lock()
        .unwrap()
        .daily_counts(from.as_deref(), to.as_deref())
        .map_err(text)
}

// ---------- 내보내기 ----------

#[tauri::command]
pub fn export_recording(app: State<App>, recording_id: i64, format: String) -> CmdResult<String> {
    let format = Format::parse(&format).map_err(text)?;
    export::export(&app.db.lock().unwrap(), recording_id, format).map_err(text)
}

/// 저장 대화상자에 넣을 기본 파일 이름: 원본 파일명의 확장자만 바꾼다.
#[tauri::command]
pub fn export_file_name(app: State<App>, recording_id: i64, format: String) -> CmdResult<String> {
    let format = Format::parse(&format).map_err(text)?;
    let rec = app.db.lock().unwrap().recording(recording_id).map_err(text)?;
    let stem = std::path::Path::new(&rec.file_name)
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("녹음 {recording_id}"));
    Ok(format!("{stem}.{}", format.extension()))
}

#[tauri::command]
pub fn export_recording_to_file(
    app: State<App>,
    recording_id: i64,
    format: String,
    path: String,
) -> CmdResult<()> {
    let format = Format::parse(&format).map_err(text)?;
    export::export_to_file(
        &app.db.lock().unwrap(),
        recording_id,
        format,
        &PathBuf::from(path),
    )
    .map_err(text)
}
