// ui-search 시작점: 검색 결과(시안 C), 커맨드 팔레트, 상대방 보관함(시안 D), 태그.
// main.js 에서 initSearchUi() 한 줄로 켠다. 팔레트 훅은 ./palette.js 의 registerCommand.
import { $ } from "../dom.js";
import * as api from "../api.js";
import { state, selected, refreshRecordings } from "../state.js";
import { loadPrefs, savePrefs } from "../prefs.js";
import { pickFiles } from "../files.js";
import { openSettings } from "../settings.js";
import * as search from "../search.js";
import { initResults, clearFilters } from "./results.js";
import { initPalette, registerCommand, openPalette } from "./palette.js";
import { initContacts, openContacts } from "./contacts.js";
import { initTags, startEditing } from "./tags.js";

export { registerCommand, openPalette };

function builtInCommands() {
  registerCommand({ id: "file.add", label: "파일 추가", keywords: "녹음 열기 가져오기", run: () => pickFiles() });
  registerCommand({ id: "settings.open", label: "설정 열기", keywords: "모델 ffmpeg 언어 테마", run: () => openSettings() });
  registerCommand({ id: "contacts.open", label: "상대방 보관함 열기", keywords: "사람 연락처 달력", run: (name) => openContacts(typeof name === "string" ? name : null) });
  registerCommand({ id: "search.focus", label: "모든 통화 본문에서 찾기", shortcut: "/", keywords: "검색", run: () => search.focusSearch() });
  registerCommand({ id: "search.clearFilters", label: "검색 조건 모두 풀기", keywords: "필터 상대방 기간 태그", run: () => clearFilters() });
  registerCommand({
    id: "recording.retry",
    label: "다시 받아쓰기 (멈춘·실패한 통화)",
    keywords: "재시도 이어서 requeue",
    when: () => ["paused", "failed"].includes(selected()?.status),
    run: async () => {
      await api.requeue(state.selectedId);
      await refreshRecordings();
    },
  });
  registerCommand({ id: "recording.tag", label: "이 통화에 태그 붙이기", keywords: "태그 tag", when: () => state.selectedId != null, run: () => startEditing() });
  registerCommand({ id: "recording.copy", label: "받아쓴 글 복사", keywords: "텍스트 클립보드", when: () => state.selectedId != null && state.segments.length > 0, run: () => $("copy-text")?.click() });
  registerCommand({
    id: "jobs.open",
    label: "작업 현황 열기",
    keywords: "대기열 큐 진행",
    when: () => !!document.querySelector('#views > .view[data-view="jobs"]'),
    run: async () => (await import("../views.js")).showView("jobs"),
  });
  registerCommand({
    id: "theme.toggle",
    label: "밝게 / 어둡게 바꾸기",
    keywords: "다크 모드 테마",
    run: () => {
      const prefs = loadPrefs();
      const dark = document.documentElement.dataset.theme === "dark" || (prefs.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
      const next = { ...prefs, theme: dark ? "light" : "dark" };
      savePrefs(next);
    },
  });
}

export function initSearchUi() {
  initResults();
  initPalette();
  initContacts();
  initTags();
  builtInCommands();
  $("open-contacts")?.addEventListener("click", () => openContacts());
}
