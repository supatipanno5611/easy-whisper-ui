// 찾기 화면: 결과를 통화별로 묶고, 위에 결과를 한 문장으로 말하는 제목과 글자 고르기 단추(상대방·기간·태그·정확히 일치·정렬),
// 오른쪽 회색 칸에 앞뒤 대화("여기부터 듣기", "통화 전체 열기"). ↑↓ 로 결과를 옮기고 Enter 로 연다.
// search.js 의 setSearchFetcher / setResultRenderer 로 기본 평평한 결과를 바꿔 끼운다.
import { $, el } from "../dom.js";
import * as api from "../api.js";
import { on } from "../bus.js";
import { selectRecording } from "../state.js";
import { clock, dayLabel, displayName, parseLocal, timeOfDay } from "../format.js";
import { currentView, showView } from "../views.js";
import * as search from "../search.js";
import * as player from "../player.js";
import { bind } from "../shortcuts.js";
import { moveRow } from "../transcript.js";
import { markWords, openPopover, closePopover, tagList, ymd } from "./store.js";

// ---------- 필터 ----------

const PERIODS = [
  { key: "all", label: "전체 기간", days: null },
  { key: "7", label: "최근 7일", days: 7 },
  { key: "30", label: "최근 30일", days: 30 },
  { key: "90", label: "최근 90일", days: 90 },
  { key: "365", label: "최근 1년", days: 365 },
];
const SORTS = [
  { key: "recent", label: "최신순" },
  { key: "oldest", label: "오래된 순" },
  { key: "matches", label: "많이 나온 순" },
];

export const filters = { contact: null, period: "all", tags: [], exact: false, sort: "recent" };

function periodRange() {
  const p = PERIODS.find((x) => x.key === filters.period);
  if (!p || !p.days) return { from: null, to: null };
  const from = new Date();
  from.setDate(from.getDate() - (p.days - 1));
  return { from: ymd(from), to: null };
}

function anyFilter() {
  return !!(filters.contact || filters.period !== "all" || filters.tags.length || filters.exact);
}

/** 다른 모듈(상대방 보관함, 팔레트)이 필터를 바꾼다. 검색어가 있으면 다시 찾는다. */
export function setFilters(patch) {
  Object.assign(filters, patch);
  renderChips();
  rerun();
}

export function clearFilters() {
  setFilters({ contact: null, period: "all", tags: [], exact: false });
}

async function fetchGrouped(query) {
  const { from, to } = periodRange();
  const res = await api.searchGrouped({
    query,
    exact: filters.exact,
    contact: filters.contact,
    from,
    to,
    tags: filters.tags,
    limit: 200,
  });
  return { ...res, exact: filters.exact };
}

let rerunSeq = 0;
async function rerun() {
  const query = search.searchInput().value.trim();
  if (!query || !shell) return;
  const seq = ++rerunSeq;
  const res = await fetchGrouped(query);
  if (seq !== rerunSeq || search.searchInput().value.trim() !== query) return;
  showView("search");
  render(res, query);
}

// ---------- 틀 ----------

let shell = null; // { chips, summary, list, preview }

function buildShell() {
  const view = $("search-body"); // 위쪽 큰 검색칸(index.html)은 그대로 두고 아래만 바꾼다
  const head = el("div", "sr-head");
  const summary = el("h1", "sr-summary");
  summary.setAttribute("aria-live", "polite");
  const chips = el("div", "sr-chips");
  chips.setAttribute("role", "toolbar");
  chips.setAttribute("aria-label", "찾는 조건");
  head.append(summary, chips);

  const body = el("div", "sr-body");
  const list = el("div", "sr-list");
  list.tabIndex = -1;
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "검색 결과");
  const preview = el("aside", "sr-preview");
  preview.setAttribute("aria-label", "앞뒤 대화");
  body.append(list, preview);
  view.replaceChildren(head, body);
  shell = { chips, summary, list, preview };

  list.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      openSelected();
    }
  });
  renderChips();
}

// ---------- 고르기 단추 (글자 + 작은 꺾쇠) ----------

