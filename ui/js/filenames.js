// 파일 이름 규칙: 설정 탭의 규칙 목록(이름 바꾸기·지우기·되살리기), AI에게 물어볼 질문,
// AI 답으로 규칙 더하기, 미리보기, 이미 넣은 녹음에 다시 적용하기.
// 규칙을 고르고 읽는 일은 백엔드(crates/core/src/filename.rs)가 한다. 미리보기도 백엔드에 맡겨
// 화면에서 본 결과와 실제로 넣을 때의 결과가 같게 한다.
import { $, el, toast } from "./dom.js";
import * as api from "./api.js";
import { refreshRecordings } from "./state.js";
import { onSettingsOpen, onSettingsSave } from "./settings.js";
import { showNotice } from "./notice.js";

let rules = []; // 지금 규칙 [{ id, name, regex }] — id 가 있으면 기본 규칙
let builtins = []; // 앱에 든 기본 규칙 (되살리기용)
let touched = false; // 한 번도 안 고쳤으면 저장하지 않는다 (앱의 기본 규칙을 계속 따라가게)
let rows = []; // 마지막 미리보기
const open = new Set(); // 정규식을 펼쳐 둔 규칙 이름

const TRASH =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"></path><path d="M8 6V4h8v2"></path><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>';

// 설정 화면의 바뀜 이벤트로 바로 저장되게 한다 (settings.js 가 change 를 듣는다)
const saveNow = () => $("settings").dispatchEvent(new Event("change"));

function changed() {
  touched = true;
  saveNow();
  paintList();
  refreshPreview();
}

/** 이름이 겹치면 뒤에 (2), (3)… 을 붙인다. `self` 는 이름을 바꾸는 그 규칙. */
function uniqueName(name, self) {
  const base = name.trim() || "이름 없는 규칙";
  let n = base;
  for (let i = 2; rules.some((r) => r !== self && r.name === n); i++) n = `${base} (${i})`;
  return n;
}

// ---------- 규칙 목록 ----------

function ruleMeta(rule) {
  const won = rows.filter((r) => r.rule === rule.name);
  const lost = rows.filter((r) => r.others.includes(rule.name));
  if (won.length) return { text: `파일 ${won.length}개를 읽어요 · 예: ${won[0].file}`, none: false };
  if (lost.length) return { text: `맞는 파일 ${lost.length}개는 더 잘 맞는 규칙이 읽어요`, none: true };
  return { text: rows.length ? "지금 미리보기 파일 가운데 맞는 것이 없어요" : "미리 볼 파일이 아직 없어요", none: true };
}

function editName(rule, nameNode) {
  const input = el("input", "fn-name-input");
  input.value = rule.name;
  input.setAttribute("aria-label", "규칙 이름");
  let finished = false;
  const done = (save) => {
    if (finished) return;
    finished = true;
    const next = input.value.trim();
    if (save && next && next !== rule.name) {
      const wasOpen = open.delete(rule.name);
      rule.name = uniqueName(next, rule);
      if (wasOpen) open.add(rule.name);
      changed();
    } else {
      paintList();
    }
  };
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      done(true);
    }
    if (e.key === "Escape") done(false);
  });
  input.addEventListener("blur", () => done(true));
  nameNode.replaceWith(input);
  input.focus();
  input.select();
}

function paintList() {
  $("fn-list").replaceChildren(
    ...rules.map((rule) => {
      const li = el("li", "fn-rule");
      const head = el("div", "fn-head");
      const main = el("div", "fn-main");

      const title = el("div");
      const name = el("button", "fn-name", rule.name);
      name.type = "button";
      name.title = "눌러서 이름 바꾸기";
      name.addEventListener("click", () => editName(rule, name));
      title.append(name);
      if (rule.id) title.append(el("span", "fn-badge", "기본"));
      const meta = ruleMeta(rule);
      main.append(title, el("div", `fn-meta${meta.none ? " none" : ""}`, meta.text));

      const del = el("button", "btn ghost fn-trash");
      del.type = "button";
      del.innerHTML = TRASH;
      del.title = rule.id ? "이 규칙 지우기 (나중에 되살릴 수 있어요)" : "이 규칙 지우기";
      del.setAttribute("aria-label", `${rule.name} 규칙 지우기`);
      del.addEventListener("click", () => {
        rules = rules.filter((r) => r !== rule);
        open.delete(rule.name);
        changed();
      });
      head.append(main, del);

      // 정규식은 펼쳐야 보인다. 기본 규칙은 읽기만.
      const det = el("details", "fn-regex");
      det.append(el("summary", null, "정규식 보기"));
      const box = el("textarea");
      box.value = rule.regex;
      box.spellcheck = false;
      box.readOnly = !!rule.id;
      box.setAttribute("aria-label", `${rule.name} 정규식`);
      const err = el("p", "fn-err");
      box.addEventListener("change", async (event) => {
        event.stopPropagation(); // 맞는지 본 뒤에 저장한다
        const regex = box.value.trim();
        const problem = await api.checkFilenameRule(regex);
        err.textContent = problem || "";
        if (problem) return;
        rule.regex = regex;
        changed();
      });
      det.append(box, err);
      det.open = open.has(rule.name);
      det.addEventListener("toggle", () => (det.open ? open.add(rule.name) : open.delete(rule.name)));

      li.append(head, det);
      return li;
    }),
  );

  const gone = builtins.filter((b) => !rules.some((r) => r.id === b.id));
  const restore = $("fn-restore");
  restore.hidden = !gone.length;
  restore.textContent = `지운 기본 규칙 ${gone.length}개 되살리기`;
  restore.title = gone.map((b) => b.name).join(", ");
}

