// 설정 탭의 "작업" 묶음: 전원 연결 시에만, 끝나면 알림, 새 버전 알림, 첫 실행 준비 다시 열기.
// (절전 막기는 받아쓰는 동안 늘 켜져 있어 설정이 없다. 창에는 켜진 채 잠긴 상자로 보여 준다.)
import { $ } from "../dom.js";
import { onSettingsOpen, onSettingsSave } from "../settings.js";
import { openSetup } from "./setup.js";

export function initJobSettings() {
  onSettingsOpen((status) => {
    const s = status.settings;
    $("set-power-only").checked = !!s.power_only;
    $("set-notify").checked = s.notify_on_done !== false;
    $("set-check-updates").checked = s.check_updates !== false;
  });
  onSettingsSave(async (draft) => {
    draft.power_only = $("set-power-only").checked;
    draft.notify_on_done = $("set-notify").checked;
    draft.check_updates = $("set-check-updates").checked;
  });
  $("open-setup-wizard").addEventListener("click", () => {
    openSetup();
  });
}
