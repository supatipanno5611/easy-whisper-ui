// 모든 통화 검색: 상단 검색창 → 오른쪽 "search" 화면에 결과. 결과를 누르면 그 통화의 그 행으로.
// 2단계(ui-search)가 결과 묶음·필터 칩·커맨드 팔레트로 키운다. renderResults 를 바꿔 끼우면 된다.
import { $, el } from "./dom.js";
import * as api from "./api.js";
import { selectRecording } from "./state.js";
import { on } from "./bus.js";
import { clock, dayLabel, parseLocal, timeOfDay } from "./format.js";
import { showView, currentView } from "./views.js";

export function searchInput() {
  return $("search");
}

/** Ctrl+K: 검색창으로. 이미 쓴 말은 골라 둔다. */
export function focusSearch() {
  const input = searchInput();
  input.focus();
  input.select();
}

export function clearSearch() {
  searchInput().value = "";
  if (currentView() === "search") showView("detail");
}

/** text 안의 query 를 모두 <mark> 로 감싼 요소. */
export function highlighted(text, query, className = "text") {
  const span = el("span", className);
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let from = 0;
  let at;
  while (q && (at = lower.indexOf(q, from)) >= 0) {
    span.append(text.slice(from, at), el("mark", "", text.slice(at, at + q.length)));
    from = at + q.length;
  }
  span.append(text.slice(from));
  return span;
}

function where(hit) {
  const date = parseLocal(hit.recorded_at);
  const name = hit.contact || hit.file_name;
  return date ? `${name} · ${dayLabel(date)} ${timeOfDay(date)}` : name;
}

/** 결과 그리기. 2단계에서 바꿔 끼울 수 있게 내보낸다. */
export let renderResults = function (hits, query) {
  $("search-summary").textContent = hits.length
    ? `"${query}" ${hits.length}건`
    : `"${query}"에 해당하는 내용이 없습니다.`;
  $("search-rows").replaceChildren(
    ...hits.map((hit) => {
      const li = el("li", "row");
      const body = el("span", "text");
      body.append(el("span", "where", where(hit)), highlighted(hit.segment.text, query, ""));
      li.append(el("time", "", clock(hit.segment.start_ms)), body);
      li.addEventListener("click", () => {
        clearSearch();
        selectRecording(hit.segment.recording_id, hit.segment.start_ms);
      });
      return li;
    }),
  );
};

export function setResultRenderer(fn) {
  renderResults = fn;
}

/** 결과를 가져오는 함수: fetch(query) → renderResults 에 넘길 값. 기본은 평평한 api.search. */
let fetchHits = (query) => api.search(query);
export function setSearchFetcher(fn) {
  fetchHits = fn;
}

let timer = 0;
async function run() {
  const query = searchInput().value.trim();
  if (!query) {
    if (currentView() === "search") showView("detail");
    return;
  }
  const hits = await fetchHits(query);
  if (searchInput().value.trim() !== query) return; // 그사이 입력이 바뀌었다
  showView("search");
  renderResults(hits, query);
}

export function initSearch() {
  const input = searchInput();
  // 목록에서 통화를 고르면 검색을 접는다.
  on("select", () => {
    if (currentView() === "search" || input.value) input.value = "";
  });
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(run, 200);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      clearSearch();
      input.blur();
    } else if (event.key === "Enter") {
      clearTimeout(timer);
      run();
    }
  });
}
