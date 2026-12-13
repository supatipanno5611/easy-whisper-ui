// 시안 E: 받아쓰기 작업 현황 화면 (views "jobs").
// 지금 받아쓰는 통화(진행·속도·남은 시간·다음 저장 지점·멈추기), 순서(끌어서 바꾸기·다음에 처리),
// 멈춤·실패(이유·다시 시도), 오늘 완료, 언제 받아쓸까(전원·알림), 끌어다 놓는 곳과 SD 가져오기.
import { $, el, toast } from "../dom.js";
import { on } from "../bus.js";
import * as api from "../api.js";
import { state, recordingById, refreshRecordings, refreshStatus, selectRecording } from "../state.js";
import { clock, displayName, fullDate, longDuration, parseLocal, percent } from "../format.js";
import { currentView, showView } from "../views.js";
import { pickFiles } from "../files.js";
import { live, estimate, expectedMs, refreshQueue, refreshPower } from "./live.js";
import { approx, speedText, todayKey } from "./fmt.js";
import { openSdImport, sdState, rescanSd } from "./sd.js";

const ICON = {
  grip: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><g class="grip"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></g></svg>',
  upload: '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"/></svg>',
  jobs: '<svg class="icon icon-lg" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h10M4 18h7"/><circle cx="18" cy="16" r="3"/></svg>',
};

function svg(markup) {
  const t = document.createElement("template");
  t.innerHTML = markup;
  return t.content.firstChild;
}

const title = (rec) => {
  const date = fullDate(parseLocal(rec.recorded_at));
  return date ? `${displayName(rec)} · ${date}` : displayName(rec);
};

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

function counts() {
  const waiting = live.queue.filter((id) => id !== live.current).length;
  const failed = state.recordings.filter((r) => r.status === "failed").length;
  return { waiting, failed, done: doneToday().length };
}

function stat(label, value, id) {
  const box = el("div", "stat");
  const v = el("div", "stat-value", value ?? "—");
  if (id) v.id = id;
  box.append(el("div", "stat-label", label), v);
  return box;
}

function nowCard() {
  const card = el("section", "card now");
  const rec = live.current != null ? recordingById(live.current) : null;
  const head = el("div", "now-head");
  const text = el("div", "now-text");

  if (!rec) {
    const waiting = live.queue.length;
    const label = live.waitingPower ? "전원 연결을 기다리는 중" : waiting ? "곧 시작합니다" : "쉬는 중";
    text.append(el("div", "eyebrow", label));
    text.append(
      el(
        "div",
        "now-title",
        live.waitingPower
          ? "배터리로 쓰는 동안은 받아쓰지 않도록 설정되어 있습니다"
          : waiting
            ? `${waiting}개가 기다리고 있습니다`
            : "기다리는 통화가 없습니다",
      ),
    );
    head.append(text);
    card.append(head);
    card.classList.add("idle");
    return card;
  }

  text.append(
    el("div", "eyebrow", live.waitingPower ? "전원 연결을 기다리는 중" : "지금 받아쓰는 중"),
    el("div", "now-title", title(rec)),
  );
  const pause = el("button", "btn", "멈추기");
  pause.type = "button";
  pause.addEventListener("click", async () => {
    pause.disabled = true;
    try {
      await api.pauseCurrent();
      await refreshRecordings();
    } finally {
      pause.disabled = false;
    }
  });
  const open = el("button", "btn", "열어 보기");
  open.type = "button";
  open.addEventListener("click", () => selectRecording(rec.id));
  head.append(text, pause, open);

  const bar = el("div", "bar big");
  const fill = el("span");
  fill.id = "jobs-now-fill";
  fill.style.width = `${nowPercent(rec)}%`; // 다시 그릴 때 0에서 다시 차오르지 않게 처음부터 지금 값으로
  bar.append(fill);

  const stats = el("div", "stats");
  stats.append(
    stat("진행", null, "jobs-now-progress"),
    stat("속도", null, "jobs-now-speed"),
    stat("남은 시간", null, "jobs-now-eta"),
    stat("다음 저장 지점", null, "jobs-now-save"),
  );
  card.append(head, bar, stats);
  return card;
}

