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
