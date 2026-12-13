// 받아쓰기 진행 상태: progress·worker-state·queue 이벤트를 모으고, 조각 사이(수십 초)를 speed 로 흘려 보낸다.
// 작업 현황 화면, 진행 행 덧말, 왼쪽 목록 진행률이 함께 쓴다.
import * as api from "../api.js";
import { on, emit } from "../bus.js";
import { state, refreshRecordings } from "../state.js";

/** 바뀌면 bus "jobs-live" 를 낸다 (payload 없음). */
export const live = {
  current: null, // 지금 받아쓰는 녹음 id
  waitingPower: false,
  queue: [], // get_queue().ids (처리 중인 것이 맨 앞)
  power: null, // { on_ac, has_battery, battery_percent }
  last: null, // 마지막 progress 페이로드 + at(받은 시각, performance.now)
};

const changed = () => emit("jobs-live");

/** 조각 사이를 흘려 보낸 지금의 추정값. 같은 녹음의 소식이 없으면 null. */
export function estimate(id = live.current) {
  const p = live.last;
  if (!p || p.recording_id !== id) return null;
  const rec = state.recordings.find((r) => r.id === id);
  const running = rec ? rec.status === "running" : id === live.current;
  const elapsed = running ? performance.now() - p.at : 0;
  const speed = p.speed || null;
  // 저장 지점을 넘어 흘려 보내지 않는다 (그 뒤는 아직 모른다)
  const cap = Math.min(p.total_ms, Math.max(p.done_ms, p.next_save_ms || p.total_ms));
  const doneMs = speed ? Math.min(cap, p.done_ms + elapsed * speed) : p.done_ms;
  const left = (ms) => (ms == null ? null : Math.max(0, ms - elapsed));
  return {
    doneMs,
    savedMs: p.done_ms,
    totalMs: p.total_ms,
    speed,
    speedMeasured: p.speed_measured,
    etaMs: left(p.eta_ms),
    queueEtaMs: left(p.queue_eta_ms),
    nextSaveMs: p.next_save_ms,
    nextSaveEtaMs: left(p.next_save_eta_ms),
  };
}

/** 받아쓰기 예상 시간: 길이 / 지난번 속도. 속도를 모르면 null. */
export function expectedMs(durationMs) {
  const speed = live.last?.speed;
  return speed ? durationMs / speed : null;
}

export async function refreshQueue() {
  try {
    const q = await api.getQueue();
    live.queue = q.ids;
    live.current = q.current;
    live.waitingPower = q.waiting_power;
  } catch (err) {
    console.warn("[jobs] get_queue", err);
  }
  changed();
}

export async function refreshPower() {
  try {
    live.power = await api.powerStatus();
  } catch (err) {
    console.warn("[jobs] power_status", err);
  }
  changed();
}

export function initLive() {
  api.listen(api.EVENTS.progress, (event) => {
    live.last = { ...event.payload, at: performance.now() };
    live.current = event.payload.recording_id;
    changed();
  });
  api.listen(api.JOB_EVENTS.workerState, (event) => {
    live.current = event.payload.current;
    live.waitingPower = event.payload.waiting_power;
    refreshQueue();
  });
  api.listen(api.JOB_EVENTS.queueChanged, (event) => {
    live.queue = event.payload.ids;
    live.current = event.payload.current;
    live.waitingPower = event.payload.waiting_power;
    changed();
  });
  api.listen(api.JOB_EVENTS.powerChanged, (event) => {
    live.power = event.payload;
    changed();
  });
  api.listen(api.JOB_EVENTS.queueFinished, () => {
    refreshQueue();
    refreshRecordings();
  });
  on("recordings", () => refreshQueue());

  refreshQueue();
  refreshPower();
  // 조각 사이에도 막대와 남은 시간이 흐르게 한다
  setInterval(() => {
    if (live.current != null && live.last?.recording_id === live.current) emit("jobs-tick");
  }, 1000);
}
