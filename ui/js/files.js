// 파일 추가: 단추(파일 고르기)와 창에 끌어다 놓기.
import { $ } from "./dom.js";
import * as api from "./api.js";
import { refreshRecordings, refreshStatus } from "./state.js";
import { showNotice } from "./notice.js";

export async function addPaths(paths) {
  if (!paths.length) return;
  const outcome = await api.addFiles(paths);
  const notes = [];
  if (outcome.added) notes.push(`${outcome.added}개 추가`);
  if (outcome.duplicates) notes.push(`${outcome.duplicates}개는 이미 있음`);
  if (outcome.failed.length) {
    const [path, reason] = outcome.failed[0];
    notes.push(`${outcome.failed.length}개 실패 (${path.split(/[\\/]/).pop()}: ${reason})`);
  }
  await refreshRecordings();
  await refreshStatus();
  showNotice(notes.join(", "));
}

export async function pickFiles() {
  const picked = await api.openDialog({ multiple: true, title: "음성 파일 선택" });
  if (picked) await addPaths(Array.isArray(picked) ? picked : [picked]);
}

export function initFiles() {
  $("add").addEventListener("click", pickFiles);
  api.listen(api.EVENTS.dragDrop, (event) => addPaths(event.payload.paths || []));
}