function restoreBuiltins() {
  for (const b of builtins) {
    if (rules.some((r) => r.id === b.id)) continue;
    const rule = { ...b };
    rules.push(rule);
    rule.name = uniqueName(b.name, rule);
  }
  changed();
}

// ---------- 미리보기 ----------

let previewSeq = 0;
async function refreshPreview() {
  const seq = ++previewSeq;
  let preview;
  try {
    preview = await api.previewFilenameRules(rules);
  } catch (err) {
    console.warn("[filenames] 미리보기를 만들지 못했어요", err);
    return;
  }
  if (seq !== previewSeq) return; // 그사이 규칙이 또 바뀌었다
  rows = preview.rows;
  paintPreview(preview.from);
  paintList();
  $("fn-prompt").textContent = prompt();
}

const SOURCE = {
  embedded: "파일에 적힌 녹음 시각",
  modified: "맞는 규칙이 없어 파일을 고친 시각을 썼어요",
  none: "시각을 알 수 없어요",
};

function paintPreview(from) {
  $("fn-preview-count").textContent = rows.length
    ? from === "folders" ? `녹음 폴더의 최근 파일 ${rows.length}개` : `넣어 둔 녹음 ${rows.length}개`
    : "";
  $("fn-preview-empty").hidden = rows.length > 0;
  $("fn-table").hidden = rows.length === 0;
  $("fn-preview").replaceChildren(
    ...rows.map((r) => {
      const tr = el("tr");
      tr.append(el("td", "name", r.file));
      const when = el("td", "when", r.when || "—");
      const cls = r.source === "rule" ? (r.builtin ? "" : " user") : r.source === "embedded" ? "" : " miss";
      when.append(el("span", `fn-src${cls}`, r.source === "rule" ? r.rule : SOURCE[r.source]));
      if (r.others.length) {
        const alt = el("span", "fn-alt", `다른 규칙 ${r.others.length}개도 맞아요`);
        alt.title = `${r.others.join(", ")}\n그 가운데 파일 이름을 가장 빠짐없이 설명하는 '${r.rule}' 규칙으로 읽었어요.`;
        when.append(alt);
      }
      tr.append(when, el("td", null, r.contact || "—"));
      return tr;
    }),
  );
}

// ---------- AI에게 묻기 ----------

/** 아직 규칙으로 못 읽는 파일 이름만 질문에 넣는다 (10개까지). */
function prompt() {
  const names = rows.filter((r) => !r.rule).slice(0, 10).map((r) => r.file);
  const example = builtins.find((b) => b.id === "call");
  return [
    "아래 녹음 파일 이름들에서 녹음 날짜·시각과 사람 이름을 뽑아낼 정규식을 만들어 줘.",
    '설명은 붙이지 말고, 한 줄에 "규칙 이름 = 정규식" 꼴로만 답해. 모양이 다른 이름이 섞여 있으면 여러 줄로 적어.',
    "",
    "조건",
    "- 규칙 이름은 그 파일을 만든 앱이나 쓰임새를 짐작해 한국어로 짧게 지어 (예: 삼성 음성 녹음, 회의 녹음).",
    "- 정규식은 확장자(.m4a 같은)를 뺀 이름 전체에 맞도록 ^로 시작하고 $로 끝내.",
    "- 늘 같은 글자는 .+ 로 흘려보내지 말고 그대로 적어.",
    "- 이름 붙은 그룹 (?<이름>...)을 써. 그룹 이름은 year(4자리나 2자리 연도), month, day, hour, minute, second, name(사람 이름이나 전화번호)만 써.",
    "- year, month, day는 꼭 넣고, 나머지는 파일 이름에 있을 때만 넣어.",
    "- 전방·후방 탐색((?=, (?<=)과 역참조(\\1)는 쓰지 마.",
    "- 날짜가 없는 이름은 규칙을 만들지 마.",
    "",
    ...(example ? ["예: 통화 녹음 홍길동_241213_153000.m4a", `통화 녹음 = ${example.regex}`, ""] : []),
    "파일 이름",
    ...(names.length ? names : ["(지금은 모든 파일을 규칙으로 읽고 있어요)"]).map((n) => `- ${n}`),
  ].join("\n");
}

