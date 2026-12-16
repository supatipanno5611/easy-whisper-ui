// 단어 교체 사전 창: 자주 틀리는 말(wrong)을 바른 말(right)로. 더하기·고치기·지우기,
// 새로 받아쓴 글에 자동 적용 켜고 끄기, 이미 받아쓴 글에 미리보기 후 적용(이 녹음 / 모든 녹음).
import { $, el, toast } from "../dom.js";
import * as api from "../api.js";
import { state } from "../state.js";
import { displayName } from "../format.js";
import { reloadSegments, selected } from "./common.js";

let entries = [];
let previewedKey = null;

function scopeId() {
  return $("dc-scope-all").checked ? null : state.selectedId;
}

function previewKey() {
  return JSON.stringify([scopeId(), entries.map((e) => [e.wrong, e.right])]);
}

function updateApply() {
  $("dc-apply").disabled = previewedKey !== previewKey();
}

// ---------- 목록 ----------

function entryRow(entry) {
  const li = el("li", "dc-entry");
  const wrong = el("input");
  wrong.value = entry.wrong;
  wrong.setAttribute("aria-label", "틀린 말");
  const arrow = el("span", "dc-arrow", "→");
  arrow.setAttribute("aria-hidden", "true");
  const right = el("input");
  right.value = entry.right;
  right.setAttribute("aria-label", "바른 말");
  const del = el("button", "btn ghost small danger", "지우기");
  del.type = "button";
  del.addEventListener("click", async () => {
    try {
      await api.deleteDictEntry(entry.id);
      entries = entries.filter((e) => e.id !== entry.id);
      render();
    } catch (err) {
      toast(`지우지 못했어요: ${err}`);
    }
  });
  const save = async () => {
    const w = wrong.value.trim();
    const r = right.value;
    if (w === entry.wrong && r === entry.right) return;
    if (!w) {
      wrong.value = entry.wrong;
      toast("틀린 말은 비워 둘 수 없어요");
      return;
    }
    try {
      const updated = await api.updateDictEntry(entry.id, w, r);
      Object.assign(entry, updated);
      updateApply();
    } catch (err) {
      toast(`고치지 못했어요: ${err}`);
      wrong.value = entry.wrong;
      right.value = entry.right;
    }
  };
  for (const input of [wrong, right]) {
    input.spellcheck = false;
    input.addEventListener("change", save);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        input.blur();
      }
    });
  }
  li.append(wrong, arrow, right, del);
  return li;
}

function render() {
  $("dc-list").replaceChildren(...entries.map(entryRow));
  $("dc-empty").hidden = entries.length > 0;
  updateApply();
}

async function add() {
  const wrong = $("dc-new-wrong").value.trim();
  const right = $("dc-new-right").value;
  if (!wrong) {
    $("dc-new-wrong").focus();
    return;
  }
  try {
    const entry = await api.addDictEntry(wrong, right);
    const i = entries.findIndex((e) => e.id === entry.id);
    if (i >= 0) entries[i] = entry;
    else entries.push(entry);
    $("dc-new-wrong").value = "";
    $("dc-new-right").value = "";
    $("dc-new-wrong").focus();
    render();
  } catch (err) {
    toast(`넣지 못했어요: ${err}`);
  }
}

// ---------- 미리보기와 적용 ----------

async function preview() {
  const k = previewKey();
  try {
    const result = await api.previewDictionary(scopeId());
    if (k !== previewKey()) return;
    previewedKey = result.segments ? k : null;
    $("dc-summary").textContent = result.segments
      ? `문장 ${result.segments}개가 바뀌어요.`
      : entries.length
        ? "바뀌는 곳이 없어요."
        : "사전이 아직 비어 있어요.";
    $("dc-preview-list").replaceChildren(
      ...result.items
        .filter((item) => item.occurrences > 0)
        .map((item) => {
          const li = el("li");
          li.append(el("span", "", `${item.wrong} → ${item.right || "(지워요)"}`), el("span", "mono muted", `문장 ${item.segments}개 · ${item.occurrences}곳`));
          return li;
        }),
    );
  } catch (err) {
    previewedKey = null;
    $("dc-summary").textContent = `미리 보지 못했어요: ${err}`;
  }
  updateApply();
}

