// 녹음 지우기: 녹음 머리의 "지우기" → 확인 창(닫기 / 지우기) → 백엔드 delete_recording.
// 받아쓴 글·북마크·태그와 앱이 만든 소리 사본이 지워지고, 원본 파일은 남는다.
import { $, el, toast } from "./dom.js";
import { emit, on } from "./bus.js";
import * as api from "./api.js";
import { state, selected, selectRecording, refreshRecordings } from "./state.js";
import { displayName } from "./format.js";
import { showNotice } from "./notice.js";

let target = null; // 지우려는 녹음 id

/** 지금 고른 녹음을 지울지 묻는다. */
export function askDelete(rec = selected()) {
  if (!rec) return;
  target = rec.id;
  $("delete-title").textContent = `${displayName(rec)} 녹음을 지울까요?`;
  $("delete-lead").textContent =
    rec.status === "running"
      ? "받아쓰기를 멈추는 대로 지워요. 받아쓴 글과 북마크도 함께 지워져요. 휴대폰에서 옮긴 원본 파일은 그대로 남아요."
      : "받아쓴 글과 북마크도 함께 지워져요. 휴대폰에서 옮긴 원본 파일은 그대로 남아요.";
  $("delete-confirm").disabled = false;
  $("delete-dialog").showModal();
}

async function confirmDelete() {
  if (target == null) return;
  const id = target;
  const button = $("delete-confirm");
  button.disabled = true;
  button.textContent = "지우는 중…";
  try {
    // 지울 녹음 다음(아래) 녹음을 미리 정해 둔다
    const list = state.recordings;
    const at = list.findIndex((r) => r.id === id);
    const next = list[at + 1] || list[at - 1] || null;
    await api.deleteRecording(id);
    $("delete-dialog").close();
    if (state.selectedId === id) {
      if (next) selectRecording(next.id);
      else {
        state.selectedId = null;
        state.segments = [];
        emit("select", { id: null, seekMs: null, changed: true });
        emit("segments", { seekMs: null });
      }
    }
    await refreshRecordings();
    toast("녹음을 지웠어요.");
  } catch (err) {
    $("delete-dialog").close();
    showNotice(`녹음을 지우지 못했어요. ${err?.message || err}`);
  } finally {
    button.textContent = "지우기";
    target = null;
  }
}

export function initDelete() {
  const button = el("button", "btn ghost delete-open", "지우기");
  button.type = "button";
  button.id = "delete-recording";
  button.title = "이 녹음을 지워요";
  button.addEventListener("click", () => askDelete());
  $("detail-actions").append(button);
  $("delete-confirm").addEventListener("click", confirmDelete);
  const paint = () => (button.hidden = !selected());
  on("select", paint);
  on("recordings", paint);
  paint();
}