function nowPercent(rec) {
  const est = estimate(rec.id);
  const doneMs = est ? est.doneMs : rec.progress_ms;
  const totalMs = est?.totalMs || rec.duration_ms;
  return totalMs ? Math.min(100, (doneMs / totalMs) * 100) : 0;
}

/** 지금 카드의 숫자만 고친다 (1초마다). */
function tickNow() {
  const rec = live.current != null ? recordingById(live.current) : null;
  if (!rec || !$("jobs-now-fill")) return;
  const est = estimate(rec.id);
  const doneMs = est ? est.doneMs : rec.progress_ms;
  const totalMs = est?.totalMs || rec.duration_ms;
  $("jobs-now-fill").style.width = `${nowPercent(rec)}%`;
  $("jobs-now-progress").textContent = `${clock(doneMs)} / ${clock(totalMs)}`;
  $("jobs-now-speed").textContent = est?.speed
    ? speedText(est.speed) + (est.speedMeasured ? "" : " (지난번)")
    : "재는 중";
  $("jobs-now-eta").textContent = est?.etaMs != null ? approx(est.etaMs) : "재는 중";
  $("jobs-now-save").textContent = est ? clock(est.nextSaveMs) : "—";
  $("jobs-now-save").title = est?.nextSaveEtaMs != null ? `${approx(est.nextSaveEtaMs)} 뒤 저장` : "";
}

function chip(text, kind) {
  const c = el("span", "status", text);
  c.dataset.status = kind;
  return c;
}

function jobItem(rec, kind, index) {
  const li = el("li", "job");
  li.dataset.id = rec.id;
  li.dataset.kind = kind;
  const body = el("div", "job-body");
  const name = el("div", "job-name", title(rec));
  const sub = el("div", "job-sub");
  const actions = el("div", "job-actions");

  if (kind === "running") {
    const est = estimate(rec.id);
    const eta = est?.etaMs != null ? `${approx(est.etaMs)} 남음` : "받아쓰는 중";
    sub.textContent = `${longDuration(rec.duration_ms)} · ${eta}`;
    actions.append(chip(`${est ? Math.floor((est.doneMs / est.totalMs) * 100) : percent(rec)}%`, "running"));
  } else if (kind === "queued") {
    const exp = expectedMs(rec.duration_ms - rec.progress_ms);
    sub.textContent = [longDuration(rec.duration_ms), exp && `예상 ${approx(exp).replace("약 ", "")}`]
      .filter(Boolean)
      .join(" · ");
    if (index > 0) {
      const next = el("button", "btn small", "다음에 처리");
      next.type = "button";
      next.addEventListener("click", () => prioritize(rec.id));
      actions.append(next);
    }
    actions.append(chip("대기", "queued"));
  } else if (kind === "failed" || kind === "paused") {
    if (kind === "failed") {
      sub.textContent = rec.error || "이유를 알 수 없는 실패";
      sub.classList.add("error-text");
    } else {
      sub.textContent = `${longDuration(rec.duration_ms)} · ${clock(rec.progress_ms)}까지 받아씀`;
    }
    const retry = el("button", "btn small", kind === "failed" ? "다시 시도" : "이어서 하기");
    retry.type = "button";
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      await api.requeue(rec.id);
      await refreshRecordings();
    });
    actions.append(retry, chip(kind === "failed" ? "실패" : "멈춤", kind));
  } else if (kind === "done") {
    const took = index.tookMs ? ` · ${approx(index.tookMs).replace("약 ", "")} 걸림` : "";
    sub.textContent = `${longDuration(rec.duration_ms)}${took}`;
    actions.append(chip("완료", "done"));
  }

  body.append(name, sub);
  name.addEventListener("click", () => selectRecording(rec.id));
  name.title = "열어 보기";

  if (kind === "queued" || kind === "running") {
    const grip = svg(ICON.grip);
    grip.classList.add("job-grip");
    li.append(grip);
    li.draggable = true;
    li.tabIndex = 0;
    li.setAttribute("aria-roledescription", "끌어서 순서 바꾸기");
    li.title = "끌어서 순서 바꾸기 (Alt+↑↓)";
  } else {
    li.append(el("span", "job-grip"));
  }
  li.append(body, actions);
  return li;
}

