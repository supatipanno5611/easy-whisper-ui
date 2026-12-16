// 화면 설정(테마·글자 크기). 백엔드 설정과 달리 localStorage 에 둔다.
import { emit } from "./bus.js";

const KEY = "ewu.prefs";
export const DEFAULT_PREFS = { theme: "system", fontSize: 16 };
export const FONT_SIZES = [16, 17, 18, 20]; // 가장 작은 글자(0.875rem)도 14px 이상

export function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "{}");
    const prefs = { ...DEFAULT_PREFS, ...saved };
    if (!["system", "light", "dark"].includes(prefs.theme)) prefs.theme = "system";
    if (!FONT_SIZES.includes(Number(prefs.fontSize))) prefs.fontSize = DEFAULT_PREFS.fontSize;
    prefs.fontSize = Number(prefs.fontSize);
    return prefs;
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

/** 화면에 적용만 한다 (저장하지 않음). 설정 창의 미리 보기에 쓴다. */
export function applyPrefs(prefs) {
  const root = document.documentElement;
  if (prefs.theme === "system") root.removeAttribute("data-theme");
  else root.dataset.theme = prefs.theme;
  root.style.fontSize = `${prefs.fontSize}px`;
  emit("prefs", prefs);
}

export function savePrefs(prefs) {
  localStorage.setItem(KEY, JSON.stringify({ theme: prefs.theme, fontSize: prefs.fontSize }));
  applyPrefs(prefs);
}
