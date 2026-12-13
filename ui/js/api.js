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

// ---- ui-jobs ----
// 대기열·전원·준비 상태·모델·속도 재기·SD (docs/redesign/jobs-api.md), 내보내기 (data-api.md)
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
export const listRemovableDrives = () => invoke("list_removable_drives");
export const scanSd = (root) => invoke("scan_sd", root ? { root } : {});
export const importSdFiles = (paths) => invoke("import_sd_files", { paths });
export const deleteSdFiles = (paths) => invoke("delete_sd_files", { paths, confirm: true });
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
  removableDrives: "removable-drives",
  sdNewRecordings: "sd-new-recordings",
  sdImportProgress: "sd-import-progress",
};
