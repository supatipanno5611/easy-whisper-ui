// 본문(녹음 하나): 제목·메타, 받아쓴 행, 현재 행, 받아쓰기 진행 행, 따라가기와 "현재 위치로".
import { $, el, toast } from "./dom.js";
import { on } from "./bus.js";
import * as api from "./api.js";
import { state, selected, indexAt, setActive, refreshRecordings } from "./state.js";
import { clock, displayName, fullDate, longDuration, parseLocal, percent } from "./format.js";
import * as player from "./player.js";
import { currentView, showView } from "./views.js";

// ---------- 확장 지점 (2단계) ----------

const rowDecorators = [];
/** 행을 만들 때마다 불린다: fn(li, segment, index). 북마크·확신도·화자 표시 등을 붙인다. */
export function registerRowDecorator(fn) {
  rowDecorators.push(fn);
  if (state.segments.length) renderRows();
}

const progressSuffixes = [];
/** 진행 행 끝에 덧붙일 말: fn(rec) → string|null (예: "남은 시간 약 6분"). */
export function registerProgressSuffix(fn) {
  progressSuffixes.push(fn);
  renderProgressRow();
}

/** 지금 화면에 그려진 행 요소들 (진행 행 제외). */
export function rowElements() {
  return [...$("rows").querySelectorAll(":scope > li.row")];
}

/** 행 하나를 다시 그린다 (구간 내용이 바뀌었을 때). */
export function refreshRow(index) {
  const old = rowElements()[index];
  if (old) old.replaceWith(rowFor(state.segments[index], index));
}

// ---------- 머리 ----------

function renderHead() {
  const rec = selected();
  $("detail-head").hidden = !rec;
  $("detail-empty").hidden = !!rec;
  if (!rec) return;

  $("title").textContent = displayName(rec);
  // 시안 A: 날짜 · 길이만. 파일 이름은 마우스를 올리면 보인다. 상태는 아래 진행 문장이 말한다.
  const parts = [fullDate(parseLocal(rec.recorded_at)), longDuration(rec.duration_ms)];
  $("meta").textContent = parts.filter(Boolean).join(" · ");
  $("meta").title = rec.file_name;

  $("error").hidden = !rec.error;
  $("error").textContent = rec.error || "";

  const toggle = $("toggle-run");
  toggle.hidden = !["running", "paused", "failed"].includes(rec.status);
  toggle.textContent = rec.status === "running" ? "멈추기" : rec.status === "paused" ? "이어서 하기" : "다시 시도";
  $("copy-text").disabled = state.segments.length === 0;
}

// ---------- 행 ----------

function rowFor(segment, index) {
  const li = el("li", "row" + (index === state.activeIndex ? " current" : ""));
  li.dataset.index = index;
  li.dataset.start = segment.start_ms;
  li.append(el("time", "", clock(segment.start_ms)), el("span", "text", segment.text));
  li.addEventListener("click", () => {
    if (window.getSelection()?.toString()) return; // 글자를 고르는 중이면 이동하지 않는다
    resumeFollow(false);
    setActive(index, "click");
    player.seek(segment.start_ms, { play: true });
  });
  for (const fn of rowDecorators) {
    try {
      fn(li, segment, index);
    } catch (err) {
      console.error("[transcript] row decorator", err);
    }
  }
  return li;
}

function renderRows() {
  $("rows").replaceChildren(...state.segments.map(rowFor));
  renderProgressRow();
  $("copy-text").disabled = state.segments.length === 0;
}

function progressText(rec) {
  // 해요체 한두 문장: "19분 44초까지 받아썼어요. 나머지는 29분쯤 걸려요."
  let head;
  if (rec.status === "queued") head = "차례를 기다리고 있어요. 차례가 오면 받아써 드릴게요.";
  else if (rec.status === "paused") head = `${spoken(rec.progress_ms)}까지 받아쓰고 멈췄어요.`;
  else head = rec.progress_ms > 0 ? `${spoken(rec.progress_ms)}까지 받아썼어요.` : "받아쓰기를 시작했어요.";
  const parts = [head];
  for (const fn of progressSuffixes) {
    const extra = fn(rec);
    if (extra) parts.push(extra);
  }
  return parts.join(" ");
}

/** 1184000 → "19분 44초" */
function spoken(ms) {
  const sec = Math.floor((ms || 0) / 1000);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return [h && `${h}시간`, m && `${m}분`, (s || (!h && !m)) && `${s}초`].filter(Boolean).join(" ");
}

function renderProgressRow() {
  const rec = selected();
  let row = $("rows").querySelector(":scope > .row-progress");
  const show = rec && ["queued", "running", "paused"].includes(rec.status);
  if (!show) {
    row?.remove();
    return;
  }
  if (!row) {
    row = el("li", "row-progress");
    row.setAttribute("aria-live", "polite");
    row.append(el("span", "dot"), el("span", "label"));
  }
  row.dataset.status = rec.status;
  row.querySelector(".label").textContent = progressText(rec);
  $("rows").append(row); // 늘 맨 끝
}

// ---------- 현재 행과 따라가기 ----------

let suspended = false; // 사용자가 스크롤해 현재 행이 화면 밖으로 나갔다

function currentRow() {
  return rowElements()[state.activeIndex] || null;
}

