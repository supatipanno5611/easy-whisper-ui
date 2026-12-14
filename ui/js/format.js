// 시각·날짜·이름 표시. 화면 모듈들이 함께 쓴다.

const pad = (n) => String(n).padStart(2, "0");

/** 1:02:03 또는 12:04 */
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  return h > 0 ? `${h}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
}

/** 31분 20초, 1시간 2분 */
export function longDuration(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  if (h > 0) return m ? `${h}시간 ${m}분` : `${h}시간`;
  if (m > 0) return s % 60 ? `${m}분 ${s % 60}초` : `${m}분`;
  return `${s}초`;
}

/** "YYYY-MM-DD HH:MM:SS" (현지 시각) → Date. 없거나 깨졌으면 null. */
export function parseLocal(text) {
  if (!text) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(text);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
}

const WEEKDAY = ["일", "월", "화", "수", "목", "금", "토"];

/** 오후 2:31 */
export function timeOfDay(date) {
  const h = date.getHours();
  return `${h < 12 ? "오전" : "오후"} ${h % 12 || 12}:${pad(date.getMinutes())}`;
}

function startOfDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 목록 묶음 이름: 오늘 / 어제 / 12월 10일 / 2025년 12월 10일 / 날짜 없음 */
export function dayLabel(date, now = new Date()) {
  if (!date) return "날짜 없음";
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86400000);
  if (days === 0) return "오늘";
  if (days === 1) return "어제";
  const md = `${date.getMonth() + 1}월 ${date.getDate()}일`;
  return date.getFullYear() === now.getFullYear() ? md : `${date.getFullYear()}년 ${md}`;
}

/** 12월 14일 (일) 오후 2:31 */
export function fullDate(date) {
  if (!date) return "";
  const year = date.getFullYear() === new Date().getFullYear() ? "" : `${date.getFullYear()}년 `;
  return `${year}${date.getMonth() + 1}월 ${date.getDate()}일 (${WEEKDAY[date.getDay()]}) ${timeOfDay(date)}`;
}

export const STATUS_LABEL = {
  queued: "차례를 기다려요",
  running: "받아쓰는 중",
  paused: "잠깐 멈췄어요",
  done: "다 받아썼어요",
  failed: "손봐야 해요",
};

export function percent(rec) {
  return rec.duration_ms > 0 ? Math.min(100, Math.floor((rec.progress_ms / rec.duration_ms) * 100)) : 0;
}

export function statusText(rec) {
  if (rec.status === "running") return `받아쓰는 중 ${percent(rec)}%`;
  if (rec.status === "paused") return `${percent(rec)}%에서 멈췄어요`;
  if (rec.status === "failed") return rec.error ? `손봐야 해요 · ${shortError(rec.error)}` : "손봐야 해요";
  return STATUS_LABEL[rec.status] || rec.status;
}

export function displayName(rec) {
  return rec.contact || rec.file_name;
}

/** 아바타 글자: 이름 첫 글자. 전화번호처럼 숫자로 시작하면 # */
export function initial(name) {
  const ch = [...(name || "?").trim()][0] || "?";
  return /[0-9+]/.test(ch) ? "#" : ch.toUpperCase();
}

/** 이름마다 늘 같은 아바타 색 (1~6) */
export function tint(name) {
  let h = 0;
  for (const ch of name || "") h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return (h % 6) + 1;
}

/** 목록 한 줄에 넣을 짧은 오류 말 */
export function shortError(text) {
  const t = String(text || "");
  if (/ffmpeg|decode|열지|open/i.test(t)) return "파일을 열지 못했어요";
  if (/model|모델/i.test(t)) return "모델을 찾지 못했어요";
  return t.length > 24 ? t.slice(0, 24) + "…" : t;
}
