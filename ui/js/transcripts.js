// 받아쓴 글 폴더: 설정 탭에서 폴더를 정하고 빼기, 이미 받아쓴 녹음도 넣을지 묻기, 쓰지 못했을 때 알림.
// 파일을 쓰는 일은 백엔드(src-tauri/src/transcripts.rs)가 한다.
import { $, el, toast } from "./dom.js";
import * as api from "./api.js";
import { onSettingsOpen, onSettingsSave, saveSettingsNow } from "./settings.js";

let folder = null; // 지금 정한 폴더 (경로 문자열) 또는 null

const folderName = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

function paint() {
  const list = $("transcript-folder");
  list.replaceChildren();
  if (folder) {
    const row = el("li", "folder-row");
    const name = el("span", "folder-path", folder);
    name.title = folder;
    const remove = el("button", "text-btn folder-remove", "빼기");
    remove.type = "button";
    remove.setAttribute("aria-label", "받아쓴 글 폴더 빼기");
    remove.addEventListener("click", async () => {
      folder = null;
      paint();
      await saveSettingsNow();
      toast("이제 받아쓴 글을 파일로 쓰지 않아요. 이미 쓴 파일은 그대로 있어요.");
    });
    row.append(name, remove);
    list.append(row);
  }
  $("transcript-folder-empty").hidden = Boolean(folder);
  $("pick-transcript-folder").textContent = folder ? "폴더 바꾸기" : "폴더 정하기";
}

async function pickFolder() {
  const path = await api.openDialog({ directory: true, title: "받아쓴 글 폴더 고르기" });
  if (!path || path === folder) return;
  folder = path;
  paint();
  await saveSettingsNow();
  const held = await api.transcriptsHeld();
  if (held > 0) {
    $("backfill-lead").textContent =
      `이미 받아쓴 녹음 ${held}개를 ${folderName(path)} 폴더에 넣을 수 있어요. 앞으로 받아쓰는 녹음은 알아서 넣어요.`;
    $("backfill-confirm").disabled = false;
    $("backfill-dialog").showModal();
  } else {
    toast(`받아쓰기가 끝나면 ${folderName(path)} 폴더에 글을 써 둘게요.`);
  }
}

async function backfill() {
  const button = $("backfill-confirm");
  button.disabled = true;
  try {
    const n = await api.transcriptsBackfill();
    $("backfill-dialog").close();
    toast(`녹음 ${n}개를 ${folderName(folder || "")} 폴더에 넣었어요.`);
  } catch (err) {
    $("backfill-dialog").close();
    toast(String(err));
  }
}

export function initTranscripts() {
  onSettingsOpen((status) => {
    folder = status.settings.transcript_folder ? String(status.settings.transcript_folder) : null;
    paint();
  });
  onSettingsSave(async (draft) => {
    draft.transcript_folder = folder;
  });
  $("pick-transcript-folder").addEventListener("click", pickFolder);
  $("backfill-confirm").addEventListener("click", backfill);
  api.listen(api.JOB_EVENTS.transcriptsFailed, (event) => toast(String(event.payload || "받아쓴 글을 쓰지 못했어요.")));
}