const SVG_NS = "http://www.w3.org/2000/svg";
function chevron() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "sr-chev");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M6 9l6 6 6-6");
  svg.append(path);
  return svg;
}

function chipButton(label, active, onClick, { menu = false, pressed = null } = {}) {
  const b = el("button", "sr-chip" + (active ? " active" : ""));
  b.type = "button";
  b.append(el("span", "sr-chip-label", label));
  if (menu) b.append(chevron());
  if (menu) b.setAttribute("aria-haspopup", "true");
  if (pressed != null) b.setAttribute("aria-pressed", String(pressed));
  b.addEventListener("click", () => onClick(b));
  return b;
}

/** 켜진 조건 옆의 작은 × (풀기). */
function chipGroup(button, active, clear, what) {
  const group = el("span", "sr-chip-group");
  group.append(button);
  if (active) {
    const x = el("button", "sr-chip-x", "×");
    x.type = "button";
    x.setAttribute("aria-label", `${what} 조건 풀기`);
    x.title = `${what} 조건을 풀어요`;
    x.addEventListener("click", clear);
    group.append(x);
  }
  return group;
}

function renderChips() {
  if (!shell) return;
  const period = PERIODS.find((p) => p.key === filters.period) || PERIODS[0];
  const sort = SORTS.find((s) => s.key === filters.sort) || SORTS[0];
  // 다시 그려도 키보드 포커스가 같은 칩에 남게
  const focusedAt = [...shell.chips.querySelectorAll(".sr-chip")].indexOf(document.activeElement);
  shell.chips.replaceChildren(
    chipGroup(
      chipButton(filters.contact || "모든 사람", !!filters.contact, contactMenu, { menu: true }),
      !!filters.contact,
      () => setFilters({ contact: null }),
      "상대방",
    ),
    chipGroup(
      chipButton(period.label, period.key !== "all", periodMenu, { menu: true }),
      period.key !== "all",
      () => setFilters({ period: "all" }),
      "기간",
    ),
    chipGroup(
      chipButton(filters.tags.length ? filters.tags.map((t) => "#" + t).join(" ") : "모든 태그", filters.tags.length > 0, tagMenu, { menu: true }),
      filters.tags.length > 0,
      () => setFilters({ tags: [] }),
      "태그",
    ),
    chipButton("정확히 일치", filters.exact, () => setFilters({ exact: !filters.exact }), { pressed: filters.exact }),
    chipButton(sort.label, false, sortMenu, { menu: true }),
  );
  if (focusedAt >= 0) shell.chips.querySelectorAll(".sr-chip")[focusedAt]?.focus();
}

/** 고르기 목록 (라디오/체크 모양). items: [{ label, sub?, on, pick }] */
function menuList(items, { multi = false } = {}) {
  const ul = el("ul", "menu-list");
  ul.setAttribute("role", "listbox");
  if (multi) ul.setAttribute("aria-multiselectable", "true");
  for (const item of items) {
    const li = el("li");
    const b = el("button", "menu-item");
    b.type = "button";
    b.setAttribute("role", "option");
    b.setAttribute("aria-selected", String(!!item.on));
    b.append(el("span", "menu-check", item.on ? "✓" : ""), el("span", "menu-label", item.label));
    if (item.sub) b.append(el("span", "menu-sub", item.sub));
    b.addEventListener("click", item.pick);
    li.append(b);
    ul.append(li);
  }
  ul.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    event.stopPropagation();
    const all = [...ul.querySelectorAll("button")];
    const i = all.indexOf(document.activeElement);
    all[Math.max(0, Math.min(all.length - 1, i + (event.key === "ArrowDown" ? 1 : -1)))]?.focus();
  });
  return ul;
}

