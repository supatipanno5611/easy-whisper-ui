// Ctrl+K 커맨드 팔레트: 통화 이동(이름·날짜), 상대방, 본문 검색으로 넘기기, 명령(단축키 표시)을 한곳에.
// 다른 모듈은 registerCommand({ id, label, run, shortcut?, when?, keywords?, group? }) 로 명령을 더한다.
import { $, el } from "../dom.js";
import * as api from "../api.js";
import { state } from "../state.js";
import { dayLabel, displayName, parseLocal, timeOfDay, clock, initial, tint } from "../format.js";
import { bind, listBindings } from "../shortcuts.js";
import * as search from "../search.js";
import { openCall } from "./results.js";

// ---------- 명령 등록부 ----------

const commands = new Map(); // id → command

/**
 * 팔레트에 명령을 더한다(같은 id 면 바꾼다).
 *   id        고유 이름 ("jobs.open")
 *   label     보이는 이름 ("작업 현황 열기")
 *   run       누르면 부를 함수 (팔레트를 닫은 뒤 불린다, async 가능)
 *   shortcut  단축키 표시 ("Ctrl+J"). 아직 아무 키에도 묶이지 않았으면 run 을 그 키에 함께 묶는다
 *   when      () => boolean. false 면 목록에서 뺀다 (예: 통화를 골랐을 때만)
 *   keywords  찾기용 낱말 ("대기열 queue")
 *   group     묶음 이름 (기본 "명령")
 * 돌려주는 함수를 부르면 명령을 뺀다.
 */
export function registerCommand(command) {
  if (!command || !command.id || !command.label || typeof command.run !== "function") {
    throw new Error("registerCommand: id, label, run 이 필요합니다");
  }
  commands.set(command.id, command);
  if (command.shortcut && !isBound(command.shortcut)) {
    bind(command.shortcut, () => command.run(), { description: command.label });
  }
  return () => commands.delete(command.id);
}

export function unregisterCommand(id) {
  commands.delete(id);
}

function normCombo(combo) {
  return combo.split("+").map((p) => p.trim().toLowerCase()).join("+");
}

function isBound(combo) {
  return listBindings().some((b) => normCombo(b.combo) === normCombo(combo));
}

// ---------- 단축키 표시 ----------

const KEY_LABEL = { ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Space: "Space", Escape: "Esc" };

function kbdFor(combo) {
  const wrap = el("span", "pal-keys");
  for (const part of combo.split("+")) wrap.append(el("kbd", "", KEY_LABEL[part] || part));
  return wrap;
}

/** 묶인 단축키를 그대로 실행: 같은 키를 누른 것처럼 keydown 을 보낸다. */
function pressCombo(combo) {
  const parts = combo.split("+");
  const key = parts.pop();
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  let code = key;
  let keyValue = key;
  if (/^[A-Z]$/.test(key)) code = `Key${key}`;
  else if (/^[0-9]$/.test(key)) code = `Digit${key}`;
  else if (key === "[") code = "BracketLeft";
  else if (key === "]") code = "BracketRight";
  else if (key === "Space") (code = "Space"), (keyValue = " ");
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: /^[A-Z]$/.test(key) ? key.toLowerCase() : keyValue,
      code,
      ctrlKey: mods.has("ctrl"),
      altKey: mods.has("alt"),
      shiftKey: mods.has("shift"),
      bubbles: true,
      cancelable: true,
    }),
  );
}

// ---------- 항목 모으기 ----------

let contacts = [];

