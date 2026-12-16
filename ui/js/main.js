// 시작점. 화면 설정을 먼저 적용하고, 모듈을 켜고, 백엔드 이벤트를 상태·bus 로 옮긴다.
import * as api from "./api.js";
import { emit } from "./bus.js";
import { state, refreshRecordings, refreshStatus } from "./state.js";
import { applyPrefs, loadPrefs } from "./prefs.js";
import { initNotice, showNotice } from "./notice.js";
import { initList } from "./list.js";
import { initRail } from "./rail.js";
import { initUpdate } from "./update.js";
import { initDelete } from "./delete.js";
import { initFolders } from "./folders.js";
import { initFilenames } from "./filenames.js";
import { initTranscripts } from "./transcripts.js";
import { initTour } from "./tour.js";
import { initPlayer } from "./player.js";
import { initTranscript } from "./transcript.js";
import { initSearch } from "./search.js";
import { initSettings } from "./settings.js";
import { initShortcuts } from "./shortcuts.js";
import { initFiles } from "./files.js";
import { initListen } from "./listen/index.js";
import { initSearchUi } from "./search/index.js";
import { initJobs } from "./jobs/index.js";
import { registerCommand } from "./search/palette.js";
import { registerJobCommands } from "./jobs/commands.js";

applyPrefs(loadPrefs());

initNotice();
initList();
initRail();
initUpdate();
initPlayer();
initTranscript();
initSearch();
initSettings();
initShortcuts();
initFiles();
initListen();
initSearchUi();
initJobs();
initDelete();
initFolders();
initFilenames();
initTranscripts();
initTour();
// ui-jobs 명령을 팔레트에 넣는다 (이름이 다른 필드를 맞춘다: title→label, enabled→when)
registerCommand({ id: "recording.delete", label: "이 녹음 지우기", keywords: "삭제 지우기 delete", group: "녹음", when: () => state.selectedId != null, run: async () => (await import("./delete.js")).askDelete() });
registerJobCommands((c) => registerCommand({ ...c, label: c.title, when: c.enabled, group: "작업" }));

// ---------- 백엔드 이벤트 → 상태 ----------

api.listen(api.EVENTS.segments, (event) => {
  const { recording_id, segments } = event.payload;
  if (recording_id !== state.selectedId) return;
  const offset = state.segments.length;
  state.segments.push(...segments);
  emit("segments-added", { offset, segments });
});

api.listen(api.EVENTS.progress, (event) => {
  const { recording_id, done_ms } = event.payload;
  const rec = state.recordings.find((r) => r.id === recording_id);
  if (!rec) return;
  rec.progress_ms = done_ms;
  emit("progress", { id: recording_id, doneMs: done_ms });
});

api.listen(api.EVENTS.recordingChanged, () => refreshRecordings());
api.listen(api.EVENTS.workerError, (event) => {
  refreshStatus();
  showNotice(String(event.payload));
});

refreshRecordings();
refreshStatus();