let contactsCache = null;
async function contactMenu(anchor) {
  const box = el("div", "menu");
  const input = el("input", "menu-filter");
  input.type = "search";
  input.placeholder = "이름이나 번호로 찾기";
  input.setAttribute("aria-label", "상대방 찾기");
  const holder = el("div", "menu-scroll");
  box.append(input, holder);
  openPopover(anchor, box);
  input.focus();
  try {
    contactsCache = await api.contactStats();
  } catch (err) {
    console.warn("[ui-search] contact_stats:", err);
    contactsCache = contactsCache || [];
  }
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const people = contactsCache.filter((c) => !q || c.name.toLowerCase().includes(q)).slice(0, 60);
    const pick = (name) => () => {
      closePopover();
      anchor.focus();
      setFilters({ contact: name });
    };
    holder.replaceChildren(
      menuList([
        { label: "모든 사람", on: !filters.contact, pick: pick(null) },
        ...people.map((c) => ({ label: c.name, sub: `통화 ${c.recordings}개`, on: filters.contact === c.name, pick: pick(c.name) })),
      ]),
    );
  };
  input.addEventListener("input", draw);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      holder.querySelector("button")?.focus();
    } else if (event.key === "Enter") {
      event.preventDefault();
      holder.querySelectorAll("button")[input.value.trim() ? 1 : 0]?.click();
    }
  });
  draw();
}

function periodMenu(anchor) {
  const list = menuList(
    PERIODS.map((p) => ({
      label: p.label,
      on: filters.period === p.key,
      pick: () => {
        closePopover();
        anchor.focus();
        setFilters({ period: p.key });
      },
    })),
  );
  openPopover(anchor, list);
  list.querySelector('[aria-selected="true"]')?.focus();
}

function tagMenu(anchor) {
  const tags = tagList();
  const box = el("div", "menu");
  if (!tags.length) {
    box.append(el("p", "hint pad", "아직 단 태그가 없어요. 통화 위의 '태그 달기'로 달 수 있어요."));
    openPopover(anchor, box);
    return;
  }
  const draw = () => {
    const list = menuList(
      tags.map((t) => ({
        label: `#${t.name}`,
        sub: `통화 ${t.count}개`,
        on: filters.tags.some((x) => x.toLowerCase() === t.name.toLowerCase()),
        pick: () => {
          const on = filters.tags.some((x) => x.toLowerCase() === t.name.toLowerCase());
          const next = on ? filters.tags.filter((x) => x.toLowerCase() !== t.name.toLowerCase()) : [...filters.tags, t.name];
          setFilters({ tags: next });
          const idx = [...box.querySelectorAll("button")].indexOf(document.activeElement);
          draw();
          box.querySelectorAll("button")[Math.max(0, idx)]?.focus();
        },
      })),
      { multi: true },
    );
    box.replaceChildren(el("p", "menu-note", "고른 태그가 모두 달린 통화만 보여요"), list);
  };
  draw();
  openPopover(anchor, box);
  box.querySelector("button")?.focus();
}

function sortMenu(anchor) {
  const list = menuList(
    SORTS.map((s) => ({
      label: s.label,
      on: filters.sort === s.key,
      pick: () => {
        closePopover();
        anchor.focus();
        filters.sort = s.key;
        renderChips();
        if (last) render(last.res, last.query, true);
      },
    })),
  );
  openPopover(anchor, list);
  list.querySelector('[aria-selected="true"]')?.focus();
}

// ---------- 결과 ----------

let last = null; // { res, query }
let flat = []; // [{ group, match, node }]
let selectedIndex = -1;
const expanded = new Set(); // 모두 펼친 통화 id
const SHOW = 3;

function sortedGroups(groups) {
  const list = [...groups];
  if (filters.sort === "oldest") list.reverse();
  else if (filters.sort === "matches") list.sort((a, b) => b.match_count - a.match_count);
  return list;
}

function whenText(rec) {
  const date = parseLocal(rec.recorded_at);
  return date ? `${dayLabel(date)} ${timeOfDay(date)}` : "날짜 없음";
}

