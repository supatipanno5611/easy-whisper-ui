// 작업 화면의 말: 남은 시간, 속도, 크기.

/** 약 6분 / 약 1시간 20분 / 1분 안 */
export function approx(ms) {
  if (ms == null || !isFinite(ms)) return null;
  const min = Math.round(ms / 60000);
  if (min < 1) return "1분 미만";
  if (min < 60) return `약 ${min}분`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `약 ${h}시간 ${m}분` : `약 ${h}시간`;
}

/** 실시간의 2.1배 */
export function speedText(speed) {
  if (!speed) return null;
  return `실시간의 ${speed >= 10 ? Math.round(speed) : speed.toFixed(1)}배`;
}

/** 142 MB / 3.1 GB */
export function bytes(n) {
  if (n == null) return "";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}

/** 오늘 날짜 열쇠 YYYY-MM-DD (현지) */
export function todayKey(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
