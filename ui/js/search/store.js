// ui-search 공용: 태그 캐시와 작은 도우미. 태그가 바뀌면 bus "tags" 를 낸다.
import * as api from "../api.js";
import { emit } from "../bus.js";
import { el } from "../dom.js";

const byRecording = new Map(); // recording_id → string[] (이름 순)
let allTags = []; // { name, count }[] 많이 쓴 순

export function tagsOf(recordingId) {
  return byRecording.get(recordingId) || [];
}

export function tagList() {
  return allTags;
}

export function hasTag(recordingId, name) {
  const lower = name.toLowerCase();
  return tagsOf(recordingId).some((t) => t.toLowerCase() === lower);
}

/** 백엔드에서 태그를 다시 받아 온다. 끝나면 bus "tags". */
export async function refreshTags() {
  try {
    const [pairs, list] = await Promise.all([api.allRecordingTags(), api.listTags()]);
    byRecording.clear();
    for (const { recording_id, tag } of pairs) {
      if (!byRecording.has(recording_id)) byRecording.set(recording_id, []);
      byRecording.get(recording_id).push(tag);
    }
    for (const list of byRecording.values()) list.sort((a, b) => a.localeCompare(b, "ko"));
    allTags = list;
  } catch (err) {
    console.warn("[ui-search] 태그를 읽지 못했습니다:", err);
  }
  emit("tags");
}

export async function attachTag(recordingId, name) {
  await api.attachTag(recordingId, name);
  await refreshTags();
}

export async function detachTag(recordingId, name) {
  await api.detachTag(recordingId, name);
  await refreshTags();
}

/** "#계약" 칩 (읽기 전용). */
export function tagChip(name) {
  return el("span", "tag-chip", `#${name}`);
}

/** 띄어쓰기로 나눈 낱말(또는 exact 면 전체)을 모두 <mark> 로 감싼다. */
export function markWords(text, query, exact = false) {
  const span = el("span", "text");
  const words = (exact ? [query] : query.split(/\s+/)).map((w) => w.toLowerCase()).filter(Boolean);
  if (!words.length) {
    span.textContent = text;
    return span;
  }
  const lower = text.toLowerCase();
  // 겹치는 구간을 합친 표시 범위
  const ranges = [];
  for (const w of words) {
    let at = 0;
    while ((at = lower.indexOf(w, at)) >= 0) {
      ranges.push([at, at + w.length]);
      at += w.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  let pos = 0;
  for (const [s, e] of ranges) {
    if (e <= pos) continue;
    const start = Math.max(s, pos);
    span.append(text.slice(pos, start), el("mark", "", text.slice(start, e)));
    pos = e;
  }
  span.append(text.slice(pos));
  return span;
}

const pad = (n) => String(n).padStart(2, "0");
/** Date → "YYYY-MM-DD" (현지) */
export function ymd(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 작은 떠 있는 상자. anchor 아래에 띄우고 바깥을 누르거나 Esc 면 닫힌다. */
export function openPopover(anchor, content, { onClose } = {}) {
  closePopover();
  const pop = el("div", "popover");
  pop.setAttribute("role", "dialog");
  pop.append(content);
  document.body.append(pop);
  const r = anchor.getBoundingClientRect();
  const left = Math.min(r.left, window.innerWidth - pop.offsetWidth - 8);
  pop.style.left = `${Math.max(8, left)}px`;
  pop.style.top = `${r.bottom + 6}px`;
  const outside = (event) => {
    if (!pop.contains(event.target) && !anchor.contains(event.target)) closePopover();
  };
  const key = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closePopover();
      anchor.focus();
    }
  };
  setTimeout(() => document.addEventListener("pointerdown", outside, true));
  pop.addEventListener("keydown", key);
  current = { pop, cleanup: () => document.removeEventListener("pointerdown", outside, true), onClose };
  return pop;
}

let current = null;
export function closePopover() {
  if (!current) return;
  const { pop, cleanup, onClose } = current;
  current = null;
  cleanup();
  pop.remove();
  onClose?.();
}
