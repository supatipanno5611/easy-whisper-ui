// 북마크와 메모: 본문 오른쪽 패널. B 로 지금 위치에 북마크, 메모 고치기·지우기, 누르면 그 위치로.
import { $, el, toast } from "../dom.js";
import { on } from "../bus.js";
import * as api from "../api.js";
import { state, indexAt } from "../state.js";
import { rowElements } from "../transcript.js";
import { clock } from "../format.js";
import * as player from "../player.js";
import { bind, listBindings } from "../shortcuts.js";
import { goTo, hereMs, setMarkerSource, selected, listenPrefs, setListenPref } from "./common.js";

let bookmarks = []; // 고른 통화의 북마크, 시각 순
let loadedFor = null;
let editingId = null; // 메모를 고치는 중인 북마크

export function currentBookmarks() {
  return bookmarks;
}

// ---------- 불러오기 ----------

async function load(id) {
  loadedFor = id;
  bookmarks = [];
  render();
  if (id == null) return;
  try {
    const list = await api.listBookmarks(id);
    if (loadedFor !== id) return;
    bookmarks = list;
  } catch (err) {
    console.error("[listen] 북마크를 불러오지 못했습니다", err);
  }
  render();
}

function sortBookmarks() {
  bookmarks.sort((a, b) => a.at_ms - b.at_ms || a.id - b.id);
}

// ---------- 동작 ----------

export async function addHere() {
  const rec = selected();
  if (!rec) return;
  if (!player.hasAudio() && !state.segments.length) {
    toast("아직 들을 수 있는 부분이 없어요");
    return;
  }
  const at = hereMs();
  try {
    const bm = await api.addBookmark(rec.id, at, null);
    if (loadedFor !== rec.id) return;
    bookmarks.push(bm);
    sortBookmarks();
    setPanelOpen(true);
    editingId = bm.id;
    render();
    toast(`${clock(at)}에 북마크를 남겼어요`);
  } catch (err) {
    toast(`북마크를 남기지 못했어요: ${err}`);
  }
}

async function saveNote(bm, note) {
  editingId = null;
  const text = note.trim();
  if (text === (bm.note || "")) return render();
  try {
    const updated = await api.updateBookmark(bm.id, { note: text });
    const i = bookmarks.findIndex((b) => b.id === bm.id);
    if (i >= 0) bookmarks[i] = updated;
  } catch (err) {
    toast(`메모를 저장하지 못했어요: ${err}`);
  }
  render();
}

async function remove(bm) {
  try {
    await api.deleteBookmark(bm.id);
    bookmarks = bookmarks.filter((b) => b.id !== bm.id);
    if (editingId === bm.id) editingId = null;
    render();
    toast("북마크를 지웠어요");
  } catch (err) {
    toast(`북마크를 지우지 못했어요: ${err}`);
  }
}

// ---------- 그리기 ----------

function card(bm) {
  const item = el("li", "bm-card");
  item.dataset.id = bm.id;
  const head = el("div", "bm-head");
  const time = el("button", "bm-time mono", clock(bm.at_ms));
  time.type = "button";
  time.title = "누르면 이 위치로 가요";
  time.addEventListener("click", () => goTo(bm.at_ms));
  const tools = el("span", "bm-tools");
  const edit = el("button", "btn ghost small", "메모");
  edit.type = "button";
  edit.title = "메모를 고쳐요";
  edit.addEventListener("click", () => {
    editingId = bm.id;
    render();
  });
  const del = el("button", "btn ghost small danger", "지우기");
  del.type = "button";
  del.title = "북마크를 지워요";
  del.addEventListener("click", () => remove(bm));
  tools.append(edit, del);
  head.append(time, tools);
  item.append(head);

  if (editingId === bm.id) {
    const area = el("textarea", "bm-note-edit");
    area.value = bm.note || "";
    area.rows = 3;
    area.placeholder = "메모를 적어요 · Enter 저장 · Shift+Enter 줄바꿈 · Esc 취소";
    area.setAttribute("aria-label", `${clock(bm.at_ms)} 북마크 메모`);
    let done = false;
    area.addEventListener("keydown", (event) => {
      if (event.isComposing) return;
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        done = true;
        saveNote(bm, area.value);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        done = true;
        editingId = null;
        render();
      }
    });
    area.addEventListener("blur", () => {
      if (!done) saveNote(bm, area.value);
    });
    item.append(area);
    queueMicrotask(() => {
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    });
  } else {
    const note = el("button", "bm-note" + (bm.note ? "" : " empty"), bm.note || "메모가 없어요. 누르면 이 위치로 가요");
    note.type = "button";
    note.addEventListener("click", () => goTo(bm.at_ms));
    note.addEventListener("dblclick", () => {
      editingId = bm.id;
      render();
    });
    item.append(note);
  }
  return item;
}