function scrollToCurrent(smooth = true) {
  const row = currentRow();
  if (!row) return;
  row.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
}

function rowVisible(row) {
  const box = $("rows-scroll").getBoundingClientRect();
  const r = row.getBoundingClientRect();
  return r.bottom > box.top + 8 && r.top < box.bottom - 8;
}

function updateResumeButton() {
  $("follow-resume").hidden = !(suspended && player.followEnabled() && player.hasAudio() && state.activeIndex >= 0);
}

/** 따라가기를 다시 켠다. scroll: 현재 행으로 옮길지. */
export function resumeFollow(scroll = true) {
  suspended = false;
  updateResumeButton();
  if (scroll) scrollToCurrent();
}

function onUserScroll() {
  const row = currentRow();
  if (!row || !player.followEnabled()) return;
  const was = suspended;
  suspended = !rowVisible(row);
  if (was !== suspended) updateResumeButton();
}

function bindScroll() {
  const box = $("rows-scroll");
  let userIntent = false;
  const intent = () => {
    userIntent = true;
  };
  box.addEventListener("wheel", intent, { passive: true });
  box.addEventListener("touchmove", intent, { passive: true });
  box.addEventListener("pointerdown", (event) => {
    // 스크롤 막대를 잡았다
    if (event.target === box && event.offsetX >= box.clientWidth) intent();
  });
  box.addEventListener("keydown", (event) => {
    if (["PageUp", "PageDown", "Home", "End"].includes(event.key)) intent();
  });
  box.addEventListener(
    "scroll",
    () => {
      if (!userIntent) return;
      onUserScroll();
    },
    { passive: true },
  );
  box.addEventListener("scrollend", () => (userIntent = false));
  // scrollend 를 모르는 엔진 대비
  box.addEventListener("pointerup", () => setTimeout(() => (userIntent = false), 200));
  $("follow-resume").addEventListener("click", () => resumeFollow(true));
}

function onActiveRow({ index, reason }) {
  for (const row of $("rows").querySelectorAll(":scope > li.current")) row.classList.remove("current");
  const row = rowElements()[index];
  if (!row) return updateResumeButton();
  row.classList.add("current");
  if (reason === "play") {
    if (player.followEnabled() && !suspended) scrollToCurrent();
  } else if (reason === "key" || reason === "seek") {
    suspended = false;
    scrollToCurrent();
  }
  updateResumeButton();
}

/** ↑↓ 이동: dir = -1 이전 행, +1 다음 행. */
export function moveRow(dir) {
  if (currentView() !== "detail" || !state.segments.length) return;
  const from = state.activeIndex < 0 ? (dir > 0 ? -1 : state.segments.length) : state.activeIndex;
  const index = Math.max(0, Math.min(state.segments.length - 1, from + dir));
  setActive(index, "key");
  player.seek(state.segments[index].start_ms);
}

// ---------- 머리 단추 ----------

function bindActions() {
  $("toggle-run").addEventListener("click", async () => {
    const rec = selected();
    if (!rec) return;
    if (rec.status === "running") await api.pauseCurrent();
    else await api.requeue(rec.id);
    await refreshRecordings();
  });

  $("copy-text").addEventListener("click", async () => {
    const rec = selected();
    if (!rec || !state.segments.length) return;
    const lines = state.segments.map((s) => `[${clock(s.start_ms)}] ${s.text}`);
    const text = `${displayName(rec)}\n${$("meta").textContent}\n\n${lines.join("\n")}\n`;
    try {
      await navigator.clipboard.writeText(text);
      toast("받아쓴 글을 복사했습니다");
    } catch (err) {
      console.warn("[transcript] 복사 실패:", err);
      toast("복사하지 못했습니다");
    }
  });
}

// ---------- 시작 ----------

export function initTranscript() {
  bindScroll();
  bindActions();

  on("select", ({ changed }) => {
    showView("detail");
    if (changed) {
      suspended = false;
      $("rows").replaceChildren();
      $("rows-scroll").scrollTop = 0;
    }
    renderHead();
  });

  on("segments", ({ seekMs }) => {
    renderRows();
    renderHead();
    if (seekMs != null) {
      const exact = state.segments.findIndex((s) => s.start_ms === seekMs);
      const index = exact >= 0 ? exact : indexAt(seekMs);
      player.seek(seekMs);
      if (index >= 0) setActive(index, "seek");
    } else if (player.hasAudio() && player.currentMs() > 0) {
      setActive(indexAt(player.currentMs()), "seek");
    }
  });

  on("segments-added", ({ offset, segments }) => {
    const progress = $("rows").querySelector(":scope > .row-progress");
    const rows = segments.map((segment, i) => rowFor(segment, offset + i));
    if (progress) progress.before(...rows);
    else $("rows").append(...rows);
    $("copy-text").disabled = false;
  });

  on("recordings", () => {
    renderHead();
    renderProgressRow();
  });
  on("progress", ({ id }) => id === state.selectedId && renderProgressRow());

  on("player-time", ({ ms }) => {
    if (currentView() !== "detail") return;
    const index = indexAt(ms);
    if (index >= 0) setActive(index, "play");
  });
  on("active-row", onActiveRow);
  on("follow", ({ enabled }) => {
    if (enabled) resumeFollow(true);
    else updateResumeButton();
  });
  on("player-loaded", updateResumeButton);

  renderHead();
}