function card(group, query, exact) {
  const rec = group.recording;
  const node = el("section", "sr-group");
  node.dataset.id = rec.id;
  const head = el("h2", "sr-group-head");
  const name = el("button", "sr-name", displayName(rec));
  name.type = "button";
  name.title = "통화를 열어요";
  name.addEventListener("click", () => openCall(rec.id, group.matches[0]?.segment.start_ms ?? null));
  head.append(name, el("span", "sr-when", whenText(rec)));
  node.append(head);

  const hits = el("div", "sr-hits");
  const all = expanded.has(rec.id) ? group.matches : group.matches.slice(0, SHOW);
  for (const m of all) {
    const row = el("div", "sr-hit");
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    row.append(el("time", "", clock(m.segment.start_ms)), markWords(m.segment.text, query, exact));
    const index = flat.length;
    row.addEventListener("click", () => {
      select(index);
      shell.list.focus({ preventScroll: true });
    });
    row.addEventListener("dblclick", () => openCall(rec.id, m.segment.start_ms));
    flat.push({ group, match: m, node: row });
    hits.append(row);
  }
  node.append(hits);
  if (group.matches.length > all.length) {
    const more = el("button", "text-btn sr-more", `${group.matches.length - all.length}번 더 보기`);
    more.type = "button";
    more.addEventListener("click", () => {
      const keep = flat[selectedIndex]?.match.segment.id;
      expanded.add(rec.id);
      render(last.res, last.query, true, keep);
    });
    node.append(more);
  }
  return node;
}

function render(res, query, keepScroll = false, keepSegmentId = null) {
  if (!shell) buildShell();
  if (!last || last.query !== query) expanded.clear();
  const prevSelected = keepSegmentId ?? (keepScroll ? flat[selectedIndex]?.match.segment.id : null);
  last = { res, query };
  const scroll = shell.list.scrollTop;
  flat = [];
  const groups = sortedGroups(res.groups);
  const cards = groups.map((g) => card(g, query, res.exact));

  if (groups.length) {
    shell.summary.textContent = `통화 ${groups.length}개에서 ${res.total_matches}번 찾았어요`;
    const nodes = [...cards];
    if (res.truncated) nodes.push(el("p", "sr-note", "너무 많아서 앞쪽 결과만 보여요. 말을 더 붙여 좁혀 볼까요?"));
    shell.list.replaceChildren(...nodes);
  } else {
    shell.summary.textContent = `'${query}'${hasBatchim(query) ? "은" : "는"} 어느 통화에도 없어요`;
    const empty = el("div", "sr-empty");
    if (anyFilter()) {
      empty.append(el("p", "", "조건을 풀어 볼까요?"));
      const b = el("button", "btn", "조건 풀고 다시 찾기");
      b.type = "button";
      b.addEventListener("click", clearFilters);
      empty.append(b);
    } else {
      empty.append(el("p", "", "다른 말로 찾아 볼까요?"));
    }
    shell.list.replaceChildren(empty);
  }
  if (keepScroll) shell.list.scrollTop = scroll;
  else shell.list.scrollTop = 0;

  const again = prevSelected != null ? flat.findIndex((f) => f.match.segment.id === prevSelected) : -1;
  selectedIndex = -1;
  if (flat.length) select(again >= 0 ? again : 0, { scroll: !keepScroll });
  else renderPreview(null);
}

function select(index, { scroll = true } = {}) {
  if (!flat.length) return;
  index = Math.max(0, Math.min(flat.length - 1, index));
  const prev = flat[selectedIndex];
  if (prev) {
    prev.node.classList.remove("selected");
    prev.node.setAttribute("aria-selected", "false");
    prev.node.closest(".sr-group")?.classList.remove("selected");
  }
  selectedIndex = index;
  const cur = flat[index];
  cur.node.classList.add("selected");
  cur.node.setAttribute("aria-selected", "true");
  cur.node.closest(".sr-group")?.classList.add("selected");
  if (scroll) cur.node.scrollIntoView({ block: "nearest" });
  renderPreview(cur);
}

export function moveSelection(dir) {
  if (currentView() !== "search" || !flat.length) return false;
  select(selectedIndex + dir);
  return true;
}

/** 끝 글자에 받침이 있나. 한글이 아니면 null. */
function hasBatchim(word) {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  if (!(code >= 0 && code <= 11171)) return null;
  return code % 28 !== 0;
}

/** "김민수와 통화" — 받침에 따라 와/과. 한글로 끝나지 않으면 이름만. */
function callTitle(name) {
  const b = hasBatchim(name);
  return b == null ? name : `${name}${b ? "과" : "와"} 통화`;
}

