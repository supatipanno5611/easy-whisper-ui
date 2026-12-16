// 새 버전 알림 띠: 켤 때(그리고 켜 둔 채로 하루가 지날 때마다) 최신 버전을 묻는다.
// 닫으면 그 버전은 다시 알리지 않는다. 설치는 사람이 릴리스 페이지에서 한다.
import * as api from "./api.js";
import { $ } from "./dom.js";

const DISMISSED = "ewu.updateDismissed";
const DAY = 24 * 60 * 60 * 1000;

async function check() {
  let update = null;
  try {
    update = await api.checkUpdate();
  } catch (err) {
    console.warn("[update] 새 버전을 확인하지 못했어요", err); // 인터넷이 없을 때 등: 조용히 넘어간다
    return;
  }
  if (!update || localStorage.getItem(DISMISSED) === update.version) return;
  $("update-text").textContent = `새 버전(${update.version})이 나왔어요. 지금 쓰는 버전은 ${update.current}이에요.`;
  $("update-bar").dataset.version = update.version;
  $("update-bar").hidden = false;
}

export function initUpdate() {
  $("update-open").addEventListener("click", () => {
    api.openReleases().catch((err) => console.error("[update]", err));
  });
  $("update-close").addEventListener("click", () => {
    localStorage.setItem(DISMISSED, $("update-bar").dataset.version || "");
    $("update-bar").hidden = true;
  });
  setTimeout(check, 3000); // 시작할 때 할 일을 먼저 끝내고
  setInterval(check, DAY);
}
