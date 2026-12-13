// 오른쪽 화면 전환. index.html 의 <section class="view" data-view="이름"> 하나만 보인다.
// 2단계 화면(작업 현황, 상대방 보관함 등)은 #views 안에 data-view 를 단 section 을 더하고 showView(이름)으로 연다.
import { emit } from "./bus.js";

let current = "detail";

export function currentView() {
  return current;
}

export function showView(name) {
  if (name === current) return;
  for (const section of document.querySelectorAll("#views > .view")) {
    section.hidden = section.dataset.view !== name;
  }
  current = name;
  emit("view", { name });
}
