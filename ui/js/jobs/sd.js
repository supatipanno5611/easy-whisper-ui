// SD 카드 가져오기: 감지된 새 녹음 목록 → 고르기 → 가져오기 진행 → (고르면) SD 에서 지우기.
import { el, toast } from "../dom.js";
import { emit } from "../bus.js";
import * as api from "../api.js";
import { refreshRecordings } from "../state.js";
import { showNotice, onNoticeRender } from "../notice.js";
import { bytes } from "./fmt.js";

/** bus "jobs-sd" 로 바뀜을 알린다. */
export const sdState = { drives: [], files: [], scanning: false, importing: false };

const changed = () => emit("jobs-sd");

export async function rescanSd() {
  if (sdState.importing) return;
  sdState.scanning = true;
  changed();
  try {
    sdState.drives = await api.listRemovableDrives();
    sdState.files = sdState.drives.length ? await api.scanSd() : [];
  } catch (err) {
    console.warn("[jobs] SD 살펴보기 실패", err);
    sdState.files = [];
  } finally {
    sdState.scanning = false;
    changed();
    if (dialog?.open && phase === "pick") renderPick();
  }
}

// ---------- 창 ----------

let dialog = null;
let phase = "pick"; // pick | importing | result
let chosen = new Set();
let results = [];
let progress = { done: 0, total: 0, path: null };

function ensureDialog() {
  if (dialog) return dialog;
  dialog = el("dialog", "sd-dialog");
  dialog.id = "sd-import";
  dialog.setAttribute("aria-labelledby", "sd-title");
  dialog.addEventListener("cancel", (event) => {
    if (sdState.importing) event.preventDefault(); // 가져오는 중에는 닫지 않는다
  });
  document.body.append(dialog);
  return dialog;
}

