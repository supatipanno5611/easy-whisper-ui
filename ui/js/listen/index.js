// 듣기 모드(시안 B) 시작점. main.js 가 initListen() 한 번 부른다.
//
// 본문(#view-detail)을 이렇게 바꾼다(공용 HTML 은 그대로 두고 JS 로 끼운다):
//   #detail-head
//   #find-bar               이 녹음에서 찾기 (find.js)
//   .listen-body            [ #rows-scroll | #listen-panel 북마크와 메모 (bookmarks.js) ]
// 머리 단추: 찾기 · 크게 보며 듣기(읽기 화면) · 화자 1↔2 바꾸기 · 북마크 패널
// 읽기 화면에서는 머리 왼쪽에 회색 뒤로 단추(#listen-back)가 나와 보통 화면으로 돌아간다.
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

function button(id, text, title, cls = "btn") {
  const b = el("button", cls, text);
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
  const find = button("listen-find-open", "이 녹음에서 찾기", "이 녹음에서 찾기 (Ctrl+F)");
  const reading = button("listen-reading", "크게 보며 듣기", "큰 글씨로 보며 들어요 (R)", "text-btn");
  reading.setAttribute("aria-pressed", "false");
  const swap = button("listen-swap", "화자 1↔2 바꾸기", "이 녹음의 화자 1과 화자 2를 서로 바꿔요");
  swap.hidden = true;
  const panel = button("listen-panel-toggle", "북마크", "북마크 패널을 열고 닫아요");
  panel.setAttribute("aria-pressed", "true");
  // 시안 A: 머리에는 "글 복사하기 · 내보내기"만 눈에 띄게. 찾기·북마크·바꾸기는 회색 글 단추로 뒤에 둔다.
  for (const b of [find, swap, panel]) b.classList.add("ghost");
  actions.append(find, swap, panel);
  // "크게 보며 듣기"는 재생 막대 끝으로 (시안 A)
  $("player-bar").append(reading);

  // 읽기 화면의 뒤로 단추: 머리 맨 앞 (보통 화면에서는 CSS 로 숨긴다)
  const back = button("listen-back", "", "보통 화면으로 (R)", "btn icon-btn listen-back");
  back.setAttribute("aria-label", "보통 화면으로 돌아가요");
  back.innerHTML = `<svg class="icon icon-lg" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 18l-6-6 6-6"></path></svg>`;
  $("detail-head").prepend(back);

  document.body.append(buildReplaceDialog(), buildDictionaryDialog());
}

// ---------- 읽기 화면 ----------

function setReading(on) {
  $("view-detail").classList.toggle("reading", on);
  $("listen-reading").setAttribute("aria-pressed", String(on));
  $("listen-reading").textContent = on ? "보통 화면으로" : "크게 보며 듣기";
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
  $("listen-back").addEventListener("click", () => setReading(false));
  setReading(!!listenPrefs().reading);
  bind("R", () => selected() && setReading(!$("view-detail").classList.contains("reading")), { description: "크게 보며 듣기 켜고 끄기" });

  // 테마가 바뀌면 파형 표시 색도 다시
  on("prefs", pushMarkers);
  renderShortcuts();
}
