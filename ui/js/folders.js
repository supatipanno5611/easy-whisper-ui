// 녹음 폴더: 설정 탭의 목록(추가·빼기), 작업 탭의 요약, 첫 화면 단추,
// 새로 넣었을 때 알림, 원본 파일이 사라진 통화의 알림.
// 폴더를 지켜보고 녹음을 넣는 일은 백엔드(src-tauri/src/folders.rs)가 한다.
import { $, el, toast } from "./dom.js";
import { emit, on } from "./bus.js";
import * as api from "./api.js";
import { refreshRecordings, selected } from "./state.js";
import { onSettingsOpen, onSettingsSave, openSettings } from "./settings.js";

let folders = []; // 설정 탭에서 고치는 목록 (경로 문자열)
/** 작업 탭에 보여 줄 폴더 상태: [{ path, exists, recordings }] */
let statuses = [];

const folderName = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;

// 설정 화면의 바뀜 이벤트로 바로 저장되게 한다 (settings.js 가 change 를 듣는다)
const saveNow = () => $("settings").dispatchEvent(new Event("change"));

function paintList() {
  const list = $("watch-folders");
  list.replaceChildren(
    ...folders.map((path) => {
      const row = el("li", "folder-row");
      const name = el("span", "folder-path", path);
      name.title = path;
      const remove = el("button", "text-btn folder-remove", "빼기");
      remove.type = "button";
      remove.setAttribute("aria-label", `${folderName(path)} 폴더 빼기`);
      remove.addEventListener("click", () => {
        folders = folders.filter((f) => f !== path);
        paintList();
        saveNow();
      });
      row.append(name, remove);
      return row;
    }),
  );
  $("watch-folders-empty").hidden = folders.length > 0;
}

/** 폴더를 골라 목록에 더한다. */
async function addFolder() {
  const path = await api.openDialog({ directory: true, title: "녹음 폴더 고르기" });
  if (!path || folders.includes(path)) return;
  folders.push(path);
  paintList();
  saveNow();
  toast(`${folderName(path)} 폴더를 지켜볼게요. 녹음이 있으면 곧 넣어요.`);
}

/** 설정 탭의 녹음 폴더 묶음으로 간다. pick 이면 바로 폴더를 고르게 한다. */
export async function openFolderSettings({ pick = false } = {}) {
  await openSettings();
  $("settings-folders").scrollIntoView({ block: "start" });
  if (pick) await addFolder();
}

export async function refreshFolderStatus() {
  try {
    statuses = await api.folderStatus();
  } catch (err) {
    console.warn("[folders] 상태를 읽지 못했어요", err);
    statuses = [];
  }
  emit("folders");
}

/** 작업 탭 "녹음 더 넣기" 아래에 붙는 녹음 폴더 요약 */
export function folderSummary() {
  const box = el("div", "folder-summary");
  box.append(el("h3", "folder-summary-title", "녹음 폴더"));
  if (!statuses.length) {
    box.append(el("p", "jobs-hint", "폴더를 정하면 거기 생기는 녹음을 알아서 넣어요."));
  } else {
    const list = el("ul", "folder-summary-list");
    for (const f of statuses) {
      const row = el("li", "folder-summary-row");
      const name = el("span", "folder-summary-name", folderName(f.path));
      name.title = f.path;
      const note = el(
        "span",
        `folder-summary-note${f.exists ? "" : " missing"}`,
        f.exists ? `녹음 ${f.recordings}개` : "폴더를 찾을 수 없어요",
      );
      row.append(name, note);
      list.append(row);
    }
    box.append(list);
  }
  const go = el("button", "text-btn", statuses.length ? "녹음 폴더 바꾸기" : "녹음 폴더 정하기");
  go.type = "button";
  go.addEventListener("click", () => openFolderSettings({ pick: !statuses.length }));
  box.append(go);
  return box;
}

/** 고른 통화의 원본 파일이 사라졌으면 알린다. */
async function paintSourceMissing() {
  const note = $("source-missing");
  const rec = selected();
  if (!rec) {
    note.hidden = true;
    return;
  }
  const id = rec.id;
  const exists = await api.sourceExists(rec.source_path).catch(() => true);
  if (selected()?.id === id) note.hidden = exists;
}

export function initFolders() {
  onSettingsOpen((status) => {
    folders = (status.settings.watch_folders || []).map(String);
    paintList();
  });
  onSettingsSave(async (draft) => {
    draft.watch_folders = [...folders];
  });
  $("add-watch-folder").addEventListener("click", addFolder);

  api.listen(api.JOB_EVENTS.folderRecordingsAdded, async (event) => {
    const n = event.payload?.count || 0;
    await refreshRecordings();
    refreshFolderStatus();
    if (n) toast(`녹음 폴더에서 녹음 ${n}개를 새로 넣었어요. 차례대로 받아써 드릴게요.`);
  });
  api.listen(api.JOB_EVENTS.folderAddFailed, (event) => {
    const path = String(event.payload?.path || "");
    toast(`${folderName(path)} 파일을 넣지 못했어요. 녹음 파일이 맞는지 봐 주세요.`);
  });

  on("view", ({ name }) => {
    if (name === "jobs") refreshFolderStatus();
  });
  on("select", paintSourceMissing);
  refreshFolderStatus();
}
