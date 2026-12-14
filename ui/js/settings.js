// 설정 창: 화면(테마·글자 크기, localStorage) + 받아쓰기(모델·ffmpeg·언어, 백엔드 save_settings).
// 2단계(ui-jobs)는 index.html 의 <dialog id="settings"> 에 fieldset 을 더하고 onSettingsSave 로 저장 단계를 끼운다.
import { $ } from "./dom.js";
import * as api from "./api.js";
import { refreshStatus } from "./state.js";
import { applyPrefs, loadPrefs, savePrefs } from "./prefs.js";

let draft = null; // 편집 중인 백엔드 설정
let prefsDraft = null;

const openHooks = [];
const saveHooks = [];
/** 설정 창을 열 때: fn(status) */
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

export async function openSettings() {
  const status = await refreshStatus();
  draft = { ...status.settings };
  prefsDraft = loadPrefs();
  showDraft();
  $("data-dir").textContent = `받아쓴 자료는 ${status.data_dir} 에 있어요.`;
  for (const fn of openHooks) fn(status);
  $("settings").showModal();
}

function cancel() {
  applyPrefs(loadPrefs()); // 미리 보기를 되돌린다
  $("settings").close();
}

async function save() {
  draft.language = $("language").value;
  for (const fn of saveHooks) await fn(draft);
  await api.saveSettings(draft);
  savePrefs(prefsDraft);
  $("settings").close();
  await refreshStatus();
}

export function initSettings() {
  // 켜고 끄는 칸은 스위치로 보인다 (모양만, 동작은 그대로)
  for (const box of document.querySelectorAll('#settings label.check input[type="checkbox"]')) box.classList.add("switch");

  $("open-settings").addEventListener("click", openSettings);

  $("pref-theme").addEventListener("change", () => {
    prefsDraft.theme = $("pref-theme").value;
    applyPrefs(prefsDraft);
  });
  $("pref-font").addEventListener("change", () => {
    prefsDraft.fontSize = Number($("pref-font").value);
    applyPrefs(prefsDraft);
  });

  $("pick-model").addEventListener("click", async () => {
    const path = await api.openDialog({ title: "모델 파일을 골라 주세요", filters: [{ name: "Whisper 모델", extensions: ["bin"] }] });
    if (path) {
      draft.model_path = path;
      showDraft();
    }
  });
  $("pick-ffmpeg").addEventListener("click", async () => {
    const path = await api.openDialog({ title: "ffmpeg 실행 파일을 골라 주세요" });
    if (path) {
      draft.ffmpeg_path = path;
      showDraft();
    }
  });
  $("clear-ffmpeg").addEventListener("click", () => {
    draft.ffmpeg_path = null;
    showDraft();
  });

  $("cancel-settings").addEventListener("click", cancel);
  $("settings").addEventListener("cancel", (event) => {
    // Esc 로 닫을 때도 미리 보기를 되돌린다
    event.preventDefault();
    cancel();
  });
  $("save-settings").addEventListener("click", () =>
    save().catch((err) => {
      console.error("[settings] 저장하지 못했어요", err);
      alert(`설정을 저장하지 못했어요: ${err}`);
    }),
  );
}
