// 찾아 바꾸기 창: 이 녹음 또는 모든 녹음. 미리보기로 바뀔 행 수·곳 수와 예시를 보고 나서 적용한다.
// 대소문자를 가린다(백엔드와 같다). 바꾼 행은 원문이 남아 행마다 되돌릴 수 있다.
import { $, el, toast } from "../dom.js";
import * as api from "../api.js";
import { state, recordingById } from "../state.js";
import { clock, displayName } from "../format.js";
import { reloadSegments, selected } from "./common.js";
import { openDictionary } from "./dictionary.js";

let previewed = null; // 미리 본 조건 { find, replace, scope }

function scopeId() {
  return $("rp-scope-all").checked ? null : state.selectedId;
}

function key() {
  return JSON.stringify([$("rp-find").value, $("rp-replace").value, scopeId()]);
}

function updateApply() {
  $("rp-apply").disabled = !previewed || previewed.key !== key() || previewed.segments === 0;
}

/** before 안의 find 를 <del>, after 안의 replace 를 <ins> 로 보여 준다. */
function diffLine(text, needle, tag) {
  const span = el("span", "rp-text");
  if (!needle) {
    span.textContent = text;
    return span;
  }
  let from = 0;
  let at;
  while ((at = text.indexOf(needle, from)) >= 0) {
    span.append(text.slice(from, at), el(tag, "", needle));
    from = at + needle.length;
  }
  span.append(text.slice(from));
  return span;
}

function where(sample) {
  const rec = recordingById(sample.recording_id);
  const name = rec ? displayName(rec) : `녹음 ${sample.recording_id}`;
  return sample.recording_id === state.selectedId ? clock(sample.start_ms) : `${name} · ${clock(sample.start_ms)}`;
}

async function preview() {
  const find = $("rp-find").value;
  const replace = $("rp-replace").value;
  if (!find) {
    $("rp-summary").textContent = "찾을 말을 먼저 적어 주세요.";
    return;
  }
  const k = key();
  try {
    const result = await api.previewReplace(find, replace, scopeId());
    if (k !== key()) return;
    previewed = { key: k, segments: result.segments };
    $("rp-summary").textContent = result.segments
      ? `문장 ${result.segments}개에서 ${result.occurrences}곳이 바뀌어요.` + (result.samples.length < result.segments ? ` 앞의 ${result.samples.length}개만 보여 드려요.` : "")
      : "바뀌는 곳이 없어요. 대소문자까지 같아야 찾아요.";
    $("rp-samples").replaceChildren(
      ...result.samples.map((s) => {
        const li = el("li");
        li.append(el("span", "rp-where mono", where(s)));
        const body = el("span", "rp-body");
        body.append(diffLine(s.before, find, "del"), diffLine(s.after, replace, "ins"));
        li.append(body);
        return li;
      }),
    );
  } catch (err) {
    previewed = null;
    $("rp-summary").textContent = `미리 보지 못했어요: ${err}`;
    $("rp-samples").replaceChildren();
  }
  updateApply();
}

async function apply() {
  if (!previewed || previewed.key !== key()) return;
  const all = scopeId() == null;
  try {
    const changed = await api.applyReplace($("rp-find").value, $("rp-replace").value, scopeId());
    $("listen-replace").close();
    await reloadSegments();
    toast(`${all ? "모든 녹음에서 " : ""}문장 ${changed}개를 바꿨어요. 문장마다 되돌릴 수 있어요`, 2600);
  } catch (err) {
    toast(`바꾸지 못했어요: ${err}`);
  }
}

export function openReplace(prefill = "") {
  const dialog = $("listen-replace");
  if (prefill) $("rp-find").value = prefill;
  const rec = selected();
  $("rp-scope-one").disabled = !rec;
  $("rp-scope-one-label").textContent = rec ? `이 녹음 (${displayName(rec)})` : "이 녹음";
  if (!rec) $("rp-scope-all").checked = true;
  else if (!$("rp-scope-all").checked) $("rp-scope-one").checked = true;
  previewed = null;
  $("rp-summary").textContent = "미리 보기를 누르면 바뀔 곳을 먼저 보여 드려요.";
  $("rp-samples").replaceChildren();
  updateApply();
  dialog.showModal();
  $("rp-find").focus();
  $("rp-find").select();
}

export function buildReplaceDialog() {
  const dialog = el("dialog", "listen-dialog");
  dialog.id = "listen-replace";
  dialog.setAttribute("aria-labelledby", "rp-title");
  dialog.innerHTML = `
    <h2 id="rp-title">찾아 바꾸기</h2>
    <p class="hint">바꾼 문장은 원문이 남아서 문장마다 되돌릴 수 있어요.</p>
    <div class="rp-fields">
      <label>찾을 말<input id="rp-find" autocomplete="off" spellcheck="false"></label>
      <label>바꿀 말<input id="rp-replace" autocomplete="off" spellcheck="false"></label>
    </div>
    <div class="rp-scope" role="radiogroup" aria-label="범위">
      <label class="check"><input type="radio" name="rp-scope" id="rp-scope-one" checked><span id="rp-scope-one-label">이 녹음</span></label>
      <label class="check"><input type="radio" name="rp-scope" id="rp-scope-all">모든 녹음</label>
      <button id="rp-preview" class="btn" type="button">미리 보기</button>
    </div>
    <p id="rp-summary" class="hint" aria-live="polite"></p>
    <ol id="rp-samples" class="rp-samples"></ol>
    <div class="actions">
      <button id="rp-dict" class="text-btn" type="button">단어 교체 사전 열기</button>
      <span class="spacer"></span>
      <button id="rp-cancel" class="btn" type="button">닫기</button>
      <button id="rp-apply" class="btn primary" type="button" disabled>바꾸기</button>
    </div>`;
  return dialog;
}

export function initReplace() {
  for (const id of ["rp-find", "rp-replace"]) {
    $(id).addEventListener("input", updateApply);
    $(id).addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        if (!$("rp-apply").disabled) apply();
        else preview();
      }
    });
  }
  for (const id of ["rp-scope-one", "rp-scope-all"]) $(id).addEventListener("change", updateApply);
  $("rp-preview").addEventListener("click", preview);
  $("rp-apply").addEventListener("click", apply);
  $("rp-cancel").addEventListener("click", () => $("listen-replace").close());
  $("rp-dict").addEventListener("click", () => openDictionary());
}
