// 듣기 모드(ui-listen) 모듈들이 함께 쓰는 것: 설정, 구간 새로 받기, 파형 표시 모으기.
import * as api from "../api.js";
import { emit } from "../bus.js";
import { state, selected, indexAt, setActive } from "../state.js";
import * as player from "../player.js";
import { resumeFollow } from "../transcript.js";

// ---------- 설정 (localStorage "ewu.listen") ----------

const PREFS_KEY = "ewu.listen";
const DEFAULTS = { dimLowConfidence: true, lowConfidence: 0.5, reading: false, panel: false };

export function listenPrefs() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
  } catch {
    return { ...DEFAULTS };
  }
}

export function setListenPref(key, value) {
  const prefs = listenPrefs();
  prefs[key] = value;
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  emit("listen-prefs", prefs);
  return prefs;
}

// ---------- 구간 ----------

/** 고른 녹음의 구간을 다시 받아 그린다(찾아 바꾸기·사전 적용·화자 바꾸기 뒤). 현재 행은 그대로. */
export async function reloadSegments() {
  const id = state.selectedId;
  if (id == null) return;
  const segments = await api.getSegments(id);
  if (id !== state.selectedId) return;
  state.segments = segments;
  if (state.activeIndex >= segments.length) state.activeIndex = -1;
  emit("segments", { seekMs: null });
}

/** 구간 하나를 서버가 돌려준 새 값으로 바꾸고 그 행만 다시 그린다. */
export function replaceSegment(updated, refreshRow) {
  const index = state.segments.findIndex((s) => s.id === updated.id);
  if (index < 0) return -1;
  state.segments[index] = updated;
  refreshRow(index);
  emit("segment-changed", { index, segment: updated });
  return index;
}

/** 지금 듣는 위치(ms). 오디오가 없으면 현재 행의 시작, 그것도 없으면 0. */
export function hereMs() {
  if (player.hasAudio()) return player.currentMs();
  const seg = state.segments[state.activeIndex];
  return seg ? seg.start_ms : 0;
}

/** ms 위치로 가서 그 행을 보여 준다. */
export function goTo(ms, { play = false } = {}) {
  const index = indexAt(ms);
  resumeFollow(false);
  if (index >= 0) {
    if (index === state.activeIndex) setActive(-1, "seek");
    setActive(index, "seek");
  }
  player.seek(ms, { play });
}

// ---------- 파형 표시 ----------
// 여러 모듈(북마크, 녹음 안 찾기)이 자기 몫을 넣으면 합쳐서 player.setMarkers 로 넘긴다.

const markerSources = new Map(); // name → [{ ms, kind, color }]

function cssColor(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export function markerColor(kind) {
  // 북마크는 파란색(--accent), 찾은 곳은 잘 안 들린 부분 밑줄과 같은 색(--low-conf)
  return kind === "bookmark" ? cssColor("--accent", "#2d5be3") : cssColor("--low-conf", "#b06a00");
}

export function setMarkerSource(name, list) {
  markerSources.set(name, list || []);
  pushMarkers();
}

export function pushMarkers() {
  const all = [];
  // 검색 위치를 먼저, 북마크를 나중에 그려 북마크가 위에 보이게 한다.
  for (const name of ["find", "bookmarks"]) {
    for (const m of markerSources.get(name) || []) all.push({ ...m, color: markerColor(m.kind) });
  }
  player.setMarkers(all);
}

/** 지금 고른 녹음 (없으면 null) */
export { selected };
