// 시안 D: 상대방별 보관함 (views 의 "contacts" 화면).
// 왼쪽 상대방 목록(통화 수·마지막 통화), 오른쪽 머리·12주 통화 달력·통화 기록(첫 줄 미리보기·태그 칩).
import { $, el } from "../dom.js";
import * as api from "../api.js";
import { on } from "../bus.js";
import { clock, dayLabel, initial, longDuration, parseLocal, timeOfDay, tint } from "../format.js";
import { currentView, showView } from "../views.js";
import * as search from "../search.js";
import { tagsOf, tagChip, ymd } from "./store.js";
import { openCall, setFilters } from "./results.js";

const WEEKS = 12;
const WEEKDAY = ["월", "화", "수", "목", "금", "토", "일"];

let people = []; // contact_stats
let chosen = null; // 고른 상대방 이름
let calls = []; // 고른 상대방의 Recording[]
let dirty = true; // 목록이 바뀌어 다시 받아야 함
let nodes = null;

function build() {
  const view = $("view-contacts");
  const side = el("div", "ct-people");
  const head = el("div", "ct-people-head");
  const count = el("h2", "ct-people-count", "상대방");
  const filter = el("input", "ct-filter");
  filter.type = "search";
  filter.placeholder = "이름이나 번호";
  filter.setAttribute("aria-label", "상대방 찾기");
  head.append(count, filter);
  const list = el("div", "ct-list");
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "상대방");
  side.append(head, list);

  const main = el("div", "ct-main");
  main.tabIndex = -1;
  view.replaceChildren(side, main);
  nodes = { count, filter, list, main };

  filter.addEventListener("input", renderPeople);
  filter.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      list.querySelector("button")?.focus();
    } else if (event.key === "Enter") {
      list.querySelector("button")?.click();
    }
  });
  list.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    event.stopPropagation();
    const all = [...list.querySelectorAll("button")];
    const i = all.indexOf(document.activeElement);
    const next = all[Math.max(0, Math.min(all.length - 1, i + (event.key === "ArrowDown" ? 1 : -1)))];
    next?.focus();
    next?.click();
  });
}

function lastLabel(text) {
  const date = parseLocal(text);
  return date ? dayLabel(date) : "날짜 없음";
}

function renderPeople() {
  const q = nodes.filter.value.trim().toLowerCase();
  const shown = people.filter((p) => !q || p.name.toLowerCase().includes(q));
  nodes.count.textContent = `상대방 ${people.length}명`;
  nodes.list.replaceChildren(
    ...shown.map((p) => {
      const b = el("button", "ct-person" + (p.name === chosen ? " selected" : ""));
      b.type = "button";
      b.setAttribute("role", "option");
      b.setAttribute("aria-selected", String(p.name === chosen));
      const avatar = el("span", "avatar", initial(p.name));
      avatar.dataset.tint = tint(p.name);
      avatar.setAttribute("aria-hidden", "true");
      const body = el("span", "ct-person-body");
      const top = el("span", "ct-line");
      top.append(el("span", "ct-name", p.name), el("span", "ct-n", `${p.recordings}건`));
      body.append(top, el("span", "ct-last", `마지막 ${lastLabel(p.last_at)}`));
      b.append(avatar, body);
      b.title = p.is_contact ? p.name : `${p.name} (상대방 정보 없음, 파일 이름)`;
      b.addEventListener("click", () => choose(p.name));
      return b;
    }),
  );
  if (!shown.length) nodes.list.append(el("p", "hint pad", people.length ? "맞는 상대방이 없습니다." : "아직 통화가 없습니다."));
}

let chooseSeq = 0;
async function choose(name) {
  chosen = name;
  for (const b of nodes.list.querySelectorAll(".ct-person")) {
    const on = b.querySelector(".ct-name").textContent === name;
    b.classList.toggle("selected", on);
    b.setAttribute("aria-selected", String(on));
  }
  const seq = ++chooseSeq;
  let list;
  try {
    list = await api.filterRecordings({ contact: name, tags: [] });
  } catch (err) {
    console.warn("[contacts] filter_recordings:", err);
    list = [];
  }
  if (seq !== chooseSeq) return;
  calls = list;
  renderMain();
}