function words(query) {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function matchesAll(haystack, ws) {
  const h = haystack.toLowerCase();
  return ws.every((w) => h.includes(w));
}

function recordingHaystack(rec) {
  const date = parseLocal(rec.recorded_at);
  const parts = [displayName(rec), rec.file_name, rec.contact || ""];
  if (date) {
    const m = date.getMonth() + 1;
    const d = date.getDate();
    parts.push(dayLabel(date), `${m}월 ${d}일`, `${m}월${d}일`, `${m}/${d}`, rec.recorded_at.slice(0, 10), `${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`, timeOfDay(date));
  } else {
    parts.push("날짜 없음");
  }
  return parts.join(" ");
}

function commandItems(ws) {
  const out = [];
  const covered = new Set();
  for (const c of commands.values()) {
    let ok = true;
    try {
      ok = !c.when || c.when();
    } catch {
      ok = false;
    }
    if (!ok) continue;
    if (c.shortcut) covered.add(normCombo(c.shortcut));
    if (ws.length && !matchesAll(`${c.label} ${c.keywords || ""} ${c.shortcut || ""}`, ws)) continue;
    out.push({ group: c.group || "명령", label: c.label, kbd: c.shortcut || null, run: c.run, icon: "cmd" });
  }
  // 묶인 단축키 가운데 명령으로 등록되지 않은 것 (재생·속도 등)
  for (const b of listBindings()) {
    if (!b.description || covered.has(normCombo(b.combo)) || normCombo(b.combo) === "ctrl+k") continue;
    if (ws.length && !matchesAll(`${b.description} ${b.combo}`, ws)) continue;
    out.push({ group: "단축키", label: b.description, kbd: b.combo, run: () => pressCombo(b.combo), icon: "key" });
  }
  return out;
}

function collect(query) {
  const ws = words(query);
  const items = [];
  if (query.trim()) {
    items.push({
      group: "본문 검색",
      label: `모든 통화 본문에서 "${query.trim()}" 찾기`,
      kbd: null,
      icon: "search",
      run: () => {
        const input = search.searchInput();
        input.value = query.trim();
        input.focus();
        input.dispatchEvent(new Event("input", { bubbles: true }));
      },
    });
  }

  const recs = ws.length ? state.recordings.filter((r) => matchesAll(recordingHaystack(r), ws)) : state.recordings.slice(0, 5);
  for (const rec of recs.slice(0, 8)) {
    const date = parseLocal(rec.recorded_at);
    items.push({
      group: ws.length ? "통화" : "최근 통화",
      label: displayName(rec),
      sub: `${date ? `${dayLabel(date)} ${timeOfDay(date)}` : "날짜 없음"} · ${clock(rec.duration_ms)}`,
      avatar: displayName(rec),
      run: () => openCall(rec.id, null),
    });
  }

  if (ws.length) {
    for (const c of contacts.filter((c) => matchesAll(c.name, ws)).slice(0, 4)) {
      items.push({
        group: "상대방",
        label: c.name,
        sub: `통화 ${c.recordings}건 · 보관함 열기`,
        avatar: c.name,
        run: () => commands.get("contacts.open")?.run(c.name),
      });
    }
  }
  items.push(...commandItems(ws));
  return items;
}

// ---------- 그리기 ----------

let dialog = null;
let input = null;
let listNode = null;
let items = [];
let active = 0;

function iconFor(item) {
  if (item.avatar) {
    const a = el("span", "avatar pal-avatar", initial(item.avatar));
    a.dataset.tint = tint(item.avatar);
    return a;
  }
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon pal-icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute(
    "d",
    item.icon === "search" ? "M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-3.5-3.5" : item.icon === "key" ? "M3 7h18v10H3zM7 11h.01M11 11h.01M15 11h.01M8 14h8" : "M5 12h14M13 6l6 6-6 6",
  );
  svg.append(path);
  return svg;
}

function draw() {
  items = collect(input.value);
  active = Math.min(active, Math.max(0, items.length - 1));
  const nodes = [];
  let group = null;
  items.forEach((item, i) => {
    if (item.group !== group) {
      group = item.group;
      nodes.push(el("li", "pal-group", group));
    }
    const li = el("li", "pal-item");
    li.id = `pal-item-${i}`;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", String(i === active));
    const text = el("span", "pal-text");
    text.append(el("span", "pal-label", item.label));
    if (item.sub) text.append(el("span", "pal-sub", item.sub));
    li.append(iconFor(item), text);
    if (item.kbd) li.append(kbdFor(item.kbd));
    li.addEventListener("mousemove", () => setActive(i, false));
    li.addEventListener("click", () => runItem(i));
    nodes.push(li);
  });
  if (!items.length) nodes.push(el("li", "pal-empty", "맞는 항목이 없습니다."));
  listNode.replaceChildren(...nodes);
  input.setAttribute("aria-activedescendant", items.length ? `pal-item-${active}` : "");
}

function setActive(i, scroll = true) {
  if (!items.length) return;
  active = (i + items.length) % items.length;
  for (const li of listNode.querySelectorAll(".pal-item")) li.setAttribute("aria-selected", String(li.id === `pal-item-${active}`));
  input.setAttribute("aria-activedescendant", `pal-item-${active}`);
  if (scroll) $(`pal-item-${active}`)?.scrollIntoView({ block: "nearest" });
}

async function runItem(i) {
  const item = items[i];
  if (!item) return;
  closePalette();
  try {
    await item.run();
  } catch (err) {
    console.error("[palette]", item.label, err);
  }
}

function build() {
  dialog = el("dialog", "palette");
  dialog.id = "palette";
  dialog.setAttribute("aria-label", "커맨드 팔레트");
  const box = el("div", "pal-box");
  const field = el("label", "pal-field");
  input = el("input");
  input.type = "text";
  input.placeholder = "통화·상대방·명령 찾기, 또는 본문에서 찾을 말";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-controls", "pal-list");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-label", "커맨드 팔레트");
  input.autocomplete = "off";
  input.spellcheck = false;
  field.append(input, el("kbd", "", "Esc"));
  listNode = el("ul", "pal-list");
  listNode.id = "pal-list";
  listNode.setAttribute("role", "listbox");
  const foot = el("div", "pal-foot");
  foot.append(kbdFor("ArrowUp"), kbdFor("ArrowDown"), " 옮기기  ", el("kbd", "", "Enter"), " 실행  ", el("kbd", "", "Esc"), " 닫기");
  box.append(field, listNode, foot);
  dialog.append(box);
  document.body.append(dialog);

  input.addEventListener("input", () => {
    active = 0;
    draw();
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActive(active + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      runItem(active);
    } else if ((event.ctrlKey || event.metaKey) && event.code === "KeyK") {
      event.preventDefault();
      closePalette();
    }
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closePalette(); // 바깥(배경) 누름
  });
}

export function openPalette(text = "") {
  if (!dialog) build();
  if (dialog.open) return;
  input.value = text;
  active = 0;
  draw();
  dialog.showModal();
  input.focus();
  api
    .contactStats()
    .then((list) => {
      contacts = list;
      if (dialog.open && input.value.trim()) draw();
    })
    .catch((err) => console.warn("[palette] contact_stats:", err));
}

export function closePalette() {
  if (dialog?.open) dialog.close();
}

export function togglePalette() {
  if (dialog?.open) closePalette();
  else openPalette();
}

export function initPalette() {
  bind("Ctrl+K", togglePalette, { inInputs: true, description: "커맨드 팔레트" });
  bind("/", () => search.focusSearch(), { description: "검색창으로" });
}
