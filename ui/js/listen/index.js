// 듣기 모드(시안 B) 시작점. main.js 가 initListen() 한 번 부른다.
//
// 본문(#view-detail)을 이렇게 바꾼다(공용 HTML 은 그대로 두고 JS 로 끼운다):
//   #detail-head
//   #find-bar               이 통화에서 찾기 (find.js)
//   .listen-body            [ #rows-scroll | #listen-panel 북마크와 메모 (bookmarks.js) ]
// 머리 단추: 찾기 · 읽기 화면 · 나↔상대 바꾸기 · 북마크 패널
// 행 꾸미기: 화자·확신도·고친 행·더블클릭 고치기 (rows.js), 북마크 표시, 찾은 글 강조
// 창: 찾아 바꾸기 (replace.js), 단어 교체 사전 (dictionary.js)
import { $, el } from "../dom.js";
import { on } from "../bus.js";
import { registerRowDecorator } from "../transcript.js";
import { bind } from "../shortcuts.js";
import { onSettingsOpen, onSettingsSave } from "../settings.js";
import { listenPrefs, setListenPref, pushMarkers, selected } from "./common.js";
import { buildPanel, initBookmarks, decorateBookmark, renderShortcuts } from "./bookmarks.js";
import { decorateRow, initRows } from "./rows.js";
import { buildFindBar, initFind, decorateFind, setReplaceOpener } from "./find.js";
import { buildReplaceDialog, initReplace, openReplace } from "./replace.js";
import { buildDictionaryDialog, initDictionary, openDictionary } from "./dictionary.js";

function button(id, text, title) {
  const b = el("button", "btn", text);
  b.id = id;
  b.type = "button";
  if (title) b.title = title;
  return b;
}

function buildLayout() {
  const view = $("view-detail");
  view.classList.add("listen");

  // 찾기 줄: 머리 바로 아래
  $("detail-head").after(buildFindBar());

  // 본문 + 오른쪽 패널
  const body = el("div", "listen-body");
  const scroll = $("rows-scroll");
  scroll.before(body);
  body.append(scroll, buildPanel());

  // 머리 단추: 기존 단추 앞에
  const actions = $("detail-actions");
  const find = button("listen-find-open", "이 통화에서 찾기", "이 통화에서 찾기 (Ctrl+F)");
  const reading = button("listen-reading", "읽기 화면", "큰 글씨로 읽기 (R)");
  reading.setAttribute("aria-pressed", "false");
  const swap = button("listen-swap", "나↔상대 바꾸기", "이 통화의 나와 상대방을 맞바꿉니다");
  swap.hidden = true;
  const panel = button("listen-panel-toggle", "북마크", "북마크와 메모 패널 보이기/숨기기");
  panel.setAttribute("aria-pressed", "true");
  actions.prepend(find, reading, swap, panel);

  document.body.append(buildReplaceDialog(), buildDictionaryDialog());
}

// ---------- 읽기 화면 ----------

function setReading(on) {
  $("view-detail").classList.toggle("reading", on);
  $("listen-reading").setAttribute("aria-pressed", String(on));
  $("listen-reading").textContent = on ? "보통 화면" : "읽기 화면";
  if (listenPrefs().reading !== on) setListenPref("reading", on);
  // 글 크기가 바뀌면 현재 행이 밀리므로 다시 가운데로
  requestAnimationFrame(() => $("rows").querySelector(":scope > li.current")?.scrollIntoView({ block: "center" }));
}

// ---------- 설정 창 ----------

function bindSettings() {
  onSettingsOpen(() => {
    $("pref-low-conf").checked = !!listenPrefs().dimLowConfidence;
  });
  onSettingsSave(async () => {
    setListenPref("dimLowConfidence", $("pref-low-conf").checked);
  });
  $("open-dictionary").addEventListener("click", () => openDictionary());
}

export function initListen() {
  buildLayout();
  initBookmarks();
  initRows();
  initFind();
  initReplace();
  initDictionary();
  bindSettings();
  setReplaceOpener(openReplace);

  registerRowDecorator(decorateRow);
  registerRowDecorator(decorateBookmark);
  registerRowDecorator(decorateFind);

  $("listen-reading").addEventListener("click", () => setReading(!$("view-detail").classList.contains("reading")));
  setReading(!!listenPrefs().reading);
  bind("R", () => selected() && setReading(!$("view-detail").classList.contains("reading")), { description: "읽기 화면 켜고 끄기" });

  // 테마가 바뀌면 파형 표시 색도 다시
  on("prefs", pushMarkers);
  renderShortcuts();
}