// ---------- 오른쪽 ----------

function renderMain() {
  const p = people.find((x) => x.name === chosen);
  const main = nodes.main;
  if (!p) {
    main.replaceChildren(el("p", "hint pad", people.length ? "왼쪽에서 상대방을 고르세요." : "통화를 추가하면 상대방별로 모아 보여 줍니다."));
    return;
  }
  const head = el("div", "ct-head");
  const avatar = el("span", "avatar ct-big-avatar", initial(p.name));
  avatar.dataset.tint = tint(p.name);
  avatar.setAttribute("aria-hidden", "true");
  const title = el("div", "ct-title");
  title.append(el("h2", "", p.name));
  const meta = [`통화 ${p.recordings}건`, `모두 ${longDuration(p.total_ms)}`];
  if (!p.is_contact) meta.push("상대방 정보가 없어 파일 이름으로 묶음");
  title.append(el("p", "meta", meta.join(" · ")));
  const find = el("button", "btn", "이 사람과의 통화에서 찾기");
  find.type = "button";
  find.addEventListener("click", () => {
    setFilters({ contact: p.name });
    search.focusSearch();
  });
  head.append(avatar, title, find);

  main.replaceChildren(head, calendar(calls), history(calls));
  main.scrollTop = 0;
}

/** 최근 12주 통화 달력: 열 = 주(월~일), 칸 = 하루. 짙을수록 통화가 많다. */
function calendar(list) {
  const counts = new Map();
  for (const r of list) {
    const d = parseLocal(r.recorded_at);
    if (!d) continue;
    const key = ymd(d);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const monday = new Date(today);
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
  const start = new Date(monday);
  start.setDate(monday.getDate() - (WEEKS - 1) * 7);

  const section = el("section", "ct-cal");
  const head = el("div", "ct-cal-head");
  let inRange = 0;
  const grid = el("div", "ct-cal-grid");
  grid.setAttribute("role", "img");
  const labels = el("div", "ct-cal-days");
  labels.setAttribute("aria-hidden", "true");
  WEEKDAY.forEach((w, i) => labels.append(el("span", "", i % 2 === 0 ? w : "")));
  grid.append(labels);
  const months = el("div", "ct-cal-months");
  months.setAttribute("aria-hidden", "true");
  months.append(el("span"));
  let lastMonth = -1;
  for (let w = 0; w < WEEKS; w++) {
    const col = el("div", "ct-cal-week");
    const first = new Date(start);
    first.setDate(start.getDate() + w * 7);
    months.append(el("span", "", first.getMonth() !== lastMonth ? `${first.getMonth() + 1}월` : ""));
    lastMonth = first.getMonth();
    for (let d = 0; d < 7; d++) {
      const day = new Date(first);
      day.setDate(first.getDate() + d);
      const cell = el("span", "ct-cal-cell");
      if (day > today) {
        cell.classList.add("future");
      } else {
        const n = counts.get(ymd(day)) || 0;
        inRange += n;
        cell.dataset.level = String(Math.min(3, n));
        cell.title = `${day.getMonth() + 1}월 ${day.getDate()}일 · ${n ? `통화 ${n}건` : "통화 없음"}`;
      }
      col.append(cell);
    }
    grid.append(col);
  }
  grid.setAttribute("aria-label", `최근 ${WEEKS}주 통화 ${inRange}건`);
  head.append(el("span", "", `최근 ${WEEKS}주 통화 ${inRange}건`), legend());
  section.append(head, months, grid);
  return section;
}

function legend() {
  const box = el("span", "ct-legend");
  box.setAttribute("aria-hidden", "true");
  box.append("적음 ");
  for (let i = 0; i <= 3; i++) {
    const c = el("span", "ct-cal-cell");
    c.dataset.level = String(i);
    box.append(c);
  }
  box.append(" 많음 · 칸 하나 = 하루");
  return box;
}

let previewObserver = null;
const previewCache = new Map(); // recording id → 첫 줄들

function history(list) {
  const section = el("section", "ct-history");
  const head = el("div", "ct-history-head");
  head.append(el("h3", "", "통화 기록"), el("span", "muted", "최신순"));
  section.append(head);
  previewObserver?.disconnect();
  previewObserver = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        previewObserver.unobserve(e.target);
        loadPreview(Number(e.target.dataset.id), e.target);
      }
    },
    { root: nodes.main, rootMargin: "200px" },
  );
  if (!list.length) section.append(el("p", "hint pad", "통화가 없습니다."));
  for (const rec of list) {
    const row = el("button", "ct-call");
    row.type = "button";
    row.dataset.id = rec.id;
    const date = parseLocal(rec.recorded_at);
    const when = el("span", "ct-when");
    when.append(el("span", "ct-date", date ? dayLabel(date) : "날짜 없음"), el("span", "ct-time", date ? timeOfDay(date) : rec.file_name));
    const body = el("span", "ct-call-body");
    const preview = el("span", "ct-preview");
    preview.textContent = previewCache.get(rec.id) ?? (rec.status === "done" ? "…" : statusLine(rec));
    const tags = el("span", "ct-tags");
    tags.append(...tagsOf(rec.id).map(tagChip));
    body.append(preview, tags);
    row.append(when, body, el("span", "ct-dur", clock(rec.duration_ms)));
    row.title = `${rec.file_name} 열기`;
    row.addEventListener("click", () => openCall(rec.id, null));
    section.append(row);
    if (!previewCache.has(rec.id)) previewObserver.observe(row);
  }
  return section;
}