async function apply() {
  if (previewedKey !== previewKey()) return;
  try {
    const changed = await api.applyDictionary(scopeId());
    previewedKey = null;
    $("dc-summary").textContent = `문장 ${changed}개를 바꿨어요. 문장마다 원문으로 되돌릴 수 있어요.`;
    $("dc-preview-list").replaceChildren();
    updateApply();
    await reloadSegments();
  } catch (err) {
    toast(`바꾸지 못했어요: ${err}`);
  }
}

// ---------- 창 ----------

export async function openDictionary() {
  const rec = selected();
  $("dc-scope-one").disabled = !rec;
  $("dc-scope-one-label").textContent = rec ? `이 녹음 (${displayName(rec)})` : "이 녹음";
  if (!rec) $("dc-scope-all").checked = true;
  previewedKey = null;
  $("dc-summary").textContent = "";
  $("dc-preview-list").replaceChildren();
  try {
    const [list, auto] = await Promise.all([api.listDictionary(), api.getDictAutoApply()]);
    entries = list;
    $("dc-auto").checked = !!auto;
  } catch (err) {
    entries = [];
    toast(`사전을 불러오지 못했어요: ${err}`);
  }
  render();
  $("listen-dictionary").showModal();
  $("dc-new-wrong").focus();
}

export function buildDictionaryDialog() {
  const dialog = el("dialog", "listen-dialog");
  dialog.id = "listen-dictionary";
  dialog.setAttribute("aria-labelledby", "dc-title");
  dialog.innerHTML = `
    <h2 id="dc-title">단어 교체 사전</h2>
    <p class="hint">자주 잘못 받아쓰는 말을 바른 말로 바꿔요. 긴 말부터 바꾸고, 대소문자까지 같아야 바꿔요.</p>
    <label class="dc-auto"><span>새로 받아쓴 글도 바로 바꾸기<small>받아쓴 원문은 그대로 남아요</small></span><input id="dc-auto" class="switch" type="checkbox"></label>
    <form id="dc-new" class="dc-entry dc-new">
      <input id="dc-new-wrong" placeholder="틀린 말 (예: 잔 금)" aria-label="새 틀린 말" spellcheck="false">
      <span class="dc-arrow" aria-hidden="true">→</span>
      <input id="dc-new-right" placeholder="바른 말 (예: 잔금)" aria-label="새 바른 말" spellcheck="false">
      <button class="btn" type="submit">넣기</button>
    </form>
    <ol id="dc-list" class="dc-list"></ol>
    <p id="dc-empty" class="hint">아직 넣은 말이 없어요.</p>
    <h3 class="dc-sub">이미 받아쓴 글도 바꾸기</h3>
    <div class="rp-scope" role="radiogroup" aria-label="범위">
      <label class="check"><input type="radio" name="dc-scope" id="dc-scope-one" checked><span id="dc-scope-one-label">이 녹음</span></label>
      <label class="check"><input type="radio" name="dc-scope" id="dc-scope-all">모든 녹음</label>
      <button id="dc-preview" class="btn" type="button">미리 보기</button>
      <button id="dc-apply" class="btn primary" type="button" disabled>바꾸기</button>
    </div>
    <p id="dc-summary" class="hint" aria-live="polite"></p>
    <ul id="dc-preview-list" class="dc-preview"></ul>
    <div class="actions"><button id="dc-close" class="btn" type="button">닫기</button></div>`;
  return dialog;
}

export function initDictionary() {
  $("dc-new").addEventListener("submit", (event) => {
    event.preventDefault();
    add();
  });
  $("dc-auto").addEventListener("change", async () => {
    try {
      await api.setDictAutoApply($("dc-auto").checked);
      toast($("dc-auto").checked ? "이제 새로 받아쓴 글도 바로 바꿔요" : "새로 받아쓴 글은 그대로 둬요");
    } catch (err) {
      toast(`설정을 바꾸지 못했어요: ${err}`);
      $("dc-auto").checked = !$("dc-auto").checked;
    }
  });
  for (const id of ["dc-scope-one", "dc-scope-all"]) $(id).addEventListener("change", updateApply);
  $("dc-preview").addEventListener("click", preview);
  $("dc-apply").addEventListener("click", apply);
  $("dc-close").addEventListener("click", () => $("listen-dictionary").close());
}