function orderSection() {
  const card = el("section", "card order");
  const h = el("h3", "", "순서 ");
  h.append(el("small", "", "끌어서 바꾸기"));
  card.append(h);

  const list = el("ol", "jobs-list");
  list.id = "jobs-order";
  live.queue.forEach((id, i) => {
    const rec = recordingById(id);
    if (rec) list.append(jobItem(rec, id === live.current ? "running" : "queued", i));
  });
  if (!list.children.length) card.append(el("p", "hint pad-x", "기다리는 통화가 없습니다."));
  card.append(list);
  bindDrag(list);

  const stuck = state.recordings.filter((r) => r.status === "failed" || r.status === "paused");
  if (stuck.length) {
    card.append(el("h3", "", "멈춤 · 실패"));
    const ol = el("ol", "jobs-list");
    for (const rec of stuck) ol.append(jobItem(rec, rec.status, 0));
    card.append(ol);
  }

  const done = doneToday();
  card.append(el("h3", "", `오늘 완료 ${done.length ? done.length : ""}`.trim()));
  if (!done.length) card.append(el("p", "hint pad-x", "오늘 끝낸 통화가 아직 없습니다."));
  else {
    const ol = el("ol", "jobs-list");
    for (const item of done) ol.append(jobItem(item.rec, "done", item));
    card.append(ol);
  }
  return card;
}

function toggleRow(label, checked, onChange) {
  const row = el("label", "toggle");
  const box = el("input");
  box.type = "checkbox";
  box.checked = checked;
  if (onChange) box.addEventListener("change", () => onChange(box.checked, box));
  else box.disabled = true;
  row.append(el("span", "", label), box);
  return row;
}

async function saveSetting(patch, box) {
  const settings = { ...(state.status?.settings || (await refreshStatus()).settings), ...patch };
  try {
    await api.saveSettings(settings); // 설정 전체를 넘긴다
    await refreshStatus();
  } catch (err) {
    if (box) box.checked = !box.checked;
    toast(`설정을 저장하지 못했습니다: ${err}`);
  }
}

function powerLine() {
  const p = live.power;
  if (!p) return "";
  if (p.on_ac) return "지금 전원 연결됨";
  if (p.has_battery) return `지금 배터리로 쓰는 중${p.battery_percent != null ? ` (${p.battery_percent}%)` : ""}`;
  return "";
}

function whenCard() {
  const s = state.status?.settings || {};
  const card = el("section", "card when");
  card.append(el("h3", "", "언제 받아쓸까"));
  const sleep = toggleRow("받아쓰는 동안 절전 막기", true, null);
  sleep.title = "받아쓰는 동안에는 늘 절전으로 들어가지 않습니다";
  card.append(
    sleep,
    toggleRow("전원에 연결됐을 때만", !!s.power_only, (v, box) => saveSetting({ power_only: v }, box)),
    toggleRow("다 끝나면 알림", s.notify_on_done !== false, (v, box) => saveSetting({ notify_on_done: v }, box)),
  );
  const line = el("p", "hint small", powerLine());
  line.id = "jobs-power-line";
  card.append(line);
  return card;
}

function dropCard() {
  const card = el("section", "card drop");
  card.append(svg(ICON.upload));
  card.append(el("div", "drop-title", "음성 파일을 여기에 끌어다 놓기"));
  card.append(el("div", "hint small", "같은 파일은 알아서 건너뜁니다"));
  const pick = el("button", "btn small", "파일 고르기");
  pick.type = "button";
  pick.addEventListener("click", pickFiles);
  const sd = el("button", "btn small", "SD 카드에서 새 녹음 가져오기");
  sd.type = "button";
  sd.id = "jobs-sd-button";
  sd.addEventListener("click", () => openSdImport());
  const sdNote = el("div", "hint small sd-note");
  sdNote.id = "jobs-sd-note";
  const buttons = el("div", "drop-buttons");
  buttons.append(pick, sd);
  card.append(buttons, sdNote);
  paintSdNote(sdNote);
  return card;
}

