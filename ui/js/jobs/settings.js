// 설정 창의 "작업" 묶음: 전원 연결 시에만, 끝나면 알림, SD 폴더 패턴, 첫 실행 준비 다시 열기.
// (절전 막기는 받아쓰는 동안 늘 켜져 있어 설정이 없다. 창에는 켜진 채 잠긴 상자로 보여 준다.)
import { $ } from "../dom.js";
import { onSettingsOpen, onSettingsSave } from "../settings.js";
import { openSetup } from "./setup.js";

const parseFolders = (text) =>
  text
    .split(/[,;\n]/)
    .map((s) => s.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean);

export function initJobSettings() {
  onSettingsOpen((status) => {
    const s = status.settings;
    $("set-power-only").checked = !!s.power_only;
    $("set-notify").checked = s.notify_on_done !== false;
    $("set-sd-folders").value = (s.sd_folders || []).join(", ");
  });
  onSettingsSave(async (draft) => {
    draft.power_only = $("set-power-only").checked;
    draft.notify_on_done = $("set-notify").checked;
    const folders = parseFolders($("set-sd-folders").value);
    draft.sd_folders = folders.length ? folders : ["Call", "Recordings"];
  });
  $("open-setup-wizard").addEventListener("click", () => {
    $("cancel-settings").click(); // 저장하지 않은 설정 창은 취소(미리 보기 되돌림)하고 마법사를 연다
    openSetup();
  });
}
