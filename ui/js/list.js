// 왼쪽 목록: 필터 칩(전체·진행 중·실패), 날짜 묶음, 녹음 항목(아바타·길이·상태 칩·진행률 막대).
import { $, el } from "./dom.js";
import { on } from "./bus.js";
import { state, selectRecording } from "./state.js";
import { clock, dayLabel, displayName, parseLocal, percent, statusText, timeOfDay } from "./format.js";

const ACTIVE = new Set(["queued", "running", "paused"]);

export const FILTERS = [
  { key: "all", label: "전체", test: () => true },
  { key: "active", label: "받아쓰는 중", test: (r) => ACTIVE.has(r.status) },
  { key: "failed", label: "손볼 것", test: (r) => r.status === "failed" },
];

function renderFilters() {
  $("filters").replaceChildren(
    ...FILTERS.map((f) => {
      const chip = el("button", "chip");
      chip.type = "button";
      chip.setAttribute("role", "tab");
      chip.setAttribute("aria-selected", String(state.filter === f.key));
      const n = state.recordings.filter(f.test).length;
      chip.append(f.label);
      // "전체"는 숫자를 빼고, 나머지는 있을 때만 붙인다
      if (f.key !== "all" && n) chip.append(" ", el("span", "count", String(n)));
      chip.addEventListener("click", () => {
        state.filter = f.key;
        render();
      });
      return chip;
    }),
  );
}

/** 녹음 항목 하나. 진행률 갱신 때 이 노드만 바꿔 끼운다. */
function item(rec) {
  const name = displayName(rec);
  const date = parseLocal(rec.recorded_at);
  const button = el("button", "rec" + (rec.id === state.selectedId ? " selected" : ""));
  button.type = "button";
  button.dataset.id = rec.id;
  if (rec.id === state.selectedId) button.setAttribute("aria-current", "true");

  const body = el("span", "rec-body"); // <button> 안이라 div 대신 span
  const top = el("span", "rec-line");
  top.append(el("span", "rec-name", name), el("span", "rec-dur", clock(rec.duration_ms)));
  // 둘째 줄: 끝난 녹음은 시각, 나머지는 상태를 말로
  const when = date ? timeOfDay(date) : rec.file_name;
  const sub = el("span", "rec-sub" + (rec.status === "failed" ? " failed" : ""), rec.status === "done" ? when : statusText(rec));
  sub.dataset.status = rec.status;
  if (rec.error) sub.title = rec.error;
  body.append(top, sub);

  if (rec.status === "running" || rec.status === "paused") {
    const bar = el("span", "bar");
    const fill = el("span");
    fill.style.width = `${percent(rec)}%`;
    bar.append(fill);
    body.append(bar);
  }

  button.append(body);
  button.title = rec.file_name;
  button.setAttribute("aria-label", `${name}, ${date ? timeOfDay(date) : ""}, ${clock(rec.duration_ms)}, ${statusText(rec)}`);
  button.addEventListener("click", () => selectRecording(rec.id));
  return button;
}

function renderItems() {
  const filter = FILTERS.find((f) => f.key === state.filter) || FILTERS[0];
  const shown = state.recordings.filter(filter.test);
  const now = new Date();
  const nodes = [];
  let lastLabel = null;
  for (const rec of shown) {
    const label = dayLabel(parseLocal(rec.recorded_at), now);
    if (label !== lastLabel) {
      nodes.push(el("div", "group-label", label));
      lastLabel = label;
    }
    nodes.push(item(rec));
  }
  $("recordings").replaceChildren(...nodes);
  const empty = $("empty");
  empty.hidden = shown.length > 0;
  empty.textContent = state.recordings.length
    ? "여기에 해당하는 녹음이 없어요."
    : "녹음 파일을 넣거나 창에 끌어다 놓아 주세요.";
}

function render() {
  renderFilters();
  renderItems();
}

/** 필터 칩과 목록을 다시 그린다 (FILTERS 를 바꾼 뒤). */
export function rerenderList() {
  render();
}

function replaceItem(id) {
  const rec = state.recordings.find((r) => r.id === id);
  const old = $("recordings").querySelector(`.rec[data-id="${id}"]`);
  if (rec && old) old.replaceWith(item(rec));
}

export function initList() {
  on("recordings", render);
  on("select", ({ changed }) => {
    if (!changed) return;
    for (const node of $("recordings").querySelectorAll(".rec")) {
      const on = Number(node.dataset.id) === state.selectedId;
      node.classList.toggle("selected", on);
      if (on) node.setAttribute("aria-current", "true");
      else node.removeAttribute("aria-current");
    }
  });
  on("progress", ({ id }) => replaceItem(id));
  render();
}
