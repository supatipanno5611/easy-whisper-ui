// 파일 추가: 단추(파일 고르기)와 창에 끌어다 놓기.
import { $, toast } from "./dom.js";
import * as api from "./api.js";
import { refreshRecordings, refreshStatus } from "./state.js";
import { showNotice } from "./notice.js";

export async function addPaths(paths) {
  if (!paths.length) return;
  const outcome = await api.addFiles(paths);
  const notes = [];
  if (outcome.added) notes.push(`녹음 ${outcome.added}개를 넣었어요. 차례대로 받아써 드릴게요.`);
  if (outcome.duplicates) notes.push(`${outcome.duplicates}개는 이미 있어서 건너뛰었어요.`);
  await refreshRecordings();
  await refreshStatus();
  if (outcome.failed.length) {
    // 못 넣은 파일은 알림 줄에 남긴다 (사라지면 안 되는 말)
    const [path, reason] = outcome.failed[0];
    const more = outcome.failed.length > 1 ? ` 외 ${outcome.failed.length - 1}개` : "";
    showNotice(`${path.split(/[\\/]/).pop()}${more}를 넣지 못했어요. ${reason}`);
  } else {
    showNotice("");
  }
  // 잘 된 일은 잠깐 뜨는 알림으로
  if (notes.length) toast(notes.join(" "), 3000);
}

export async function pickFiles() {
  const picked = await api.openDialog({ multiple: true, title: "녹음 파일 고르기" });
  if (picked) await addPaths(Array.isArray(picked) ? picked : [picked]);
}

export function initFiles() {
  $("add").addEventListener("click", pickFiles);
  api.listen(api.EVENTS.dragDrop, (event) => addPaths(event.payload.paths || []));
}
