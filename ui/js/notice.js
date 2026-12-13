// 상단 알림 줄: 모델·ffmpeg 없음, 파일 추가 결과, 받아쓰기 오류, 화면 오류.
import { $ } from "./dom.js";
import { on } from "./bus.js";
import { state } from "./state.js";

let extra = [];

function render() {
  const problems = [];
  const status = state.status;
  if (status && !status.model_found) problems.push("모델 파일이 없습니다. 설정에서 모델 파일을 지정하세요.");
  if (status && !status.ffmpeg_found) problems.push("ffmpeg를 찾을 수 없습니다. 설치하거나 설정에서 위치를 지정하세요.");
  problems.push(...extra);
  $("notice").hidden = problems.length === 0;
  $("notice").textContent = problems.join(" ");
  for (const fn of noticeHooks) fn($("notice"), status);
}

const noticeHooks = [];
/** 알림 줄을 그린 뒤 불린다: fn(node, status). 단추를 붙이거나 글을 바꾼다 (ui-jobs: 마법사 열기). */
export function onNoticeRender(fn) {
  noticeHooks.push(fn);
  render();
}

/** 한 번 보여 줄 말. 다음 상태 갱신까지 남는다. */
export function showNotice(message) {
  extra = message ? [message] : [];
  render();
}

export function initNotice() {
  on("status", render);
  // 화면 코드의 예기치 못한 오류도 알림 줄에 보여 준다(콘솔을 못 여는 배포판 대비).
  window.addEventListener("error", (event) => showNotice(`화면 오류: ${event.message}`));
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event.reason?.message || String(event.reason);
    console.error("[ui] 처리하지 못한 오류", event.reason);
    showNotice(`오류: ${reason}`);
  });
}
