// 왼쪽 메뉴: 통화 · 찾기 · 상대방 · 작업 · (받아쓰는 중) · 설정.
// 지금 화면을 진하게 표시하고, 통화 목록은 "통화" 화면에서만 보인다.
import { $ } from "./dom.js";
import * as api from "./api.js";
import { on } from "./bus.js";
import { state, selectRecording } from "./state.js";
import { displayName, percent } from "./format.js";
import { currentView, showView } from "./views.js";
import { estimate } from "./jobs/live.js";

let loaded = false; // 목록을 한 번 받아 오기 전에는 "녹음 없음" 화면을 띄우지 않는다
const NAV_OF_VIEW = { detail: "detail", search: "search", contacts: "contacts", jobs: "jobs", settings: "settings", guide: "guide" };

function paintNav() {
  const view = currentView();
  for (const item of document.querySelectorAll(".rail .nav-item[data-nav]")) {
    if (NAV_OF_VIEW[view] === item.dataset.nav) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
  const none = loaded && state.recordings.length === 0;
  document.querySelector(".shell")?.classList.toggle("no-list", view !== "detail" || none);
  // 녹음이 하나도 없으면 통화 화면 대신 첫 화면 문장을 보여 준다
  $("view-detail").classList.toggle("is-empty", none);
  $("first-empty").hidden = !none;
}

function paintCounts() {
  const calls = state.recordings.length;
  $("nav-calls-count").textContent = calls ? String(calls) : "";
  const people = new Set(state.recordings.map((r) => r.contact).filter(Boolean)).size;
  $("nav-contacts-count").textContent = people ? String(people) : "";
}

function paintStatus() {
  const rec = state.recordings.find((r) => r.status === "running");
  const box = $("rail-status");
  box.hidden = !rec;
  if (!rec) return;
  // 목록과 같은 추정값(조각 사이에도 흐르는 값)을 쓴다
  const est = estimate(rec.id);
  const pct = est && est.totalMs ? Math.min(100, Math.floor((est.doneMs / est.totalMs) * 100)) : percent(rec);
  $("rail-status-name").textContent = `${displayName(rec)} 통화 ${pct}%`;
  $("rail-status-bar").style.width = `${pct}%`;
  box.dataset.id = rec.id;
}

export function initRail() {
  $("nav-calls").addEventListener("click", () => showView("detail"));
  $("nav-guide").addEventListener("click", () => showView("guide"));
  const support = () => api.openSupport().catch((err) => console.error("[support]", err));
  $("rail-support").addEventListener("click", support);
  $("guide-support").addEventListener("click", support);
  $("nav-search").addEventListener("click", async () => {
    showView("search");
    (await import("./search.js")).focusSearch();
  });
  $("rail-status").addEventListener("click", () => {
    const id = Number($("rail-status").dataset.id);
    showView("detail");
    if (id) selectRecording(id);
  });
  $("first-add").addEventListener("click", async () => (await import("./files.js")).pickFiles());
  $("first-folder").addEventListener("click", async () => (await import("./folders.js")).openFolderSettings({ pick: true }));
  on("view", paintNav);
  on("recordings", () => {
    // 고른 통화가 없으면(처음 열 때, 첫 녹음을 넣었을 때) 맨 위(가장 최근) 통화를 열어 둔다
    if (state.selectedId == null && state.recordings.length) selectRecording(state.recordings[0].id);
    loaded = true;
    paintNav();
    paintCounts();
    paintStatus();
  });
  on("progress", paintStatus);
  on("jobs-tick", paintStatus);
  on("jobs-live", paintStatus);
  paintNav();
  paintCounts();
}
