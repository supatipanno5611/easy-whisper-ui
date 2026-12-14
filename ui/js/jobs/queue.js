// 시안 E: 받아쓰기 작업 화면 (views "jobs").
// 왼쪽(넓은 칸): 지금 받아쓰는 녹음(진행·남은 시간·보기·멈추기), 다음 차례(끌어서 바꾸기·먼저 하기),
// 잠깐 멈춘 녹음, 손볼 녹음(쉬운 말로 이유·다시 해 보기), 오늘 끝낸 것.
// 오른쪽(좁은 칸): 받아쓰는 방법(스위치), 녹음 더 넣기(파일 고르기·SD 가져오기).
import { $, el, toast } from "../dom.js";
import { on } from "../bus.js";
import * as api from "../api.js";
import { state, recordingById, refreshRecordings, refreshStatus, selectRecording } from "../state.js";
import { clock, dayLabel, displayName, longDuration, parseLocal, timeOfDay } from "../format.js";
import { currentView, showView } from "../views.js";
import { pickFiles } from "../files.js";
import { live, estimate, expectedMs, refreshQueue, refreshPower } from "./live.js";
import { todayKey } from "./fmt.js";
import { about, speedSentence } from "./progress.js";
import { openSdImport, sdState, rescanSd } from "./sd.js";

// ---------- 오늘 완료 (DB 에 완료 시각이 없어 화면이 본 것을 localStorage 에 적는다) ----------

const TODAY_KEY = "ewu.jobs.today";
const startedAt = new Map(); // id → 받아쓰기를 시작한 것을 본 시각(ms)
let lastStatus = new Map(); // id → status

function loadToday() {
  try {
    const saved = JSON.parse(localStorage.getItem(TODAY_KEY) || "null");
    if (saved && saved.day === todayKey()) return saved;
  } catch {
    /* 깨졌으면 새로 */
  }
  return { day: todayKey(), items: [] };
}

function noteFinished() {
  const today = loadToday();
  let dirty = false;
  for (const rec of state.recordings) {
    const before = lastStatus.get(rec.id);
    if (rec.status === "running" && !startedAt.has(rec.id)) startedAt.set(rec.id, Date.now());
    if (before && before !== "done" && rec.status === "done" && !today.items.some((i) => i.id === rec.id)) {
      const t0 = startedAt.get(rec.id);
      today.items.unshift({ id: rec.id, tookMs: t0 ? Date.now() - t0 : null });
      dirty = true;
    }
  }
  lastStatus = new Map(state.recordings.map((r) => [r.id, r.status]));
  if (dirty) {
    try {
      localStorage.setItem(TODAY_KEY, JSON.stringify(today));
    } catch {
      /* 저장 못 해도 화면은 그린다 */
    }
  }
}

export function doneToday() {
  return loadToday()
    .items.map((i) => ({ ...i, rec: recordingById(i.id) }))
    .filter((i) => i.rec && i.rec.status === "done");
}

// ---------- 그리기 ----------

let dragging = false;

function h2(text) {
  return el("h2", "jobs-h", text);
}

