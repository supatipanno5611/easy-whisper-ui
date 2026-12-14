// 시안 D: 상대방별 보관함 (views 의 "contacts" 화면).
// 왼쪽 상대방 목록(이름·마지막 통화 날짜), 오른쪽 이름·한 줄 요약·이 사람과 한 통화에서 찾기·통화 목록.
import { $, el } from "../dom.js";
import * as api from "../api.js";
import { on } from "../bus.js";
import { dayLabel, longDuration, parseLocal, timeOfDay } from "../format.js";
import { currentView, showView } from "../views.js";
import * as search from "../search.js";
import { tagsOf } from "./store.js";
import { openCall, setFilters } from "./results.js";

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
  return date ? dayLabel(date) : "";
}

// 숫자 끝의 받침 여부 (0 영, 1 일, 3 삼, 6 육, 7 칠, 8 팔 은 받침이 있다)
const DIGIT_BATCHIM = { 0: true, 1: true, 2: false, 3: true, 4: false, 5: false, 6: true, 7: true, 8: true, 9: false };

/** 이름 뒤에 붙는 "와/과". */
function withParticle(name) {
  const last = name.trim().slice(-1);
  const code = last.charCodeAt(0) - 0xac00;
  let batchim = false;
  if (code >= 0 && code < 11172) batchim = code % 28 !== 0;
  else if (last in DIGIT_BATCHIM) batchim = DIGIT_BATCHIM[last];
  return `${name}${batchim ? "과" : "와"}`;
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
      b.append(el("span", "ct-name", p.name), el("span", "ct-last", lastLabel(p.last_at)));
      b.title = p.is_contact ? `${p.name} · ${p.recordings}번 통화` : `${p.name} · 상대방 정보가 없어 파일 이름으로 묶었어요`;
      b.addEventListener("click", () => choose(p.name));
      return b;
    }),
  );
  if (!shown.length) nodes.list.append(el("p", "ct-empty", people.length ? "맞는 상대방이 없어요." : "아직 통화가 없어요."));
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

function monthDay(date) {
  const md = `${date.getMonth() + 1}월 ${date.getDate()}일`;
  return date.getFullYear() === new Date().getFullYear() ? md : `${date.getFullYear()}년 ${md}`;
}

/** 31분, 1시간 2분 (1분이 안 되면 초) */
function minutes(ms) {
  if (ms < 60000) return longDuration(ms);
  const m = Math.round(ms / 60000);
  const h = Math.floor(m / 60);
  if (!h) return `${m}분`;
  return m % 60 ? `${h}시간 ${m % 60}분` : `${h}시간`;
}

/** "11월 28일부터 7번 통화했어요. 모두 2시간 14분이에요." */
function summary(p, list) {
  let first = null;
  for (const r of list) {
    const d = parseLocal(r.recorded_at);
    if (d && (!first || d < first)) first = d;
  }
  const n = p.recordings;
  const parts = [
    n === 1
      ? first ? `${monthDay(first)}에 한 번 통화했어요.` : "한 번 통화했어요."
      : first ? `${monthDay(first)}부터 ${n}번 통화했어요.` : `${n}번 통화했어요.`,
  ];
  if (p.total_ms > 0) {
    const t = minutes(p.total_ms);
    // 받침이 있으면 "이에요", 없으면 "예요" (18초예요 / 2시간 14분이에요)
    const code = t.charCodeAt(t.length - 1) - 0xac00;
    const batchim = code >= 0 && code < 11172 && code % 28 !== 0;
    parts.push(n === 1 ? `${t} 동안이었어요.` : `모두 ${t}${batchim ? "이에요" : "예요"}.`);
  }
  if (!p.is_contact) parts.push("상대방 정보가 없어 파일 이름으로 묶었어요.");
  return parts.join(" ");
}

function renderMain() {
  const p = people.find((x) => x.name === chosen);
  const main = nodes.main;
  if (!p) {
    main.replaceChildren(el("p", "ct-empty", people.length ? "왼쪽에서 상대방을 골라 주세요." : "통화를 넣으면 상대방별로 모아 보여 드려요."));
    return;
  }
  const wrap = el("div", "ct-wrap");
  const name = el("h2", "ct-name-big", p.name);
  const sub = el("p", "ct-summary", summary(p, calls));

  // 이 사람과 한 통화에서 찾기: 상대방 필터를 걸고 위쪽 검색창으로 넘긴다.
  const find = el("label", "ct-find");
  find.innerHTML =
    '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5"></path></svg>';
  const input = el("input", "ct-find-input");
  input.type = "search";
  input.placeholder = `${withParticle(p.name)} 한 통화에서 찾기`;
  input.setAttribute("aria-label", input.placeholder);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing || event.key !== "Enter") return;
    event.preventDefault();
    const q = input.value.trim();
    setFilters({ contact: p.name });
    search.focusSearch();
    if (q) {
      const box = search.searchInput();
      box.value = q;
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  find.append(input);

  wrap.append(name, sub, find, history(calls));
  main.replaceChildren(wrap);
  main.scrollTop = 0;
}

let previewObserver = null;
const previewCache = new Map(); // recording id → 첫 줄들

function history(list) {
  const section = el("section", "ct-history");
  section.setAttribute("aria-label", "통화 목록, 최근 것부터");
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
  if (!list.length) section.append(el("p", "ct-empty", "아직 통화가 없어요."));
  for (const rec of list) {
    const row = el("button", "ct-call");
    row.type = "button";
    row.dataset.id = rec.id;
    const date = parseLocal(rec.recorded_at);
    const top = el("span", "ct-call-top");
    top.append(el("span", "ct-date", date ? `${monthDay(date)} ${timeOfDay(date)}` : rec.file_name), el("span", "ct-dur", minutes(rec.duration_ms)));
    const preview = el("span", "ct-preview");
    preview.textContent = previewCache.get(rec.id) ?? (rec.status === "done" ? "…" : statusLine(rec));
    const tags = el("span", "ct-tags", tagText(rec.id));
    row.append(top, preview, tags);
    row.title = rec.file_name;
    row.addEventListener("click", () => openCall(rec.id, null));
    section.append(row);
    if (!previewCache.has(rec.id)) previewObserver.observe(row);
  }
  return section;
}

function statusLine(rec) {
  return { queued: "받아쓰기를 기다리고 있어요.", running: "받아쓰고 있어요.", paused: "받아쓰기를 멈췄어요.", failed: "받아쓰지 못했어요." }[rec.status] || "";
}

/** "#계약 #잔금" (글자만) */
function tagText(id) {
  return tagsOf(id).map((t) => `#${t}`).join(" ");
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
    row.querySelector(".ct-tags").textContent = tagText(Number(row.dataset.id));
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
