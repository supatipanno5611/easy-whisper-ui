// 행 꾸미기와 행 고치기: 고친 행 표시·원문 보기·되돌리기, 더블클릭(또는 E)으로 고치기,
// 잘 안 들린 행에 점선 밑줄, 화자(나/상대) 이름 표시와 행별 지정, 녹음 전체 나/상대 바꾸기.
import { $, el, toast } from "../dom.js";
import { on } from "../bus.js";
import * as api from "../api.js";
import { state } from "../state.js";
import { refreshRow, rowElements } from "../transcript.js";
import { clock } from "../format.js";
import * as player from "../player.js";
import { bind } from "../shortcuts.js";
import { listenPrefs, reloadSegments, replaceSegment, selected } from "./common.js";

const LOW_CONF_TIP = "잘 안 들린 부분이에요. 두 번 눌러서 고칠 수 있어요";
const NEXT_SPEAKER = { null: "me", me: "other", other: null };

let editingIndex = -1;

// ---------- 행 꾸미기 ----------

export function decorateRow(li, segment, index) {
  const text = li.querySelector(".text");

  // 화자: 문장 위에 굵은 작은 글씨로 "나" 또는 상대 이름
  const spk = el("button", "spk");
  spk.type = "button";
  spk.dataset.speaker = segment.speaker || "none";
  const name = speakerName(segment.speaker);
  spk.textContent = name || "누가 말했나요?";
  spk.title = name ? `${name}의 말이에요. 누르면 화자를 바꿔요` : "누르면 나 또는 상대로 정해요";
  spk.setAttribute("aria-label", spk.title);
  spk.addEventListener("click", (event) => {
    event.stopPropagation();
    cycleSpeaker(index);
  });
  spk.addEventListener("dblclick", (event) => event.stopPropagation());
  li.querySelector("time").after(spk);
  if (segment.speaker) li.dataset.speaker = segment.speaker;

  // 확신도
  const conf = segment.confidence;
  if (conf != null && conf < listenPrefs().lowConfidence) {
    li.classList.add("low-conf");
    text.title = LOW_CONF_TIP;
  }

  // 고친 행
  if (segment.original_text != null) {
    li.classList.add("edited");
    const mark = el("button", "edit-mark", "고침");
    mark.type = "button";
    mark.title = "고친 문장이에요. 누르면 원문을 보여 드려요";
    mark.setAttribute("aria-expanded", "false");
    mark.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleOriginal(li, segment, index, mark);
    });
    mark.addEventListener("dblclick", (event) => event.stopPropagation());
    text.after(mark);
  }

  li.addEventListener("dblclick", (event) => {
    if (event.target.closest(".row-editor, .orig")) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    startEdit(index);
  });
}

/** "화자 1", 상대 이름(통화 녹음이면) 또는 "화자 2". 화자를 모르면 "". */
function speakerName(speaker) {
  if (speaker === "me") return "화자 1";
  if (speaker === "other") return selected()?.contact || "화자 2";
  return "";
}

function stopInside(node) {
  for (const type of ["click", "dblclick", "pointerdown", "mousedown"]) {
    node.addEventListener(type, (event) => event.stopPropagation());
  }
}

// ---------- 원문 보기와 되돌리기 ----------

function toggleOriginal(li, segment, index, mark) {
  const open = li.querySelector(".orig");
  if (open) {
    open.remove();
    mark.setAttribute("aria-expanded", "false");
    return;
  }
  const box = el("div", "orig");
  stopInside(box);
  const label = el("span", "orig-label", "받아쓴 원문");
  const body = el("p", "orig-text", segment.original_text);
  const actions = el("span", "orig-actions");
  const revert = el("button", "btn small", "원문으로 되돌리기");
  revert.type = "button";
  revert.addEventListener("click", () => revertRow(index));
  const close = el("button", "btn ghost small", "닫기");
  close.type = "button";
  close.addEventListener("click", () => {
    box.remove();
    mark.setAttribute("aria-expanded", "false");
  });
  actions.append(revert, close);
  box.append(label, body, actions);
  li.querySelector(".text").append(box);
  mark.setAttribute("aria-expanded", "true");
}

async function revertRow(index) {
  const seg = state.segments[index];
  if (!seg) return;
  try {
    const updated = await api.revertSegment(seg.id);
    replaceSegment(updated, refreshRow);
    toast("원문으로 되돌렸어요");
  } catch (err) {
    toast(`되돌리지 못했어요: ${err}`);
  }
}