const when = (ms) => {
  if (ms == null) return "";
  const d = new Date(ms);
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function header(text, sub) {
  const h = el("h2", "", text);
  h.id = "sd-title";
  const nodes = [h];
  if (sub) nodes.push(el("p", "hint", sub));
  return nodes;
}

function button(text, cls, fn) {
  const b = el("button", cls ? `btn ${cls}` : "btn", text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}

function renderPick() {
  const files = sdState.files;
  const driveText = sdState.drives.map((d) => (d.label ? `${d.label} (${d.path})` : d.path)).join(", ");
  const nodes = header(
    "SD 카드에서 가져오기",
    sdState.scanning
      ? "SD 카드를 살펴보고 있어요…"
      : !sdState.drives.length
        ? "꽂힌 SD 카드가 없어요. 카드를 꽂으면 알아서 찾아요."
        : files.length
          ? `${driveText}에서 새 녹음을 ${files.length}개 찾았어요. 가져올 것을 골라 주세요.`
          : `${driveText}에는 새 녹음이 없어요.`,
  );

  const list = el("ul", "sd-list");
  if (files.length) {
    const allRow = el("li", "sd-all");
    const all = el("input");
    all.type = "checkbox";
    all.checked = chosen.size === files.length;
    all.indeterminate = chosen.size > 0 && chosen.size < files.length;
    all.addEventListener("change", () => {
      chosen = all.checked ? new Set(files.map((f) => f.path)) : new Set();
      renderPick();
    });
    const label = el("label", "sd-file");
    const text = el("span", "sd-file-body");
    text.append(el("span", "sd-name", "모두 고르기"), el("span", "muted", `${files.length}개 가운데 ${chosen.size}개를 골랐어요`));
    label.append(all, text);
    allRow.append(label);
    list.append(allRow);
  }
  for (const file of files) {
    const li = el("li");
    li.classList.toggle("on", chosen.has(file.path));
    const label = el("label", "sd-file");
    const box = el("input");
    box.type = "checkbox";
    box.checked = chosen.has(file.path);
    box.addEventListener("change", () => {
      if (box.checked) chosen.add(file.path);
      else chosen.delete(file.path);
      renderPick();
    });
    const body = el("span", "sd-file-body");
    body.append(el("span", "sd-name", file.name), el("span", "mono muted", `${when(file.modified_ms)} · ${bytes(file.size)}`));
    label.append(box, body);
    li.append(label);
    list.append(li);
  }

  const actions = el("div", "actions");
  actions.append(
    button("다시 찾기", "", () => rescanSd()),
    el("span", "spacer"),
    button("닫기", "", () => dialog.close()),
  );
  const go = button(chosen.size ? `${chosen.size}개 가져오기` : "가져오기", "primary", startImport);
  go.disabled = chosen.size === 0;
  actions.append(go);
  dialog.replaceChildren(...nodes, list, actions);
}

function renderProgress() {
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const bar = el("div", "bar big");
  const fill = el("span");
  fill.style.width = `${pct}%`;
  bar.append(fill);
  const now = progress.path ? progress.path.split(/[\\/]/).pop() : "";
  dialog.replaceChildren(
    ...header("가져오고 있어요", "복사한 뒤 내용이 같은지 확인하고, 받아쓸 차례에 넣어요."),
    el("div", "sd-progress-text mono", `${progress.total}개 가운데 ${progress.done}개를 가져왔어요`),
    bar,
    el("p", "hint small sd-now", now),
  );
}

function renderResult() {
  const added = results.filter((r) => r.status === "added");
  const dup = results.filter((r) => r.status === "duplicate");
  const failed = results.filter((r) => r.status === "failed");
  const parts = [`${added.length}개를 가져왔어요.`];
  if (dup.length) parts.push(`${dup.length}개는 이미 있어서 건너뛰었어요.`);
  if (failed.length) parts.push(`${failed.length}개는 가져오지 못했어요.`);
  const nodes = header(added.length || !failed.length ? "다 가져왔어요" : "가져오지 못했어요", parts.join(" "));
  if (failed.length) {
    const ul = el("ul", "sd-failed");
    for (const r of failed) ul.append(el("li", "error-text", `${r.path.split(/[\\/]/).pop()}: ${r.error || "알 수 없는 문제가 생겼어요"}`));
    nodes.push(ul);
  }

  const removable = results.filter((r) => r.status !== "failed").map((r) => r.path);
  const actions = el("div", "actions");
  if (removable.length) {
    const del = button(`SD 카드에서 ${removable.length}개 지우기…`, "", () => confirmDelete(removable));
    del.title = "PC에 똑같이 남아 있는 파일만 지워요";
    actions.append(del);
  }
  actions.append(el("span", "spacer"), button("닫기", "primary", () => dialog.close()));
  dialog.replaceChildren(...nodes, actions);
}

function confirmDelete(paths) {
  const box = el("div", "sd-confirm");
  box.setAttribute("role", "alertdialog");
  box.append(
    el("p", "sd-confirm-title", `SD 카드에서 녹음 ${paths.length}개를 지울까요? 지우면 되돌릴 수 없어요.`),
    el("p", "hint small", "PC에 똑같이 남아 있는 파일만 지우고, 나머지는 그대로 둬요."),
  );
  const row = el("div", "actions");
  row.append(
    el("span", "spacer"),
    button("그만두기", "", renderResult),
    button(`${paths.length}개 지우기`, "danger", async () => {
      try {
        const out = await api.deleteSdFiles(paths);
        const n = out.filter((r) => r.deleted).length;
        toast(n === paths.length ? `SD 카드에서 ${n}개를 지웠어요` : `${n}개를 지우고 ${paths.length - n}개는 그대로 뒀어요`);
        dialog.close();
        rescanSd();
      } catch (err) {
        toast(`지우지 못했어요: ${err}`);
      }
    }),
  );
  box.append(row);
  dialog.querySelector(".actions")?.replaceWith(box);
}

async function startImport() {
  const paths = [...chosen];
  if (!paths.length) return;
  phase = "importing";
  sdState.importing = true;
  progress = { done: 0, total: paths.length, path: null };
  renderProgress();
  try {
    results = await api.importSdFiles(paths);
  } catch (err) {
    results = paths.map((path) => ({ path, status: "failed", recording_id: null, error: String(err) }));
  } finally {
    sdState.importing = false;
  }
  phase = "result";
  chosen = new Set();
  renderResult();
  await refreshRecordings();
  rescanSd();
}

export async function openSdImport() {
  ensureDialog();
  if (sdState.importing) {
    renderProgress();
  } else {
    phase = "pick";
    chosen = new Set(sdState.files.map((f) => f.path));
    renderPick();
    rescanSd().then(() => {
      if (phase === "pick") {
        chosen = new Set(sdState.files.map((f) => f.path));
        renderPick();
      }
    });
  }
  if (!dialog.open) dialog.showModal();
}

export function initSd() {
  api.listen(api.JOB_EVENTS.sdImportProgress, (event) => {
    progress = event.payload;
    if (dialog?.open && phase === "importing") renderProgress();
  });
  api.listen(api.JOB_EVENTS.removableDrives, () => rescanSd());
  api.listen(api.JOB_EVENTS.sdNewRecordings, (event) => {
    const { drive, files } = event.payload;
    sdState.files = files;
    if (!sdState.drives.some((d) => d.path === drive.path)) sdState.drives.push(drive);
    changed();
    if (dialog?.open) return;
    showNotice(`SD 카드(${drive.label || drive.path})에 새 녹음이 ${files.length}개 있어요.`);
    sdNoticeButton();
  });
  // 상태가 바뀌어 알림 줄을 다시 그려도 "가져오기" 단추를 남긴다
  onNoticeRender((node) => {
    if (node.textContent.includes("SD 카드(")) sdNoticeButton();
  });
  rescanSd();
}

/** 알림 줄에 "가져오기" 단추를 붙인다. */
function sdNoticeButton() {
  const node = document.getElementById("notice");
  if (!node || node.querySelector(".sd-open")) return;
  node.append(" ", button("가져오기", "small sd-open", () => openSdImport()));
}
