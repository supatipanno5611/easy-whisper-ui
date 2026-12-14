// 이 통화에서 찾기(Ctrl+F): 본문 머리 아래 찾기 줄. 맞는 글을 강조하고, 파형 위에 위치를 표시하고,
// Enter/F3 으로 다음, Shift+Enter 로 이전 곳에 간다. "바꾸기…" 는 찾아 바꾸기 창을 연다.
import { $, el } from "../dom.js";
import { on } from "../bus.js";
import { state } from "../state.js";
import { rowElements } from "../transcript.js";
import { bind } from "../shortcuts.js";
import { currentView } from "../views.js";
import { goTo, setMarkerSource, selected } from "./common.js";

let query = "";
let matches = []; // 맞는 행의 index
let cursor = -1; // matches 안에서 지금 보고 있는 곳
let openReplace = () => {};

export function findQuery() {
  return query;
}

/** 찾아 바꾸기 창 여는 함수를 받아 둔다(순환 import 를 피하려고). */
export function setReplaceOpener(fn) {
  openReplace = fn;
}

// ---------- 강조 ----------

/** text 안의 q 를 대소문자 가리지 않고 <mark> 로 감싼 조각들. */
function pieces(text, q) {
  const out = [];
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  let from = 0;
  let at;
  while (needle && (at = lower.indexOf(needle, from)) >= 0) {
    out.push(text.slice(from, at), el("mark", "find-hit", text.slice(at, at + needle.length)));
    from = at + needle.length;
  }
  out.push(text.slice(from));
  return out;
}

function paint(li, segment) {
  const span = li.querySelector(":scope > .text");
  if (!span) return;
  const hit = !!query && segment.text.toLowerCase().includes(query.toLowerCase());
  if (hit || span.querySelector("mark.find-hit")) span.replaceChildren(...pieces(segment.text, hit ? query : ""));
  li.classList.toggle("find-match", hit);
}

/** 행 꾸미기: 새로 그려지는 행에도 강조. */
export function decorateFind(li, segment) {
  if (query) paint(li, segment);
}

// ---------- 찾기 ----------

function compute() {
  const q = query.toLowerCase();
  matches = q ? state.segments.flatMap((s, i) => (s.text.toLowerCase().includes(q) ? [i] : [])) : [];
}

function repaintAll() {
  const rows = rowElements();
  rows.forEach((li, i) => state.segments[i] && paint(li, state.segments[i]));
}

function updateMarkers() {
  setMarkerSource(
    "find",
    matches.map((i) => ({ ms: state.segments[i].start_ms, kind: "find" })),
  );
}

/** 받침이 있으면 withFinal, 없으면 without (한글이 아니면 "이(가)" 꼴로). */
function josa(word, withFinal, without) {
  const code = word.charCodeAt(word.length - 1);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 ? withFinal : without;
  return `${withFinal}(${without})`;
}

function updateCount() {
  const count = $("find-count");
  const q = `'${query}'`;
  if (!query) count.textContent = "";
  else if (!matches.length) count.textContent = `${q}${josa(query, "은", "는")} 이 통화에 없어요.`;
  else if (cursor >= 0) count.textContent = `${matches.length}번 중 ${cursor + 1}번째예요.`;
  else count.textContent = `${q}${josa(query, "이", "가")} ${matches.length}번 나와요.`;
  $("find-bar").classList.toggle("no-hit", !!query && !matches.length);
  $("find-prev").disabled = $("find-next").disabled = !matches.length;
}

function markCursor() {
  for (const li of $("rows").querySelectorAll(":scope > li.find-cursor")) li.classList.remove("find-cursor");
  const index = matches[cursor];
  if (index != null) rowElements()[index]?.classList.add("find-cursor");
}

/** 찾을 말을 바꾼다. */
export function setQuery(text) {
  query = text.trim();
  compute();
  cursor = -1;
  repaintAll();
  updateMarkers();
  updateCount();
}

function refresh() {
  if (!query) return;
  compute();
  if (cursor >= matches.length) cursor = matches.length - 1;
  repaintAll();
  updateMarkers();
  updateCount();
  markCursor();
}

/** dir: +1 다음, -1 이전. 지금 위치 기준으로 가까운 곳부터. */
export function step(dir) {
  if (!matches.length) return;
  if (cursor < 0) {
    const from = state.activeIndex;
    const i = dir > 0 ? matches.findIndex((m) => m > from) : matches.findLastIndex((m) => m < from);
    cursor = i >= 0 ? i : dir > 0 ? 0 : matches.length - 1;
  } else {
    cursor = (cursor + dir + matches.length) % matches.length;
  }
  const seg = state.segments[matches[cursor]];
  goTo(seg.start_ms);
  markCursor();
  updateCount();
}

// ---------- 찾기 줄 열고 닫기 ----------

export function openFind(prefill) {
  if (!selected()) return;
  const bar = $("find-bar");
  bar.hidden = false;
  const input = $("find-input");
  if (prefill != null) input.value = prefill;
  input.focus();
  input.select();
  if (input.value.trim() !== query) setQuery(input.value);
}

export function closeFind() {
  $("find-bar").hidden = true;
  $("find-input").value = "";
  setQuery("");
}

export function buildFindBar() {
  const bar = el("div", "find-bar");
  bar.id = "find-bar";
  bar.hidden = true;
  bar.setAttribute("role", "search");
  bar.innerHTML = `
    <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg>
    <input id="find-input" type="search" placeholder="이 통화에서 찾을 말" aria-label="이 통화에서 찾을 말" autocomplete="off" spellcheck="false">
    <button id="find-prev" class="btn ghost icon-btn" type="button" title="앞에 나온 곳 (Shift+Enter)" aria-label="앞에 나온 곳으로 가요">
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"></path></svg></button>
    <button id="find-next" class="btn ghost icon-btn" type="button" title="다음에 나온 곳 (Enter, F3)" aria-label="다음에 나온 곳으로 가요">
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"></path></svg></button>
    <span id="find-count" class="find-count" aria-live="polite"></span>
    <button id="find-replace" class="btn" type="button" title="찾아 바꾸기 (Ctrl+H)">바꾸기</button>
    <button id="find-close" class="btn ghost icon-btn" type="button" aria-label="찾기 닫기" title="닫기 (Esc)">
      <svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"></path></svg></button>`;
  return bar;
}

export function initFind() {
  const input = $("find-input");
  let timer = 0;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => setQuery(input.value), 120);
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      clearTimeout(timer);
      if (input.value.trim() !== query) setQuery(input.value);
      step(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeFind();
      $("rows-scroll").focus();
    }
  });
  $("find-prev").addEventListener("click", () => step(-1));
  $("find-next").addEventListener("click", () => step(1));
  $("find-close").addEventListener("click", closeFind);
  $("find-replace").addEventListener("click", () => openReplace(input.value.trim()));
  $("listen-find-open").addEventListener("click", () => openFind());

  const inDetail = () => currentView() === "detail" && selected();
  bind("Ctrl+F", () => inDetail() && openFind(), { inInputs: true, description: "이 통화에서 찾기" });
  bind("F3", () => inDetail() && step(1), { inInputs: true, description: "다음에 나온 곳으로 가기" });
  bind("Shift+F3", () => inDetail() && step(-1), { inInputs: true });
  bind("Ctrl+H", () => inDetail() && openReplace($("find-input").value.trim()), { inInputs: true, description: "찾아 바꾸기" });

  on("select", ({ changed }) => {
    if (changed) closeFind();
  });
  on("segments", refresh);
  on("segments-added", refresh);
  on("segment-changed", refresh);
  on("player-loaded", updateMarkers);
}
