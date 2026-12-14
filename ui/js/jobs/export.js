// 본문 머리(#detail-actions)의 내보내기 메뉴: TXT, SRT, 시각 포함 텍스트 → 저장 대화상자 → 파일.
import { $, el, toast } from "../dom.js";
import { on } from "../bus.js";
import * as api from "../api.js";
import { state } from "../state.js";

export const FORMATS = [
  { key: "txt", label: "텍스트 (TXT)", hint: "말한 것을 한 줄씩 적어요", ext: "txt", filter: "텍스트" },
  { key: "srt", label: "자막 (SRT)", hint: "영상 편집기나 플레이어에서 써요", ext: "srt", filter: "SubRip 자막" },
  { key: "timestamped", label: "시각을 붙인 텍스트", hint: "줄마다 [분:초]를 앞에 붙여요", ext: "txt", filter: "텍스트" },
];

let menu = null;
let toggle = null;

function closeMenu() {
  if (!menu || menu.hidden) return;
  menu.hidden = true;
  toggle.setAttribute("aria-expanded", "false");
}

function openMenu() {
  menu.hidden = false;
  toggle.setAttribute("aria-expanded", "true");
  menu.querySelector("button")?.focus();
}

/** 고른 통화를 format 으로 내보낸다. 취소하면 아무것도 하지 않는다. */
export async function exportSelected(format) {
  closeMenu();
  const id = state.selectedId;
  const f = FORMATS.find((x) => x.key === format);
  if (id == null || !f) return;
  try {
    const name = await api.exportFileName(id, format);
    const path = await api.saveDialog({
      title: `${f.label}로 내보내기`,
      defaultPath: name,
      filters: [{ name: f.filter, extensions: [f.ext] }],
    });
    if (!path) return;
    await api.exportRecordingToFile(id, format, path);
    toast(`저장했어요: ${path.split(/[\\/]/).pop()}`, 2400);
  } catch (err) {
    console.error("[export]", err);
    toast(`내보내지 못했어요: ${err}`, 3000);
  }
}

function update() {
  if (!toggle) return;
  toggle.disabled = state.selectedId == null || state.segments.length === 0;
  if (toggle.disabled) closeMenu();
}

export function initExport() {
  const wrap = el("div", "export-menu");
  toggle = el("button", "btn", "내보내기");
  toggle.type = "button";
  toggle.id = "export-toggle";
  toggle.setAttribute("aria-haspopup", "menu");
  toggle.setAttribute("aria-expanded", "false");
  toggle.append(svgCaret());
  menu = el("div", "export-list");
  menu.setAttribute("role", "menu");
  menu.hidden = true;
  for (const f of FORMATS) {
    const item = el("button", "export-item");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.append(el("span", "", f.label), el("small", "muted", f.hint));
    item.addEventListener("click", () => exportSelected(f.key));
    menu.append(item);
  }
  toggle.addEventListener("click", () => (menu.hidden ? openMenu() : closeMenu()));
  menu.addEventListener("keydown", (event) => {
    const items = [...menu.querySelectorAll("button")];
    const i = items.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.stopPropagation();
      closeMenu();
      toggle.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      items[(i + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    }
  });
  document.addEventListener("pointerdown", (event) => {
    if (!wrap.contains(event.target)) closeMenu();
  });
  wrap.append(toggle, menu);
  $("detail-actions").append(wrap);

  on("select", update);
  on("segments", update);
  on("segments-added", update);
  on("view", closeMenu);
  update();
}

function svgCaret() {
  const t = document.createElement("template");
  t.innerHTML = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  return t.content.firstChild;
}
