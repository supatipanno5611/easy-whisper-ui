// 설정 화면 (왼쪽 메뉴의 "설정" 탭): 화면(테마·글자 크기, localStorage) + 받아쓰기(모델·ffmpeg·언어, 백엔드 save_settings).
// 바꾸면 바로 저장한다. 다른 모듈은 onSettingsOpen 으로 칸을 채우고 onSettingsSave 로 저장할 값을 더한다.
import { $ } from "./dom.js";
import * as api from "./api.js";
import { refreshStatus } from "./state.js";
import { applyPrefs, loadPrefs, savePrefs } from "./prefs.js";
import { showView } from "./views.js";
import { showNotice } from "./notice.js";

let draft = null; // 지금 설정 (백엔드)
let prefsDraft = null;

const openHooks = [];
const saveHooks = [];
/** 설정 화면을 열 때: fn(status) */
export function onSettingsOpen(fn) {
  openHooks.push(fn);
}
/** 저장할 때: async fn(draft) — draft 를 고치거나 따로 저장한다. */
export function onSettingsSave(fn) {
  saveHooks.push(fn);
}

function showDraft() {
  $("model-path").value = draft.model_path || "";
  $("ffmpeg-path").value = draft.ffmpeg_path || "";
  $("language").value = draft.language;
  $("pref-theme").value = prefsDraft.theme;
  $("pref-font").value = String(prefsDraft.fontSize);
}

/** 설정 탭을 연다. */
export async function openSettings() {
  showView("settings");
  await loadSettings();
}

// 저장된 값으로 칸을 채운다. 앱을 켤 때도 한 번 채워 두어, 탭을 열 때 기본값이 잠깐 보이지 않게 한다.
async function loadSettings() {
  const status = await refreshStatus();
  draft = { ...status.settings };
  prefsDraft = loadPrefs();
  showDraft();
  $("data-dir").textContent = `받아쓴 자료는 ${status.data_dir} 에 있어요.`;
  for (const fn of openHooks) fn(status);
}

// 바꾼 것을 차례로 저장한다 (빠르게 여러 번 바꿔도 순서대로)
let saving = Promise.resolve();
function save() {
  if (!draft) return saving;
  saving = saving
    .then(async () => {
      draft.language = $("language").value;
      for (const fn of saveHooks) await fn(draft);
      await api.saveSettings(draft);
      savePrefs(prefsDraft);
      await refreshStatus();
    })
    .catch((err) => {
      console.error("[settings] 저장하지 못했어요", err);
      showNotice(`설정을 저장하지 못했어요. ${err?.message || err}`);
    });
  return saving;
}

/** 지금 값을 바로 저장한다 (저장이 끝나면 풀리는 Promise). */
export const saveSettingsNow = () => save();

export function initSettings() {
  // 켜고 끄는 칸은 스위치로 보인다 (모양만, 동작은 그대로)
  for (const box of document.querySelectorAll('#settings label.check input[type="checkbox"]')) box.classList.add("switch");

  $("open-settings").addEventListener("click", openSettings);
  loadSettings().catch((err) => console.error("[settings] 불러오지 못했어요", err));
  $("settings").addEventListener("submit", (event) => event.preventDefault());

  $("pref-theme").addEventListener("change", () => {
    prefsDraft.theme = $("pref-theme").value;
    applyPrefs(prefsDraft);
  });
  $("pref-font").addEventListener("change", () => {
    prefsDraft.fontSize = Number($("pref-font").value);
    applyPrefs(prefsDraft);
  });
  // 칸 하나를 바꿀 때마다 저장 (글 칸은 다 쓰고 나올 때)
  $("settings").addEventListener("change", () => save());

  $("pick-model").addEventListener("click", async () => {
    const path = await api.openDialog({ title: "모델 파일을 골라 주세요", filters: [{ name: "Whisper 모델", extensions: ["bin"] }] });
    if (path) {
      draft.model_path = path;
      showDraft();
      save();
    }
  });
  $("pick-ffmpeg").addEventListener("click", async () => {
    const path = await api.openDialog({ title: "ffmpeg 실행 파일을 골라 주세요" });
    if (path) {
      draft.ffmpeg_path = path;
      showDraft();
      save();
    }
  });
  $("clear-ffmpeg").addEventListener("click", () => {
    draft.ffmpeg_path = null;
    showDraft();
    save();
  });
}