// ---------- 행 고치기 ----------

export function startEdit(index) {
  const li = rowElements()[index];
  const seg = state.segments[index];
  if (!li || !seg) return;
  if (editingIndex >= 0 && editingIndex !== index) cancelEdit();
  if (li.querySelector(".row-editor")) return;
  if (player.isPlaying()) player.togglePlay(); // 고치는 동안은 멈춘다
  editingIndex = index;

  const text = li.querySelector(".text");
  text.hidden = true;
  li.classList.add("editing");
  const box = el("div", "row-editor");
  stopInside(box);
  const area = el("textarea");
  area.value = seg.text;
  area.rows = 1;
  area.setAttribute("aria-label", `${clock(seg.start_ms)} 행 고치기`);
  const help = el("span", "row-editor-help", "Enter 저장 · Shift+Enter 줄바꿈 · Esc 취소");
  box.append(area, help);
  text.after(box);

  const fit = () => {
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight + 2}px`;
  };
  let finished = false;
  area.addEventListener("input", fit);
  area.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      finished = true;
      saveEdit(index, area.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finished = true;
      cancelEdit();
    }
  });
  area.addEventListener("blur", () => {
    if (!finished && li.isConnected) {
      finished = true;
      saveEdit(index, area.value);
    }
  });
  fit();
  area.focus();
  area.setSelectionRange(area.value.length, area.value.length);
}

function cancelEdit() {
  const index = editingIndex;
  editingIndex = -1;
  if (index >= 0 && state.segments[index]) refreshRow(index);
}

async function saveEdit(index, value) {
  editingIndex = -1;
  const seg = state.segments[index];
  if (!seg) return;
  const text = value.replace(/\s+$/, "").replace(/^\s+/, "");
  if (!text) {
    toast("빈칸으로는 고칠 수 없어요");
    refreshRow(index);
    return;
  }
  if (text === seg.text) {
    refreshRow(index);
    return;
  }
  try {
    const updated = await api.editSegment(seg.id, text);
    replaceSegment(updated, refreshRow);
    toast(updated.original_text != null ? "고쳤어요. 원문은 그대로 남아 있어요" : "원문과 같아져서 고침 표시를 지웠어요");
  } catch (err) {
    toast(`고치지 못했어요: ${err}`);
    refreshRow(index);
  }
}

// ---------- 화자 ----------

async function cycleSpeaker(index) {
  const seg = state.segments[index];
  if (!seg) return;
  const next = NEXT_SPEAKER[seg.speaker ?? null];
  try {
    const updated = await api.setSegmentSpeaker(seg.id, next);
    replaceSegment(updated, refreshRow);
    updateSwapButton();
  } catch (err) {
    toast(`화자를 바꾸지 못했어요: ${err}`);
  }
}

async function swapAll() {
  const rec = selected();
  if (!rec) return;
  try {
    const changed = await api.swapSpeakers(rec.id);
    await reloadSegments();
    toast(`화자 1과 화자 2를 서로 바꿨어요. 문장 ${changed}개가 바뀌었어요`);
  } catch (err) {
    toast(`바꾸지 못했어요: ${err}`);
  }
}

function updateSwapButton() {
  const button = $("listen-swap");
  if (button) button.hidden = !state.segments.some((s) => s.speaker);
  $("view-detail").classList.toggle("has-speakers", state.segments.some((s) => s.speaker));
}

// ---------- 잘 안 들린 부분 밑줄 켜고 끄기 ----------

export function applyDimSetting() {
  $("view-detail").classList.toggle("dim-low", !!listenPrefs().dimLowConfidence);
}

// ---------- 시작 ----------

export function initRows() {
  $("listen-swap").addEventListener("click", swapAll);
  applyDimSetting();
  on("listen-prefs", applyDimSetting);
  on("segments", () => {
    editingIndex = -1;
    updateSwapButton();
  });
  on("segments-added", updateSwapButton);
  on("select", ({ changed }) => {
    if (changed) editingIndex = -1;
  });

  bind(
    "E",
    () => {
      if (state.activeIndex >= 0) startEdit(state.activeIndex);
      else toast("고칠 문장을 먼저 골라 주세요");
    },
    { description: "지금 문장 고치기" },
  );
}
