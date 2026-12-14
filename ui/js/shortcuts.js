// 단축키. bind("Ctrl+K", fn) 꼴로 등록한다. 창(dialog)이 열려 있으면 모두 무시하고,
// 입력창에 포커스가 있으면 inInputs: true 로 등록한 것만 듣는다.
// 키 이름: Space, ArrowLeft…, 글자는 대문자(K), 괄호 [ ]. 조합은 Ctrl+ / Alt+ / Shift+ 를 앞에 붙인다.
import { isEditable } from "./dom.js";
import * as player from "./player.js";
import { moveRow } from "./transcript.js";
import { focusSearch } from "./search.js";

const bindings = new Map(); // combo → { handler, inInputs, description }

export function bind(combo, handler, { inInputs = false, description = "" } = {}) {
  bindings.set(normalize(combo), { handler, inInputs, description });
}

export function unbind(combo) {
  bindings.delete(normalize(combo));
}

/** 도움말 화면용 목록: [{ combo, description }] */
export function listBindings() {
  return [...bindings].map(([combo, b]) => ({ combo, description: b.description }));
}

function normalize(combo) {
  const parts = combo.split("+").map((p) => p.trim());
  const key = parts.pop();
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  return [mods.has("ctrl") && "Ctrl", mods.has("alt") && "Alt", mods.has("shift") && "Shift", key.length === 1 ? key.toUpperCase() : key]
    .filter(Boolean)
    .join("+");
}

/** 한글 자판에서도 같은 키가 되게 글자·괄호는 event.code 로 읽는다. */
function keyName(event) {
  const code = event.code || "";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code === "BracketLeft") return "[";
  if (code === "BracketRight") return "]";
  if (code === "Space" || event.key === " ") return "Space";
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
}

function comboOf(event) {
  return [event.ctrlKey || event.metaKey ? "Ctrl" : "", event.altKey ? "Alt" : "", event.shiftKey ? "Shift" : "", keyName(event)]
    .filter(Boolean)
    .join("+");
}

function onKeyDown(event) {
  if (event.isComposing || event.defaultPrevented) return;
  const binding = bindings.get(comboOf(event));
  if (!binding) return;
  if (document.querySelector("dialog[open]")) return;
  if (isEditable(event.target) && !binding.inInputs) return;
  event.preventDefault();
  binding.handler(event);
}

export function initShortcuts() {
  bind("Space", () => player.togglePlay(), { description: "재생 / 멈춤" });
  bind("ArrowLeft", () => player.skip(-5000), { description: "5초 뒤로" });
  bind("ArrowRight", () => player.skip(5000), { description: "5초 앞으로" });
  bind("ArrowUp", () => moveRow(-1), { description: "이전 행" });
  bind("ArrowDown", () => moveRow(1), { description: "다음 행" });
  bind("[", () => player.stepRate(-1), { description: "느리게" });
  bind("]", () => player.stepRate(1), { description: "빠르게" });
  bind("Ctrl+K", () => focusSearch(), { inInputs: true, description: "검색창으로" });
  // 캡처 단계: 포커스가 버튼에 있어도 Space 가 버튼을 누르지 않고 재생을 바꾼다.
  window.addEventListener("keydown", onKeyDown, true);
}