function speakerName(s, rec) {
  if (s.speaker === "me") return "나";
  if (s.speaker === "other") return rec.contact || "상대방";
  return null;
}

let previewSeq = 0;
async function renderPreview(item) {
  const box = shell.preview;
  const seq = ++previewSeq;
  if (!item) {
    box.replaceChildren(el("p", "sr-pv-empty", "결과를 고르면 앞뒤 대화가 보여요."));
    return;
  }
  const rec = item.group.recording;
  const seg = item.match.segment;
  const head = el("div", "sr-pv-head");
  const date = parseLocal(rec.recorded_at);
  head.append(
    el("h2", "sr-pv-title", callTitle(displayName(rec))),
    el("div", "sr-pv-sub", [date ? dayLabel(date) : null, `${clock(seg.start_ms)} 앞뒤`].filter(Boolean).join(" · ")),
  );
  const rows = el("ol", "sr-pv-rows");
  const actions = el("div", "sr-pv-actions");
  const listen = el("button", "btn primary", "여기부터 듣기");
  listen.type = "button";
  listen.addEventListener("click", () => openCall(rec.id, seg.start_ms, { play: true }));
  const open = el("button", "btn ghost", "통화 전체 열기");
  open.type = "button";
  open.addEventListener("click", () => openCall(rec.id, seg.start_ms));
  actions.append(listen, open);
  box.replaceChildren(head, rows, actions);

  let context;
  try {
    context = await api.segmentContext(seg.id, 3);
  } catch (err) {
    console.warn("[ui-search] segment_context:", err);
    context = [seg];
  }
  if (seq !== previewSeq) return;
  rows.replaceChildren(
    ...context.map((s) => {
      const li = el("li", "sr-pv-row" + (s.id === seg.id ? " current" : ""));
      const meta = el("div", "sr-pv-meta");
      const who = speakerName(s, rec);
      if (who) meta.append(el("b", "", who), " · ");
      meta.append(el("time", "", clock(s.start_ms)));
      li.append(meta, s.id === seg.id ? markWords(s.text, last.query, last.res.exact) : el("span", "text", s.text));
      li.title = "여기부터 통화를 열어요";
      li.addEventListener("click", () => openCall(rec.id, s.start_ms));
      return li;
    }),
  );
}

/** 통화를 그 시각에서 연다. play 면 바로 듣는다. */
export async function openCall(id, ms, { play = false } = {}) {
  await selectRecording(id, ms);
  if (play && ms != null) player.seek(ms, { play: true });
}

/** Enter: 고른 결과의 통화를 그 행에서 연다. */
function openSelected() {
  const cur = flat[selectedIndex];
  if (cur) openCall(cur.group.recording.id, cur.match.segment.start_ms);
}

// ---------- 시작 ----------

export function initResults() {
  search.setSearchFetcher(fetchGrouped);
  search.setResultRenderer((res, query) => render(res, query));
  buildShell();

  // 검색 화면에서는 ↑↓ 가 결과를 옮긴다 (그 밖에서는 원래대로 이전/다음 행).
  bind("ArrowUp", () => moveSelection(-1) || moveRow(-1), { description: "이전 행 (검색에서는 이전 결과)" });
  bind("ArrowDown", () => moveSelection(1) || moveRow(1), { description: "다음 행 (검색에서는 다음 결과)" });
  renderPreview(null);

  // 검색창에서 ↑↓ 는 결과를 옮기고, Enter 는 (이미 보이는 결과가 이 검색어의 것이면) 고른 결과를 연다.
  const input = search.searchInput();
  input.addEventListener("keydown", (event) => {
    if (currentView() !== "search" || event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveSelection(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" && last && last.query === input.value.trim() && flat[selectedIndex]) {
      openSelected();
    }
  });
  on("tags", () => {
    // 지운 태그가 필터에 남아 있으면 뺀다
    const names = new Set(tagList().map((t) => t.name.toLowerCase()));
    const kept = filters.tags.filter((t) => names.has(t.toLowerCase()));
    if (kept.length !== filters.tags.length) setFilters({ tags: kept });
  });
  on("view", ({ name }) => name !== "search" && closePopover());
}
