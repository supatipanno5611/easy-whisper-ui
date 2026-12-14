// 진행 행 덧말(남은 시간·속도)과 왼쪽 목록 진행률을 조각 사이에도 흘려 보낸다.
import { $ } from "../dom.js";
import { on } from "../bus.js";
import { state } from "../state.js";
import { registerProgressSuffix } from "../transcript.js";
import { live, estimate } from "./live.js";
import { approx, speedText } from "./fmt.js";

function suffix(rec) {
  if (rec.status === "queued") {
    const pos = live.queue.indexOf(rec.id);
    if (live.waitingPower && pos >= 0) return "전원 연결을 기다리는 중";
    return pos > 0 ? `앞에 ${pos}개` : null;
  }
  if (rec.status !== "running") return null;
  if (live.waitingPower) return "전원 연결을 기다리는 중";
  const est = estimate(rec.id);
  if (!est) return null;
  const parts = [];
  if (est.etaMs != null) parts.push(`남은 시간 ${approx(est.etaMs)}`);
  if (est.speed) parts.push(speedText(est.speed));
  return parts.join(" · ") || null;
}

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
  const chip = node.querySelector(".status[data-status='running']");
  if (chip) {
    chip.textContent = `받아쓰는 중 ${pct}%`;
    const eta = approx(est.etaMs);
    chip.title = [eta && `남은 시간 ${eta}`, speedText(est.speed)].filter(Boolean).join(" · ");
  }
}

let lastRow = "";
function paintRow() {
  // 진행 행은 transcript 가 progress 때 다시 그린다. 그 사이엔 덧말만 고친다.
  const row = $("rows")?.querySelector(":scope > .row-progress .label");
  const rec = state.recordings.find((r) => r.id === state.selectedId);
  if (!row || !rec || rec.status !== "running") return;
  const extra = suffix(rec);
  const base = row.textContent.split(" · ").slice(0, 2).join(" · ");
  const text = extra ? `${base} · ${extra}` : base;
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
