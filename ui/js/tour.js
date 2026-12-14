// 둘러보기(투어): 화면의 실제 부분을 차례로 비추고 옆 말풍선으로 한 줄씩 알려 준다.
// 처음 준비가 끝났을 때 한 번 저절로 열리고, 그 뒤로는 사용법 탭의 "둘러보기 시작"으로 다시 본다.
import { $, el } from "./dom.js";
import { showView } from "./views.js";

const DONE_KEY = "ewu.tourShown";

/** 비출 곳은 보이는 것 가운데 첫 번째를 쓴다. view 는 비추기 전에 열 화면. */
const STEPS = [
  {
    title: "Easy Whisper에 오신 걸 환영해요",
    text: "통화 녹음을 이 컴퓨터 안에서 글로 바꿔 드려요. 어디에 무엇이 있는지 짧게 둘러볼게요.",
  },
  {
    view: "detail",
    target: ["#add", "#first-add"],
    title: "녹음 넣기",
    text: "통화 녹음 파일을 골라 넣어요. 창에 끌어다 놓아도 돼요. 넣으면 차례대로 받아써요.",
  },
  {
    view: "detail",
    target: ["#nav-calls"],
    title: "통화",
    text: "받아쓴 통화가 날짜별로 모여요. 줄을 누르면 그 자리부터 다시 들을 수 있어요.",
  },
  {
    target: ["#nav-search"],
    title: "찾기",
    text: "모든 통화의 글에서 낱말로 찾아요.",
  },
  {
    target: ["#open-contacts"],
    title: "상대방",
    text: "사람마다 통화를 모아 봐요.",
  },
  {
    target: ["#open-jobs"],
    title: "작업",
    text: "받아쓰는 순서와 남은 시간을 봐요. 잠깐 멈출 수도 있어요.",
  },
  {
    view: "settings",
    target: ["#settings-folders"],
    title: "녹음 폴더",
    text: "휴대폰 녹음이 모이는 폴더를 정해 두면, 새 녹음이 생길 때마다 알아서 넣어요.",
  },
  {
    view: "settings",
    target: ["#settings-transcripts"],
    title: "받아쓴 글 폴더",
    text: "받아쓰기가 끝난 통화를 이 폴더에 텍스트 파일로 써 둬요. 다른 앱에서도 글을 볼 수 있어요.",
  },
  {
    view: "guide",
    target: ["#nav-guide"],
    title: "사용법",
    text: "이 둘러보기와 자세한 설명은 여기서 다시 볼 수 있어요.",
  },
];

let root = null;
let index = 0;

function visible(node) {
  if (!node) return false;
  const r = node.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function findTarget(step) {
  for (const sel of step.target || []) {
    const node = document.querySelector(sel);
    if (visible(node)) return node;
  }
  return null;
}

function place() {
  if (!root) return;
  const step = STEPS[index];
  const hole = root.querySelector(".tour-hole");
  const bubble = root.querySelector(".tour-bubble");
  const target = findTarget(step);
  const pad = 6;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const bw = bubble.offsetWidth;
  const bh = bubble.offsetHeight;

  if (!target) {
    hole.className = "tour-hole none";
    hole.removeAttribute("style");
    bubble.style.left = `${Math.round((vw - bw) / 2)}px`;
    bubble.style.top = `${Math.round((vh - bh) / 2)}px`;
    return;
  }
  // 스크롤되는 화면(설정 등) 안의 것은 가운데로 가져온다
  target.scrollIntoView({ block: "center" });
  const r = target.getBoundingClientRect();
  const box = {
    left: Math.max(4, r.left - pad),
    top: Math.max(4, r.top - pad),
    width: Math.min(r.width + pad * 2, vw - 8),
    height: Math.min(r.height + pad * 2, vh - 8),
  };
  hole.className = "tour-hole";
  Object.assign(hole.style, {
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });

  // 오른쪽에 자리가 있으면 오른쪽, 없으면 아래, 그것도 없으면 위
  const gap = 14;
  let left;
  let top;
  if (box.left + box.width + gap + bw <= vw - 12) {
    left = box.left + box.width + gap;
    top = box.top;
  } else if (box.top + box.height + gap + bh <= vh - 12) {
    left = box.left;
    top = box.top + box.height + gap;
  } else {
    left = box.left;
    top = box.top - gap - bh;
  }
  bubble.style.left = `${Math.round(Math.min(Math.max(12, left), vw - bw - 12))}px`;
  bubble.style.top = `${Math.round(Math.min(Math.max(12, top), vh - bh - 12))}px`;
}

function render() {
  const step = STEPS[index];
  if (step.view) showView(step.view);
  const last = index === STEPS.length - 1;
  const bubble = root.querySelector(".tour-bubble");
  const skip = el("button", "text-btn", "그만 볼게요");
  skip.type = "button";
  skip.addEventListener("click", () => endTour());
  const next = el("button", "btn primary", last ? "마치기" : "다음");
  next.type = "button";
  next.addEventListener("click", () => (last ? endTour() : go(index + 1)));
  const actions = el("div", "tour-actions");
  actions.append(last ? el("span") : skip, next);
  bubble.replaceChildren(
    el("p", "tour-step", `${index + 1} / ${STEPS.length}`),
    el("h2", "", step.title),
    el("p", "", step.text),
    actions,
  );
  // 화면이 바뀐 뒤 자리를 잡는다
  requestAnimationFrame(() => {
    place();
    next.focus();
  });
}

function go(i) {
  index = i;
  render();
}

function onKey(event) {
  if (!root) return;
  if (event.key === "Escape") {
    event.preventDefault();
    endTour();
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    if (index < STEPS.length - 1) go(index + 1);
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    if (index > 0) go(index - 1);
  }
}

/** 둘러보기를 연다. */
export function startTour() {
  if (root) return;
  root = el("div", "tour");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", "둘러보기");
  root.append(el("div", "tour-hole none"), el("div", "tour-bubble"));
  document.body.append(root);
  window.addEventListener("resize", place);
  document.addEventListener("keydown", onKey, true);
  go(0);
}

function endTour() {
  if (!root) return;
  root.remove();
  root = null;
  window.removeEventListener("resize", place);
  document.removeEventListener("keydown", onKey, true);
  localStorage.setItem(DONE_KEY, "1");
  showView("detail");
}

/** 처음 한 번만: 아직 본 적 없고 다른 창이 떠 있지 않으면 연다. */
export function maybeStartTour() {
  if (localStorage.getItem(DONE_KEY) || document.querySelector("dialog[open]")) return;
  startTour();
}

export function initTour() {
  $("start-tour").addEventListener("click", startTour);
}