function statusLine(rec) {
  return { queued: "받아쓰기 대기 중", running: "받아쓰는 중", paused: "받아쓰기 멈춤", failed: "받아쓰기 실패" }[rec.status] || "";
}

async function loadPreview(id, row) {
  try {
    const segs = await api.getSegments(id);
    let text = "";
    for (const s of segs) {
      text += (text ? " " : "") + s.text.trim();
      if (text.length > 160) break;
    }
    if (!text) return;
    previewCache.set(id, text);
    row.querySelector(".ct-preview").textContent = text;
  } catch (err) {
    console.warn("[contacts] get_segments:", err);
  }
}

function renderTags() {
  if (!nodes) return;
  for (const row of nodes.main.querySelectorAll(".ct-call")) {
    row.querySelector(".ct-tags").replaceChildren(...tagsOf(Number(row.dataset.id)).map(tagChip));
  }
}

// ---------- 열기 ----------

async function refresh() {
  try {
    people = await api.contactStats();
  } catch (err) {
    console.warn("[contacts] contact_stats:", err);
    people = [];
  }
  dirty = false;
  if (!chosen || !people.some((p) => p.name === chosen)) chosen = people[0]?.name ?? null;
  renderPeople();
  if (chosen) await choose(chosen);
  else renderMain();
}

/** 상대방 보관함을 연다. name 을 주면 그 사람을 고른다. */
export async function openContacts(name = null) {
  if (!nodes) build();
  if (name) chosen = name;
  dirty = false; // 아래 refresh 가 받아 온다 (view 소식에서 한 번 더 받지 않게)
  showView("contacts");
  await refresh();
  if (name) nodes.list.querySelector(".ct-person.selected")?.scrollIntoView({ block: "nearest" });
}

export function initContacts() {
  build();
  on("recordings", () => {
    dirty = true;
    previewCache.clear();
    if (currentView() === "contacts") refresh();
  });
  on("tags", renderTags);
  on("view", ({ name }) => {
    if (name === "contacts" && dirty) refresh();
  });
}