async function copyPrompt() {
  try {
    await navigator.clipboard.writeText(prompt());
    toast("질문을 복사했어요. AI에 붙여 넣어 주세요.");
  } catch (err) {
    showNotice(`복사하지 못했어요. ${err?.message || err}`);
  }
  // 답을 붙여 넣을 칸은 이 단추를 누른 뒤에 보인다 (복사가 막혀도 '복사될 질문 보기'에서 옮길 수 있게)
  $("fn-paste-area").hidden = false;
  $("fn-paste").focus();
}

/** AI 답을 줄마다 "이름 = 정규식"으로 읽어 목록 맨 위에 넣는다. */
async function addFromPaste() {
  const box = $("fn-paste");
  const lines = box.value.split("\n").map((s) => s.trim()).filter(Boolean);
  if (!lines.length) return;
  const added = [];
  const bad = [];
  const left = []; // 넣지 못한 줄은 칸에 남겨 고쳐 볼 수 있게
  for (const [i, raw] of lines.entries()) {
    const line = raw.replace(/^[-*•]\s*/, "").replace(/^`+|`+$/g, "");
    const at = line.indexOf(" = ");
    const name = at > 0 ? line.slice(0, at).trim() : `새 규칙 ${i + 1}`;
    const regex = (at > 0 ? line.slice(at + 3) : line).trim().replace(/^`+|`+$/g, "");
    const problem = await api.checkFilenameRule(regex);
    if (problem) {
      bad.push(`${i + 1}번째 줄: ${problem}`);
      left.push(raw);
      continue;
    }
    const rule = { id: null, name: "", regex };
    rules.splice(added.length, 0, rule); // AI 답의 순서를 지킨 채 맨 위에
    rule.name = uniqueName(name, rule);
    added.push(rule);
  }
  const note = $("fn-add-note");
  note.className = `fn-note${bad.length ? " bad" : ""}`;
  note.textContent = [added.length ? `규칙 ${added.length}개를 추가했어요.` : "", ...bad].filter(Boolean).join(" ");
  if (added.length) box.value = left.join("\n");
  if (added.length) changed();
}

// ---------- 다시 적용 ----------

async function reapply() {
  const button = $("fn-apply");
  button.disabled = true;
  try {
    const n = await api.reapplyFilenameRules();
    await refreshRecordings();
    $("fn-apply-note").textContent = n ? `녹음 ${n}개의 시각과 이름을 지금 규칙으로 고쳤어요.` : "고칠 녹음이 없었어요.";
  } catch (err) {
    showNotice(`다시 적용하지 못했어요. ${err?.message || err}`);
  } finally {
    button.disabled = false;
  }
}

export function initFilenames() {
  onSettingsOpen(async () => {
    if (!$("fn-paste").value.trim()) $("fn-paste-area").hidden = true;
    try {
      const info = await api.filenameRules();
      rules = info.rules.map((r) => ({ ...r }));
      builtins = info.builtins;
      touched = false;
      $("fn-apply-note").textContent = "";
      paintList();
      refreshPreview();
    } catch (err) {
      console.error("[filenames] 규칙을 불러오지 못했어요", err);
    }
  });
  onSettingsSave(async (draft) => {
    if (touched) draft.filename_rules = rules.map(({ id, name, regex }) => ({ id: id || null, name, regex }));
  });
  $("fn-restore").addEventListener("click", restoreBuiltins);
  $("fn-copy").addEventListener("click", copyPrompt);
  $("fn-add").addEventListener("click", addFromPaste);
  $("fn-apply").addEventListener("click", reapply);
  // 붙여 넣는 칸은 저장할 값이 아니다
  $("fn-paste").addEventListener("change", (event) => event.stopPropagation());
}
