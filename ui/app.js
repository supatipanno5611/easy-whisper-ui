"use strict";

const { invoke, convertFileSrc } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { open } = window.__TAURI__.dialog;

const $ = (id) => document.getElementById(id);
const el = (tag, className, text) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
};

const STATUS_LABEL = {
  queued: "대기",
  running: "받아쓰는 중",
  paused: "멈춤",
  done: "완료",
  failed: "실패",
};

const state = {
  recordings: [],
  selectedId: null,
  segments: [], // 선택한 통화의 구간 (시작 시각 순)
  activeIndex: -1,
  status: null,
  draft: null, // 설정 창에서 편집 중인 값
};

function clock(ms) {
  const s = Math.floor(ms / 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

function displayName(rec) {
  return rec.contact || rec.file_name;
}

function selected() {
  return state.recordings.find((r) => r.id === state.selectedId) || null;
}

// ---------- 목록 ----------

async function refreshRecordings() {
  state.recordings = await invoke("list_recordings");
  renderRecordings();
  renderHead();
}

function statusText(rec) {
  if (rec.status === "running" || rec.status === "paused") {
    const percent = rec.duration_ms > 0 ? Math.floor((rec.progress_ms / rec.duration_ms) * 100) : 0;
    return `${STATUS_LABEL[rec.status]} ${percent}%`;
  }
  return STATUS_LABEL[rec.status] || rec.status;
}

function renderRecordings() {
  const list = $("recordings");
  list.replaceChildren(
    ...state.recordings.map((rec) => {
      const li = el("li", rec.id === state.selectedId ? "selected" : "");
      li.append(el("div", "name", displayName(rec)));
      const sub = el("div", "sub");
      sub.append(
        el("span", "", `${rec.recorded_at ? rec.recorded_at.slice(0, 16) : ""} · ${clock(rec.duration_ms)}`),
        el("span", `state-${rec.status}`, statusText(rec)),
      );
      li.append(sub);
      li.addEventListener("click", () => selectRecording(rec.id));
      return li;
    }),
  );
  $("empty").hidden = state.recordings.length > 0;
}

// ---------- 본문 ----------

async function selectRecording(id, seekMs = null) {
  $("search").value = "";
  state.selectedId = id;
  state.segments = await invoke("get_segments", { recordingId: id });
  state.activeIndex = -1;
  renderRecordings();
  renderHead(true);
  renderRows();
  if (seekMs != null) {
    const index = state.segments.findIndex((s) => s.start_ms === seekMs);
    if (index >= 0) {
      setActive(index, true);
      seek(seekMs, false);
    }
  }
}

function renderHead(reloadAudio = false) {
  const rec = selected();
  $("detail-head").hidden = !rec;
  $("detail-empty").hidden = !!rec;
  if (!rec) return;

  $("title").textContent = displayName(rec);
  const parts = [rec.recorded_at, clock(rec.duration_ms), STATUS_LABEL[rec.status]];
  if (rec.contact) parts.push(rec.file_name);
  $("meta").textContent = parts.filter(Boolean).join(" · ");

  const progress = $("progress");
  progress.hidden = rec.status === "done" || rec.status === "failed";
  progress.max = Math.max(rec.duration_ms, 1);
  progress.value = rec.progress_ms;

  $("error").hidden = !rec.error;
  $("error").textContent = rec.error || "";

  const toggle = $("toggle-run");
  toggle.hidden = !["running", "paused", "failed"].includes(rec.status);
  toggle.textContent = rec.status === "running" ? "멈추기" : rec.status === "paused" ? "이어서 하기" : "다시 시도";

  const player = $("player");
  player.hidden = !rec.audio_path;
  if (rec.audio_path && (reloadAudio || !player.getAttribute("src"))) {
    player.src = convertFileSrc(rec.audio_path);
  } else if (!rec.audio_path) {
    player.removeAttribute("src");
  }
}

function rowFor(segment, index) {
  const li = el("li");
  li.append(el("time", "", clock(segment.start_ms)), el("span", "text", segment.text));
  li.addEventListener("click", () => {
    setActive(index, false);
    seek(segment.start_ms, true);
  });
  return li;
}

function renderRows() {
  $("rows").replaceChildren(...state.segments.map(rowFor));
}

function setActive(index, scroll) {
  if (index === state.activeIndex) return;
  const rows = $("rows").children;
  rows[state.activeIndex]?.classList.remove("active");
  state.activeIndex = index;
  const row = rows[index];
  if (!row) return;
  row.classList.add("active");
  if (scroll) row.scrollIntoView({ block: "center", behavior: "smooth" });
}

function seek(ms, play) {
  const player = $("player");
  if (player.hidden) return;
  player.currentTime = ms / 1000;
  if (play) player.play();
}

/** 재생 시각에 해당하는 구간: 시작 시각이 그 시각 이하인 마지막 구간. */
function indexAt(ms) {
  let lo = 0;
  let hi = state.segments.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (state.segments[mid].start_ms <= ms) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

$("player").addEventListener("timeupdate", () => {
  if ($("search").value.trim()) return;
  const index = indexAt($("player").currentTime * 1000);
  if (index >= 0) setActive(index, true);
});

$("toggle-run").addEventListener("click", async () => {
  const rec = selected();
  if (!rec) return;
  if (rec.status === "running") await invoke("pause_current");
  else await invoke("requeue", { recordingId: rec.id });
  await refreshRecordings();
});

// ---------- 검색 ----------

function highlighted(text, query) {
  const span = el("span", "text");
  const at = text.toLowerCase().indexOf(query.toLowerCase());
  if (at < 0) {
    span.textContent = text;
    return span;
  }
  span.append(text.slice(0, at), el("mark", "", text.slice(at, at + query.length)), text.slice(at + query.length));
  return span;
}

let searchTimer = 0;
$("search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 200);
});

async function runSearch() {
  const query = $("search").value.trim();
  if (!query) {
    if (state.selectedId != null) await selectRecording(state.selectedId);
    else {
      $("rows").replaceChildren();
      $("detail-empty").hidden = false;
    }
    return;
  }
  const hits = await invoke("search", { query });
  if ($("search").value.trim() !== query) return; // 그사이 입력이 바뀌었다
  $("detail-head").hidden = true;
  $("detail-empty").hidden = hits.length > 0;
  $("detail-empty").textContent = hits.length ? "" : `"${query}"에 해당하는 내용이 없습니다.`;
  $("rows").replaceChildren(
    ...hits.map((hit) => {
      const li = el("li");
      const body = el("span", "text");
      const where = el("span", "where", `${hit.contact || hit.file_name} · ${hit.recorded_at ? hit.recorded_at.slice(0, 16) : ""}`);
      body.append(where, highlighted(hit.segment.text, query));
      li.append(el("time", "", clock(hit.segment.start_ms)), body);
      li.addEventListener("click", () => selectRecording(hit.segment.recording_id, hit.segment.start_ms));
      return li;
    }),
  );
}

// ---------- 파일 추가 ----------

async function addPaths(paths) {
  if (!paths.length) return;
  const outcome = await invoke("add_files", { paths });
  const notes = [];
  if (outcome.added) notes.push(`${outcome.added}개 추가`);
  if (outcome.duplicates) notes.push(`${outcome.duplicates}개는 이미 있음`);
  if (outcome.failed.length) {
    const [path, reason] = outcome.failed[0];
    notes.push(`${outcome.failed.length}개 실패 (${path.split(/[\\/]/).pop()}: ${reason})`);
  }
  await refreshRecordings();
  await refreshStatus(notes.join(", "));
}

$("add").addEventListener("click", async () => {
  const picked = await open({ multiple: true, title: "음성 파일 선택" });
  if (picked) await addPaths(Array.isArray(picked) ? picked : [picked]);
});

listen("tauri://drag-drop", (event) => addPaths(event.payload.paths || []));

// ---------- 상태 알림과 설정 ----------

async function refreshStatus(extra = "") {
  state.status = await invoke("get_status");
  const problems = [];
  if (!state.status.model_found) problems.push("모델 파일이 없습니다. 설정에서 모델 파일을 지정하세요.");
  if (!state.status.ffmpeg_found) problems.push("ffmpeg를 찾을 수 없습니다. 설치하거나 설정에서 위치를 지정하세요.");
  if (extra) problems.push(extra);
  $("notice").hidden = problems.length === 0;
  $("notice").textContent = problems.join(" ");
}

function showDraft() {
  $("model-path").value = state.draft.model_path;
  $("ffmpeg-path").value = state.draft.ffmpeg_path || "";
  $("language").value = state.draft.language;
}

$("open-settings").addEventListener("click", async () => {
  await refreshStatus();
  state.draft = { ...state.status.settings };
  showDraft();
  $("data-dir").textContent = `자료 폴더: ${state.status.data_dir}`;
  $("settings").showModal();
});

$("pick-model").addEventListener("click", async () => {
  const path = await open({ title: "모델 파일 선택", filters: [{ name: "Whisper 모델", extensions: ["bin"] }] });
  if (path) {
    state.draft.model_path = path;
    showDraft();
  }
});

$("pick-ffmpeg").addEventListener("click", async () => {
  const path = await open({ title: "ffmpeg 실행 파일 선택" });
  if (path) {
    state.draft.ffmpeg_path = path;
    showDraft();
  }
});

$("clear-ffmpeg").addEventListener("click", () => {
  state.draft.ffmpeg_path = null;
  showDraft();
});

$("cancel-settings").addEventListener("click", () => $("settings").close());

$("save-settings").addEventListener("click", async () => {
  state.draft.language = $("language").value;
  await invoke("save_settings", { settings: state.draft });
  $("settings").close();
  await refreshStatus();
});

// ---------- 받아쓰기 진행 소식 ----------

listen("segments", (event) => {
  const { recording_id, segments } = event.payload;
  if (recording_id !== state.selectedId || $("search").value.trim()) return;
  const offset = state.segments.length;
  state.segments.push(...segments);
  $("rows").append(...segments.map((segment, i) => rowFor(segment, offset + i)));
});

listen("progress", (event) => {
  const { recording_id, done_ms } = event.payload;
  const rec = state.recordings.find((r) => r.id === recording_id);
  if (!rec) return;
  rec.progress_ms = done_ms;
  renderRecordings();
  if (recording_id === state.selectedId) $("progress").value = done_ms;
});

listen("recording-changed", refreshRecordings);
listen("worker-error", (event) => refreshStatus(String(event.payload)));

refreshRecordings();
refreshStatus();
