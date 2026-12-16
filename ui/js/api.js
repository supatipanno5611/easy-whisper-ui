// Tauri 경계. 다른 모듈은 window.__TAURI__ 를 직접 만지지 않고 여기만 쓴다.
// 백엔드에 명령이 늘면(2단계 data-api·jobs-api) 여기에 함수를 더한다.

const tauri = window.__TAURI__;

export const invoke = (cmd, args) => tauri.core.invoke(cmd, args);
export const listen = (event, handler) => tauri.event.listen(event, handler);
export const fileSrc = (path) => tauri.core.convertFileSrc(path);
export const openDialog = (options) => tauri.dialog.open(options);

// ---- 지금 있는 명령 ----
export const getStatus = () => invoke("get_status");
export const saveSettings = (settings) => invoke("save_settings", { settings });
export const addFiles = (paths) => invoke("add_files", { paths });
export const listRecordings = () => invoke("list_recordings");
export const getSegments = (recordingId) => invoke("get_segments", { recordingId });
export const search = (query) => invoke("search", { query });
export const pauseCurrent = () => invoke("pause_current");
export const requeue = (recordingId) => invoke("requeue", { recordingId });
export const deleteRecording = (recordingId) => invoke("delete_recording", { recordingId });

// ---- 백엔드 이벤트 ----
// segments: { recording_id, segments[] }    progress: { recording_id, done_ms, total_ms }
// recording-changed: id                     worker-error: string
// tauri://drag-drop: { paths[] }
export const EVENTS = {
  segments: "segments",
  progress: "progress",
  recordingChanged: "recording-changed",
  workerError: "worker-error",
  dragDrop: "tauri://drag-drop",
};

// ---- ui-listen ----
export const listBookmarks = (recordingId) => invoke("list_bookmarks", { recordingId });
export const addBookmark = (recordingId, atMs, note = null) => invoke("add_bookmark", { recordingId, atMs, note });
export const updateBookmark = (id, { atMs = null, note = null } = {}) => invoke("update_bookmark", { id, atMs, note });
export const deleteBookmark = (id) => invoke("delete_bookmark", { id });
export const editSegment = (segmentId, text) => invoke("edit_segment", { segmentId, text });
export const revertSegment = (segmentId) => invoke("revert_segment", { segmentId });
export const setSegmentSpeaker = (segmentId, speaker) => invoke("set_segment_speaker", { segmentId, speaker });
export const swapSpeakers = (recordingId) => invoke("swap_speakers", { recordingId });
export const listDictionary = () => invoke("list_dictionary");
export const addDictEntry = (wrong, right) => invoke("add_dict_entry", { wrong, right });
export const updateDictEntry = (id, wrong, right) => invoke("update_dict_entry", { id, wrong, right });
export const deleteDictEntry = (id) => invoke("delete_dict_entry", { id });
export const getDictAutoApply = () => invoke("get_dict_auto_apply");
export const setDictAutoApply = (on) => invoke("set_dict_auto_apply", { on });
export const previewDictionary = (recordingId = null) => invoke("preview_dictionary", { recordingId });
export const applyDictionary = (recordingId = null) => invoke("apply_dictionary", { recordingId });
export const previewReplace = (find, replace, recordingId = null) => invoke("preview_replace", { find, replace, recordingId });
export const applyReplace = (find, replace, recordingId = null) => invoke("apply_replace", { find, replace, recordingId });
// ---- ui-search ----
// 묶음 검색·맥락·집계·태그 (명령은 docs/redesign/data-api.md)
export const searchGrouped = (query) => invoke("search_grouped", { query });
export const segmentContext = (segmentId, n = 2) => invoke("segment_context", { segmentId, n });
export const contactStats = () => invoke("contact_stats");
export const dailyCounts = (from = null, to = null) => invoke("daily_counts", { from, to });
export const filterRecordings = (filter) => invoke("filter_recordings", { filter });
export const listTags = () => invoke("list_tags");
export const recordingTags = (recordingId) => invoke("recording_tags", { recordingId });
export const allRecordingTags = () => invoke("all_recording_tags");
export const attachTag = (recordingId, name) => invoke("attach_tag", { recordingId, name });
export const detachTag = (recordingId, name) => invoke("detach_tag", { recordingId, name });
// ---- ui-jobs ----
// 대기열·전원·준비 상태·모델·속도 재기·녹음 폴더 (docs/redesign/jobs-api.md), 내보내기 (data-api.md)
export const saveDialog = (options) => tauri.dialog.save(options);
export const getQueue = () => invoke("get_queue");
export const setQueueOrder = (ids) => invoke("set_queue_order", { ids });
export const prioritize = (recordingId) => invoke("prioritize", { recordingId });
export const powerStatus = () => invoke("power_status");
export const checkSetup = () => invoke("check_setup");
export const listModels = () => invoke("list_models");
export const modelSize = (model) => invoke("model_size", { model });
export const downloadModel = (model) => invoke("download_model", { model });
export const cancelModelDownload = () => invoke("cancel_model_download");
export const deletePartialModel = (model) => invoke("delete_partial_model", { model });
export const runBenchmark = (args = {}) => invoke("run_benchmark", args);
export const cancelBenchmark = () => invoke("cancel_benchmark");
export const folderStatus = () => invoke("folder_status");
export const scanFoldersNow = () => invoke("scan_folders_now");
export const transcriptsHeld = () => invoke("transcripts_held");
export const openSupport = () => invoke("open_support");
export const checkUpdate = () => invoke("check_update");
export const openReleases = () => invoke("open_releases");
export const transcriptsBackfill = () => invoke("transcripts_backfill");
// 파일 이름 규칙 (src-tauri/src/names.rs)
export const filenameRules = () => invoke("filename_rules");
export const checkFilenameRule = (regex) => invoke("check_filename_rule", { regex });
export const previewFilenameRules = (rules) => invoke("preview_filename_rules", { rules });
export const reapplyFilenameRules = () => invoke("reapply_filename_rules");
export const sourceExists = (path) => invoke("source_exists", { path });
export const exportFileName = (recordingId, format) => invoke("export_file_name", { recordingId, format });
export const exportRecordingToFile = (recordingId, format, path) =>
  invoke("export_recording_to_file", { recordingId, format, path });
export const JOB_EVENTS = {
  workerState: "worker-state",
  queueChanged: "queue-changed",
  queueFinished: "queue-finished",
  powerChanged: "power-changed",
  modelDownload: "model-download",
  settingsChanged: "settings-changed",
  folderRecordingsAdded: "folder-recordings-added",
  folderAddFailed: "folder-add-failed",
  transcriptsFailed: "transcripts-failed",
};