function paintSdNote(node = $("jobs-sd-note")) {
  if (!node) return;
  const n = sdState.files.length;
  node.textContent = sdState.scanning
    ? "SD 카드를 살펴보는 중…"
    : n
      ? `SD 카드에 새 녹음 ${n}개가 있습니다`
      : sdState.drives.length
        ? "SD 카드에 새 녹음이 없습니다"
        : "꽂힌 SD 카드가 없습니다";
  node.classList.toggle("has-new", n > 0);
}

function render() {
  const view = $("view-jobs");
  if (!view || view.hidden || dragging) return;
  const scroll = view.querySelector(".jobs-scroll")?.scrollTop || 0;
  const c = counts();
  const wrap = el("div", "jobs-wrap");
  const head = el("div", "jobs-head");
  head.append(el("h2", "", "받아쓰기 작업"), el("span", "muted", `대기 ${c.waiting} · 실패 ${c.failed} · 오늘 완료 ${c.done}`));
  const cols = el("div", "jobs-cols");
  const side = el("div", "jobs-side");
  side.append(whenCard(), dropCard());
  cols.append(orderSection(), side);
  wrap.append(head, nowCard(), cols);
  const box = el("div", "jobs-scroll");
  box.append(wrap);
  view.replaceChildren(box);
  box.scrollTop = scroll;
  tickNow();
}

// ---------- 순서 바꾸기 ----------

async function saveOrder(ids) {
  try {
    const q = await api.setQueueOrder(ids);
    live.queue = q.ids;
  } catch (err) {
    toast(`순서를 바꾸지 못했습니다: ${err}`);
  }
  render();
}

async function prioritize(id) {
  try {
    const q = await api.prioritize(id);
    live.queue = q.ids;
    toast("다음 차례로 옮겼습니다");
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
    const ids = [...list.querySelectorAll("li.job")].map((li) => Number(li.dataset.id));
    if (save && ids.join() !== live.queue.join()) saveOrder(ids);
    else render();
  };
  list.addEventListener("drop", (event) => {
    event.preventDefault();
    finish(true);
  });
  list.addEventListener("dragend", () => finish(true));
  // 키보드: Alt+↑↓ 로 한 칸씩
  list.addEventListener("keydown", (event) => {
    const li = event.target.closest?.("li.job");
    if (!li || !event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const ids = [...live.queue];
    const i = ids.indexOf(Number(li.dataset.id));
    const j = i + (event.key === "ArrowUp" ? -1 : 1);
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    saveOrder(ids).then(() => $("jobs-order")?.querySelector(`li[data-id="${li.dataset.id}"]`)?.focus());
  });
}

// ---------- 상단 막대 단추 ----------

function topbarButton() {
  const button = el("button", "btn jobs-button");
  button.type = "button";
  button.id = "open-jobs";
  button.title = "받아쓰기 작업 현황";
  button.append(svg(ICON.jobs), el("span", "", "작업"));
  const badge = el("span", "jobs-badge");
  badge.id = "jobs-badge";
  badge.hidden = true;
  button.append(badge);
  button.addEventListener("click", () => toggleJobs());
  $("topbar-actions").prepend(button);
}

function paintBadge() {
  const badge = $("jobs-badge");
  if (!badge) return;
  const n = live.queue.length;
  const failed = state.recordings.some((r) => r.status === "failed");
  badge.hidden = n === 0 && !failed;
  badge.textContent = n ? String(n) : "!";
  badge.classList.toggle("failed", failed && n === 0);
  $("open-jobs").setAttribute("aria-label", `받아쓰기 작업 현황, 대기 ${n}개`);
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
    $("open-jobs").setAttribute("aria-pressed", String(name === "jobs"));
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
