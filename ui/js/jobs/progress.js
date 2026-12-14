// 진행 행 덧말(남은 시간)과 왼쪽 목록 진행률을 조각 사이에도 흘려 보낸다.
import { $ } from "../dom.js";
import { on } from "../bus.js";
import { state } from "../state.js";
import { registerProgressSuffix } from "../transcript.js";
import { live, estimate } from "./live.js";
import { approx } from "./fmt.js";

/** 29분쯤 / 1시간 20분쯤 / 1분 안. 모르면 null. (작업 화면도 쓴다) */
export function about(ms) {
  const t = approx(ms);
  if (!t) return null;
  if (t.startsWith("약 ")) return `${t.slice(2)}쯤`;
  return "1분 안";
}

/** 실시간보다 2.1배 빨라요 */
export function speedSentence(speed) {
  if (!speed) return null;
  const n = speed >= 10 ? Math.round(speed) : speed.toFixed(1);
  return speed >= 1 ? `녹음 길이보다 ${n}배 빨리 받아써요` : `녹음 길이의 ${(1 / speed).toFixed(1)}배쯤 걸려요`;
}

/** 남은 시간 말: "나머지는 29분쯤 걸려요" / "곧 끝나요" */
function restText(etaMs) {
  const t = about(etaMs);
  if (!t) return null;
  return t === "1분 안" ? "곧 끝나요." : `나머지는 ${t} 걸려요.`;
}

function suffix(rec) {
  if (rec.status === "queued") {
    const pos = live.queue.indexOf(rec.id);
    if (live.waitingPower && pos >= 0) return "전원을 꽂으면 시작해요.";
    return pos > 0 ? `앞에 ${pos}개가 기다리고 있어요.` : null;
  }
  if (rec.status !== "running") return null;
  if (live.waitingPower) return "전원을 꽂으면 이어서 받아써요.";
  const est = estimate(rec.id);
  if (!est) return null;
  return restText(est.etaMs);
}

/** 이 파일이 붙인 덧말인지 (진행 행 끝 부분을 떼어 낼 때 쓴다) */
const SUFFIX_RE = /(?: · | )?(?:나머지는 .*걸려요\.|곧 끝나요\.|전원을 꽂으면 .*\.|앞에 \d+개가 기다리고 있어요\.)$/;

/** 목록의 받아쓰는 통화 막대·상태 칩을 추정값으로 고친다 (list.js 가 그린 뒤). */
function paintList() {
  const id = live.current;
  if (id == null) return;
  const node = $("recordings")?.querySelector(`.rec[data-id="${id}"]`);
  const est = estimate(id);
  if (!node || !est || !est.totalMs) return;
  const pct = Math.min(100, Math.floor((est.doneMs / est.totalMs) * 100));
  const fill = node.querySelector(".bar > span");
  if (fill) fill.style.width = `${pct}%`;
  const chip = node.querySelector(".rec-sub[data-status='running']");
  if (chip) {
    chip.textContent = `받아쓰는 중 ${pct}%`;
    const eta = about(est.etaMs);
    chip.title = [eta && `${eta} 남았어요`, speedSentence(est.speed)].filter(Boolean).join(". ");
  }
}

let lastRow = "";
function paintRow() {
  // 진행 행은 transcript 가 progress 때 다시 그린다. 그 사이엔 덧말만 고친다.
  const row = $("rows")?.querySelector(":scope > .row-progress .label");
  const rec = state.recordings.find((r) => r.id === state.selectedId);
  if (!row || !rec || rec.status !== "running") return;
  const extra = suffix(rec);
  const base = row.textContent.replace(SUFFIX_RE, "");
  const text = extra ? `${base} ${extra}` : base;
  if (text !== lastRow) row.textContent = lastRow = text;
}

export function initProgress() {
  registerProgressSuffix(suffix);
  on("recordings", paintList);
  on("progress", paintList);
  on("jobs-live", paintList);
  on("jobs-tick", () => {
    paintList();
    paintRow();
  });
}
