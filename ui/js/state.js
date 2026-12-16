// 앱 상태와, 상태를 바꾸는 동작(백엔드에서 받아 오기). 화면은 bus 소식을 듣고 그린다.
import * as api from "./api.js";
import { emit } from "./bus.js";

export const state = {
  recordings: [],
  selectedId: null,
  segments: [], // 고른 녹음의 구간 (시작 시각 순)
  activeIndex: -1,
  status: null,
  filter: "all", // all | active | failed
};

export function selected() {
  return state.recordings.find((r) => r.id === state.selectedId) || null;
}

export function recordingById(id) {
  return state.recordings.find((r) => r.id === id) || null;
}

export async function refreshRecordings() {
  state.recordings = await api.listRecordings();
  emit("recordings");
}

let selectSeq = 0;
/** 녹음을 고른다. seekMs 를 주면 그 시각의 행으로 옮긴다. */
export async function selectRecording(id, seekMs = null) {
  const seq = ++selectSeq;
  const changed = id !== state.selectedId;
  state.selectedId = id;
  emit("select", { id, seekMs, changed });
  const segments = await api.getSegments(id);
  if (seq !== selectSeq) return; // 그사이 다른 녹음을 골랐다
  state.segments = segments;
  state.activeIndex = -1;
  emit("segments", { seekMs });
}

export async function refreshStatus() {
  state.status = await api.getStatus();
  emit("status");
  return state.status;
}

/** 재생 시각에 해당하는 구간: 시작 시각이 그 시각 이하인 마지막 구간. 없으면 -1. */
export function indexAt(ms) {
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

export function setActive(index, reason) {
  if (index === state.activeIndex) return;
  state.activeIndex = index;
  emit("active-row", { index, reason });
}