function render() {
  const list = $("bm-list");
  if (!list) return;
  list.replaceChildren(...bookmarks.map(card));
  $("bm-empty").hidden = bookmarks.length > 0;
  $("listen-panel").classList.toggle("idle", !selected()); // 통화를 고르기 전에는 숨긴다
  $("bm-count").textContent = bookmarks.length ? String(bookmarks.length) : "";
  $("bm-add").disabled = !selected() || (!player.hasAudio() && !state.segments.length);
  setMarkerSource(
    "bookmarks",
    bookmarks.map((b) => ({ ms: b.at_ms, kind: "bookmark" })),
  );
  markRows();
}

/** 북마크가 있는 행에 표시. */
function markRows() {
  const marked = new Set(bookmarks.map((b) => indexAt(b.at_ms)).filter((i) => i >= 0));
  rowElements().forEach((li, i) => li.classList.toggle("has-bookmark", marked.has(i)));
}

/** 행 꾸미기: 새로 그린 행에도 북마크 표시. */
export function decorateBookmark(li, segment, index) {
  const has = bookmarks.some((b) => indexAt(b.at_ms) === index);
  li.classList.toggle("has-bookmark", has);
}

export function renderShortcuts() {
  const dl = $("listen-keys");
  if (!dl) return;
  const label = (combo) => combo.replace("ArrowLeft", "←").replace("ArrowRight", "→").replace("ArrowUp", "↑").replace("ArrowDown", "↓");
  dl.replaceChildren(
    ...listBindings()
      .filter((b) => b.description)
      .flatMap((b) => [el("dt", "mono", label(b.combo)), el("dd", "", b.description)]),
  );
}

// ---------- 패널 열고 닫기 ----------

export function setPanelOpen(open) {
  $("listen-panel").hidden = !open;
  $("listen-panel-toggle").setAttribute("aria-pressed", String(open));
  if (listenPrefs().panel !== open) setListenPref("panel", open);
  if (open) renderShortcuts();
}

export function buildPanel() {
  const aside = el("aside", "listen-panel");
  aside.id = "listen-panel";
  aside.setAttribute("aria-label", "북마크");
  aside.innerHTML = `
    <h3>북마크 <span id="bm-count" class="count mono"></span></h3>
    <ol id="bm-list" class="bm-list"></ol>
    <p id="bm-empty" class="hint bm-empty">북마크가 아직 없어요. B를 누르면 지금 위치를 남겨요.</p>
    <button id="bm-add" class="text-btn bm-add" type="button">지금 위치 북마크하기 (B)</button>
    <h3 class="keys-title">단축키</h3>
    <dl id="listen-keys" class="listen-keys"></dl>`;
  return aside;
}

export function initBookmarks() {
  $("bm-add").addEventListener("click", addHere);
  $("bm-add").addEventListener("mousedown", (event) => event.preventDefault());
  $("listen-panel-toggle").addEventListener("click", () => setPanelOpen($("listen-panel").hidden));
  setPanelOpen(listenPrefs().panel);
  render();

  bind("B", addHere, { description: "지금 위치 북마크하기" });

  on("select", ({ id, changed }) => {
    if (changed) load(id);
  });
  on("segments", () => render());
  on("segments-added", () => markRows());
  on("player-loaded", () => render());
  on("recordings", () => {
    if (selected() && $("bm-add")) $("bm-add").disabled = !player.hasAudio() && !state.segments.length;
  });
}
