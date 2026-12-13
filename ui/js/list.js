// 왼쪽 목록: 필터 칩(전체·진행 중·실패), 날짜 묶음, 통화 항목(아바타·길이·상태 칩·진행률 막대).
import { $, el } from "./dom.js";
import { on } from "./bus.js";
import { state, selectRecording } from "./state.js";
import { clock, dayLabel, displayName, initial, parseLocal, percent, statusText, timeOfDay, tint } from "./format.js";

const ACTIVE = new Set(["queued", "running", "paused"]);

export const FILTERS = [
  { key: "all", label: "전체", test: () => true },
  { key: "active", label: "진행 중", test: (r) => ACTIVE.has(r.status) },
  { key: "failed", label: "실패", test: (r) => r.status === "failed" },
];

function renderFilters() {
  $("filters").replaceChildren(
    ...FILTERS.map((f) => {
      const chip = el("button", "chip");
      chip.type = "button";
      chip.setAttribute("aria-pressed", String(state.filter === f.key));
      chip.append(f.label, " ", el("span", "count", String(state.recordings.filter(f.test).length)));
      chip.addEventListener("click", () => {
        state.filter = f.key;
        render();
      });
      return chip;
    }),
  );
}

/** 통화 항목 하나. 진행률 갱신 때 이 노드만 바꿔 끼운다. */
function item(rec) {
  const name = displayName(rec);
  const date = parseLocal(rec.recorded_at);
  const button = el("button", "rec" + (rec.id === state.selectedId ? " selected" : ""));
  button.type = "button";
  button.dataset.id = rec.id;
  if (rec.id === state.selectedId) button.setAttribute("aria-current", "true");

  const avatar = el("span", "avatar", initial(name));
  avatar.dataset.tint = tint(name);
  avatar.setAttribute("aria-hidden", "true");

  const body = el("span", "rec-body"); // <button> 안이라 div 대신 span
  const top = el("span", "rec-line");
  top.append(el("span", "rec-name", name), el("span", "rec-dur", clock(rec.duration_ms)));
  const bottom = el("span", "rec-line");
  const status = el("span", "status", statusText(rec));
  status.dataset.status = rec.status;
  if (rec.error) status.title = rec.error;
  bottom.append(el("span", "rec-time", date ? timeOfDay(date) : rec.file_name), status);
  body.append(top, bottom);

  if (rec.status === "running" || rec.status === "paused") {
    const bar = el("span", "bar");
    const fill = el("span");
    fill.style.width = `${percent(rec)}%`;
    bar.append(fill);
    body.append(bar);
  }

  button.append(avatar, body);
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
    ? "이 조건에 맞는 통화가 없습니다."
    : "음성 파일을 추가하거나 창에 끌어다 놓으세요.";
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