function button(text, cls, fn) {
  const b = el("button", cls, text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}

/** 오늘 오전 11:05 / 12월 13일 오후 5:50 */
function whenText(rec) {
  const date = parseLocal(rec.recorded_at);
  return date ? `${dayLabel(date)} ${timeOfDay(date)}` : "";
}

/** 이름 누르면 그 통화를 연다 */
function nameNode(rec, cls = "job-name") {
  const name = el("div", cls, displayName(rec));
  name.title = "열어 보기";
  name.addEventListener("click", () => selectRecording(rec.id));
  return name;
}

function nowPercent(rec) {
  const est = estimate(rec.id);
  const doneMs = est ? est.doneMs : rec.progress_ms;
  const totalMs = est?.totalMs || rec.duration_ms;
  return totalMs ? Math.min(100, (doneMs / totalMs) * 100) : 0;
}

function nowBlock() {
  const box = el("section", "now");
  const rec = live.current != null ? recordingById(live.current) : null;

  if (!rec) {
    const waiting = live.queue.length;
    box.classList.add("idle");
    box.append(
      el(
        "p",
        "now-idle",
        live.waitingPower ? "전원을 꽂으면 받아쓰기 시작해요" : waiting ? "곧 받아쓰기 시작해요" : "지금은 받아쓸 녹음이 없어요",
      ),
    );
    const line = live.waitingPower
      ? "배터리로 쓸 땐 기다리도록 해 두었어요."
      : waiting
        ? `${waiting}개가 기다리고 있어요.`
        : "녹음을 넣으면 바로 받아써요.";
    box.append(el("p", "now-line", line));
    return box;
  }

  const name = displayName(rec);
  box.append(
    el(
      "p",
      "now-line",
      live.waitingPower ? `${name} 통화는 전원을 꽂으면 이어서 받아써요` : `${name} 통화를 받아쓰고 있어요`,
    ),
  );
  const big = el("div", "now-big");
  const pct = el("span", "now-pct", `${Math.floor(nowPercent(rec))}%`);
  pct.id = "jobs-now-pct";
  const eta = el("span", "now-eta");
  eta.id = "jobs-now-eta";
  big.append(pct, eta);

  const bar = el("div", "bar now-bar");
  const fill = el("span");
  fill.id = "jobs-now-fill";
  fill.style.width = `${nowPercent(rec)}%`; // 다시 그릴 때 0에서 다시 차오르지 않게 처음부터 지금 값으로
  bar.append(fill);

  const detail = el("p", "now-detail");
  detail.id = "jobs-now-detail";

  const open = button("받아쓴 데까지 보기", "btn primary", () => selectRecording(rec.id));
  const pause = button("잠깐 멈추기", "btn", async () => {
    pause.disabled = true;
    try {
      await api.pauseCurrent();
      await refreshRecordings();
    } finally {
      pause.disabled = false;
    }
  });
  const actions = el("div", "now-actions");
  actions.append(open, pause);
  box.append(big, bar, detail, actions);
  return box;
}

/** 지금 받아쓰는 녹음의 숫자만 고친다 (1초마다). */
function tickNow() {
  const rec = live.current != null ? recordingById(live.current) : null;
  if (!rec || !$("jobs-now-fill")) return;
  const est = estimate(rec.id);
  const doneMs = est ? est.doneMs : rec.progress_ms;
  const totalMs = est?.totalMs || rec.duration_ms;
  const pct = nowPercent(rec);
  $("jobs-now-fill").style.width = `${pct}%`;
  $("jobs-now-pct").textContent = `${Math.floor(pct)}%`;
  const left = about(est?.etaMs);
  $("jobs-now-eta").textContent = left ? (left === "1분 안" ? "곧 끝나요" : `${left} 남았어요`) : "남은 시간을 재고 있어요";
  const parts = [`${longDuration(totalMs)} 가운데 ${longDuration(doneMs)}까지 받아썼어요.`];
  const speed = speedSentence(est?.speed);
  if (speed) parts.push(est.speedMeasured ? `${speed}.` : `지난번 속도로 보면 ${speed}.`);
  const detail = $("jobs-now-detail");
  detail.textContent = parts.join(" ");
  detail.title = est?.nextSaveMs != null ? `${clock(est.nextSaveMs)}까지 받아쓰면 저장해요` : "";
}

/** 다음 차례 한 줄 */
function queueItem(rec, n, isFirst) {
  const li = el("li", "job");
  li.dataset.id = rec.id;
  li.dataset.kind = "queued";
  const body = el("div", "job-body");
  const exp = expectedMs(rec.duration_ms - rec.progress_ms);
  const sub = [whenText(rec), `${longDuration(rec.duration_ms)} 녹음`, exp && `${about(exp)} 걸려요`]
    .filter(Boolean)
    .join(" · ");
  body.append(nameNode(rec), el("div", "job-sub", sub));
  li.append(el("span", "job-n", String(n)), body);
  if (!isFirst) {
    const next = button("먼저 하기", "text-btn job-next", () => prioritize(rec.id));
    next.title = "다음 차례로 옮겨요";
    li.append(next);
  }
  li.draggable = true;
  li.tabIndex = 0;
  li.setAttribute("aria-roledescription", "끌어서 순서 바꾸기");
  li.title = "끌어서 순서를 바꿀 수 있어요 (Alt+↑↓)";
  return li;
}

/** 모두 끝날 때까지 걸릴 시간 */
function queueTotalMs(ids) {
  const est = estimate();
  if (est?.queueEtaMs != null) return est.queueEtaMs;
  let sum = est?.etaMs || 0;
  for (const id of ids) {
    const rec = recordingById(id);
    const exp = rec && expectedMs(rec.duration_ms - rec.progress_ms);
    if (exp == null) return null;
    sum += exp;
  }
  return sum;
}

function nextSection() {
  const ids = live.queue.filter((id) => id !== live.current && recordingById(id));
  if (!ids.length) return null;
  const box = el("section", "jobs-section");
  box.append(h2("다음 차례"));
  const total = about(queueTotalMs(ids));
  const hint = [
    ids.length > 1 && "끌어서 순서를 바꿀 수 있어요.",
    total && (total === "1분 안" ? "모두 곧 끝나요." : `모두 끝나려면 ${total} 걸려요.`),
  ]
    .filter(Boolean)
    .join(" ");
  if (hint) box.append(el("p", "jobs-hint", hint));
  const list = el("ol", "jobs-list");
  list.id = "jobs-order";
  ids.forEach((id, i) => list.append(queueItem(recordingById(id), i + 1, i === 0)));
  box.append(list);
  bindDrag(list);
  return box;
}

function pausedSection() {
  const paused = state.recordings.filter((r) => r.status === "paused");
  if (!paused.length) return null;
  const box = el("section", "jobs-section");
  box.append(h2("잠깐 멈춘 녹음"));
  const list = el("ul", "jobs-list");
  for (const rec of paused) {
    const li = el("li", "job");
    li.dataset.id = rec.id;
    li.dataset.kind = "paused";
    const body = el("div", "job-body");
    const sub = [whenText(rec), `${longDuration(rec.progress_ms)}까지 받아썼어요`].filter(Boolean).join(" · ");
    body.append(nameNode(rec), el("div", "job-sub", sub));
    const resume = button("이어서 하기", "text-btn", async () => {
      resume.disabled = true;
      await api.requeue(rec.id);
      await refreshRecordings();
    });
    li.append(body, resume);
    list.append(li);
  }
  box.append(list);
  return box;
}

/** 오류를 쉬운 말로: 무슨 일인지 + 어떻게 하면 되는지 */
function failReason(rec) {
  const t = String(rec.error || "");
  if (/ffmpeg|decode|열지|open|format|codec/i.test(t))
    return "이 파일을 열지 못했어요. 녹음이 끝나기 전에 옮겨졌거나 파일이 상했을 수 있어요. 휴대폰에서 다시 옮긴 뒤 해 봐 주세요.";
  if (/model|모델/i.test(t)) return "받아쓰기 모델을 찾지 못했어요. 설정에서 모델을 다시 골라 주세요.";
  if (/memory|메모리|alloc/i.test(t)) return "메모리가 모자랐어요. 다른 프로그램을 닫고 다시 해 봐 주세요.";
  if (/disk|space|공간/i.test(t)) return "저장할 공간이 모자랐어요. 디스크를 조금 비운 뒤 다시 해 봐 주세요.";
  return "받아쓰다가 문제가 생겼어요. 다시 해 보면 대개 잘 돼요.";
}

function fixSection() {
  const failed = state.recordings.filter((r) => r.status === "failed");
  if (!failed.length) return null;
  const box = el("section", "jobs-section");
  box.append(h2(`손볼 녹음 ${failed.length}개`));
  for (const rec of failed) {
    const item = el("div", "fix");
    item.dataset.id = rec.id;
    const head = el("div", "fix-title");
    head.append(nameNode(rec, "fix-name"));
    const when = whenText(rec);
    if (when) head.append(el("span", "fix-when", ` · ${when}`));
    const reason = el("p", "fix-reason", failReason(rec));
    if (rec.error) reason.title = String(rec.error);
    const retry = button("다시 해 보기", "btn fix-retry", async () => {
      retry.disabled = true;
      await api.requeue(rec.id);
      await refreshRecordings();
    });
    const actions = el("div", "fix-actions");
    actions.append(retry);
    item.append(head, reason, actions);
    box.append(item);
  }
  return box;
}

function doneSection() {
  const done = doneToday();
  if (!done.length) return null;
  const box = el("section", "jobs-section");
  box.append(h2("오늘 끝낸 것"));
  const list = el("ul", "jobs-list quiet");
  for (const item of done) {
    const li = el("li", "job");
    li.dataset.id = item.rec.id;
    li.dataset.kind = "done";
    const body = el("div", "job-body");
    const took = item.tookMs ? about(item.tookMs) : null;
    const sub = [`${longDuration(item.rec.duration_ms)} 녹음`, took && `${took} 걸렸어요`].filter(Boolean).join(" · ");
    body.append(nameNode(item.rec), el("div", "job-sub", sub));
    li.append(body);
    list.append(li);
  }
  box.append(list);
  return box;
}

function switchRow(label, hint, checked, onChange) {
  const row = el("label", "switch-row");
  const text = el("span", "switch-text");
  text.append(el("span", "switch-label", label), el("span", "switch-hint", hint));
  const box = el("input", "switch");
  box.type = "checkbox";
  box.checked = checked;
  box.setAttribute("aria-label", label);
  if (onChange) box.addEventListener("change", () => onChange(box.checked, box));
  else box.disabled = true;
  row.append(text, box);
  return row;
}

async function saveSetting(patch, box) {
  const settings = { ...(state.status?.settings || (await refreshStatus()).settings), ...patch };
  try {
    await api.saveSettings(settings); // 설정 전체를 넘긴다
    await refreshStatus();
  } catch (err) {
    if (box) box.checked = !box.checked;
    toast(`설정을 저장하지 못했어요: ${err}`);
  }
}

function powerLine() {
  const p = live.power;
  if (!p) return "";
  if (p.on_ac) return "지금 전원에 꽂혀 있어요.";
  if (p.has_battery)
    return `지금 배터리로 쓰고 있어요${p.battery_percent != null ? ` (${p.battery_percent}% 남았어요)` : ""}.`;
  return "";
}

function howSection() {
  const s = state.status?.settings || {};
  const box = el("section", "jobs-section how");
  box.append(h2("받아쓰는 방법"));
  const sleep = switchRow("잠자기 막기", "받아쓰는 동안 컴퓨터가 잠들지 않아요", true, null);
  sleep.title = "받아쓰는 동안에는 늘 잠들지 않게 해요";
  box.append(
    sleep,
    switchRow("전원에 꽂혀 있을 때만", "배터리로 쓸 땐 기다려요", !!s.power_only, (v, b) => saveSetting({ power_only: v }, b)),
    switchRow("다 끝나면 알림", "받아쓰기가 끝나면 알려 드려요", s.notify_on_done !== false, (v, b) =>
      saveSetting({ notify_on_done: v }, b),
    ),
  );
  const line = el("p", "jobs-hint power-line", powerLine());
  line.id = "jobs-power-line";
  box.append(line);
  return box;
}

function addSection() {
  const box = el("section", "jobs-section add");
  box.append(h2("녹음 더 넣기"));
  box.append(el("p", "jobs-hint", "파일을 이 창에 끌어다 놓아도 돼요. 이미 넣은 녹음은 알아서 건너뛰어요."));
  const buttons = el("div", "add-buttons");
  const sd = button("SD 카드에서 가져오기", "text-btn", () => openSdImport());
  sd.id = "jobs-sd-button";
  buttons.append(button("파일 고르기", "text-btn", pickFiles), sd);
  const sdNote = el("p", "jobs-hint sd-note");
  sdNote.id = "jobs-sd-note";
  box.append(buttons, sdNote);
  paintSdNote(sdNote);
  return box;
}

function paintSdNote(node = $("jobs-sd-note")) {
  if (!node) return;
  const n = sdState.files.length;
  node.textContent = sdState.scanning
    ? "SD 카드를 살펴보고 있어요…"
    : n
      ? `SD 카드에 새 녹음이 ${n}개 있어요.`
      : sdState.drives.length
        ? "SD 카드에 새 녹음은 없어요."
        : "";
  node.classList.toggle("has-new", n > 0);
}

function render() {
  const view = $("view-jobs");
  if (!view || view.hidden || dragging) return;
  const scroll = view.querySelector(".jobs-scroll")?.scrollTop || 0;
  const main = el("div", "jobs-main");
  main.append(...[nowBlock(), nextSection(), pausedSection(), fixSection(), doneSection()].filter(Boolean));
  const side = el("div", "jobs-side");
  side.append(howSection(), addSection());
  const wrap = el("div", "jobs-wrap");
  wrap.append(main, side);
  const box = el("div", "jobs-scroll");
  box.append(wrap);
  view.replaceChildren(box);
  box.scrollTop = scroll;
  tickNow();
}

// ---------- 순서 바꾸기 ----------

/** 화면의 "다음 차례" 순서 → 전체 대기열 (받아쓰는 것은 늘 맨 앞) */
function withCurrent(ids) {
  return live.current != null && live.queue.includes(live.current) ? [live.current, ...ids] : ids;
}

async function saveOrder(ids) {
  try {
    const q = await api.setQueueOrder(ids);
    live.queue = q.ids;
  } catch (err) {
    toast(`순서를 바꾸지 못했어요: ${err}`);
  }
  render();
}

async function prioritize(id) {
  try {
    const q = await api.prioritize(id);
    live.queue = q.ids;
    toast("다음 차례로 옮겼어요");
  } catch (err) {
    toast(String(err));
  }
  await refreshRecordings();
}

function bindDrag(list) {
  let moving = null;
  list.addEventListener("dragstart", (event) => {
    moving = event.target.closest("li.job");
    if (!moving) return;
    dragging = true;
    moving.classList.add("dragging");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", moving.dataset.id);
  });
  list.addEventListener("dragover", (event) => {
    if (!moving) return;
    event.preventDefault();
    const over = event.target.closest("li.job");
    if (!over || over === moving) return;
    const r = over.getBoundingClientRect();
    over[event.clientY < r.top + r.height / 2 ? "before" : "after"](moving);
  });
  const finish = (save) => {
    if (!moving) return;
    moving.classList.remove("dragging");
    moving = null;
    dragging = false;
    const ids = withCurrent([...list.querySelectorAll("li.job")].map((li) => Number(li.dataset.id)));
    if (save && ids.join() !== live.queue.join()) saveOrder(ids);
    else render();
  };
  list.addEventListener("drop", (event) => {
    event.preventDefault();
    finish(true);
  });
  list.addEventListener("dragend", () => finish(true));
  // 키보드: Alt+↑↓ 로 한 칸씩 (받아쓰는 것 앞으로는 가지 않는다)
  list.addEventListener("keydown", (event) => {
    const li = event.target.closest?.("li.job");
    if (!li || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const ids = [...live.queue];
    const i = ids.indexOf(Number(li.dataset.id));
    const j = i + (event.key === "ArrowUp" ? -1 : 1);
    if (i < 0 || j < 0 || j >= ids.length || ids[j] === live.current) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    saveOrder(ids).then(() => $("jobs-order")?.querySelector(`li[data-id="${li.dataset.id}"]`)?.focus());
  });
}

// ---------- 왼쪽 메뉴 "작업" ----------

function topbarButton() {
  // 왼쪽 메뉴의 "작업" (index.html #open-jobs)
  $("open-jobs").addEventListener("click", () => openJobs());
}

function paintBadge() {
  const badge = $("jobs-badge");
  if (!badge) return;
  const n = live.queue.length;
  const failed = state.recordings.filter((r) => r.status === "failed").length;
  badge.textContent = n ? String(n) : failed ? "손볼 것" : "";
  badge.classList.toggle("failed", failed > 0 && n === 0);
  const parts = ["받아쓰기 작업"];
  if (n) parts.push(`${n}개가 기다리고 있어요`);
  if (failed) parts.push(`손볼 녹음이 ${failed}개 있어요`);
  $("open-jobs").setAttribute("aria-label", parts.join(", "));
}

export function openJobs() {
  showView("jobs");
}

export function toggleJobs() {
  if (currentView() === "jobs") showView("detail");
  else openJobs();
}

export function initQueue() {
  topbarButton();
  on("view", ({ name }) => {
    if (name === "jobs") {
      refreshQueue();
      refreshPower();
      rescanSd(); // 앱이 뜰 때 이미 꽂혀 있던 카드는 이벤트가 지나갔을 수 있다
      render();
    }
  });
  on("recordings", () => {
    noteFinished();
    paintBadge();
    render();
  });
  on("jobs-live", () => {
    paintBadge();
    render();
  });
  on("status", render);
  on("jobs-tick", () => {
    if (currentView() === "jobs") tickNow();
  });
  on("jobs-sd", () => paintSdNote());
  paintBadge();
}
