// 하단 고정 재생 막대: 재생/멈춤, ±10초, 파형(누르거나 끌어서 이동), 속도 0.75~2배, 따라가기.
// 기본 <audio> 컨트롤은 숨기고 이 모듈이 audio 요소를 다룬다. 다른 모듈은 아래 export 만 쓴다.
import { $ } from "./dom.js";
import { emit, on } from "./bus.js";
import { selected, recordingById } from "./state.js";
import { fileSrc } from "./api.js";
import { clock } from "./format.js";
import * as waveform from "./waveform.js";

export const RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];
const RATE_KEY = "ewu.rate";
const FOLLOW_KEY = "ewu.follow";

const audio = () => $("audio");
let loadedId = null; // 오디오를 불러온 녹음
let peaks = null;
let markers = [];
let raf = 0;

// ---------- 밖에서 쓰는 함수 ----------

export function hasAudio() {
  return loadedId != null;
}

export function isPlaying() {
  const a = audio();
  return hasAudio() && !a.paused && !a.ended;
}

export function currentMs() {
  return Math.round(audio().currentTime * 1000);
}

export function durationMs() {
  const a = audio();
  if (Number.isFinite(a.duration) && a.duration > 0) return a.duration * 1000;
  return recordingById(loadedId)?.duration_ms || 0;
}

/** ms 로 옮긴다. play: true 면 재생을 시작, false 면 지금 상태 유지. */
export function seek(ms, { play = false } = {}) {
  if (!hasAudio()) return;
  const total = durationMs();
  const clamped = Math.max(0, total ? Math.min(ms, total - 50) : ms);
  audio().currentTime = clamped / 1000;
  redraw();
  tick();
  if (play) playAudio();
}

export function togglePlay() {
  if (!hasAudio()) return;
  if (audio().paused) playAudio();
  else audio().pause();
}

export function skip(deltaMs) {
  if (hasAudio()) seek(currentMs() + deltaMs);
}

export function setRate(rate) {
  const value = RATES.includes(rate) ? rate : 1;
  audio().playbackRate = value;
  localStorage.setItem(RATE_KEY, String(value));
  $("pl-rate").textContent = `${value}배`;
  emitState();
}

/** dir: +1 빠르게, -1 느리게 */
export function stepRate(dir) {
  const index = RATES.indexOf(audio().playbackRate);
  const next = RATES[Math.max(0, Math.min(RATES.length - 1, (index < 0 ? 1 : index) + dir))];
  setRate(next);
}

export function followEnabled() {
  return $("pl-follow").checked;
}

/** 파형 위 표시. [{ ms, kind, color? }] (검색 위치·북마크 등, 2단계) */
export function setMarkers(list) {
  markers = Array.isArray(list) ? list : [];
  redraw();
}

// ---------- 안쪽 ----------

function playAudio() {
  audio()
    .play()
    .catch((err) => console.warn("[player] 재생할 수 없습니다:", err?.message || err));
}

function emitState() {
  $("player-bar").classList.toggle("playing", isPlaying());
  $("pl-play").setAttribute("aria-label", isPlaying() ? "멈춤" : "재생");
  emit("player-state", { playing: isPlaying(), rate: audio().playbackRate });
}

function tick() {
  const ms = currentMs();
  $("pl-now").textContent = clock(ms);
  $("pl-wave").setAttribute("aria-valuenow", String(Math.round(ms / 1000)));
  emit("player-time", { ms });
}

function redraw() {
  if (!hasAudio()) return;
  const total = durationMs();
  const rec = recordingById(loadedId);
  let done = 0;
  if (rec) done = rec.status === "done" ? 1 : total > 0 ? rec.progress_ms / total : 0;
  waveform.draw($("pl-canvas"), {
    peaks,
    played: total > 0 ? currentMs() / total : 0,
    done,
    markers,
    durationMs: total,
  });
}

function loop() {
  redraw();
  raf = isPlaying() ? requestAnimationFrame(loop) : 0;
}

function showTotal() {
  const total = durationMs();
  $("pl-total").textContent = clock(total);
  $("pl-wave").setAttribute("aria-valuemax", String(Math.round(total / 1000)));
}

/** 고른 녹음의 오디오를 불러온다. 이미 불러온 녹음이면 그대로 둔다. */
function load(rec) {
  const a = audio();
  if (!rec || !rec.audio_path) {
    if (loadedId != null) {
      a.pause();
      a.removeAttribute("src");
      a.load();
    }
    loadedId = null;
    peaks = null;
    markers = [];
    $("player-bar").hidden = true;
    return;
  }
  if (loadedId === rec.id) return;
  loadedId = rec.id;
  peaks = null;
  markers = [];
  const url = fileSrc(rec.audio_path);
  a.src = url;
  a.playbackRate = Number(localStorage.getItem(RATE_KEY)) || 1;
  $("player-bar").hidden = false;
  showTotal();
  tick();
  redraw();
  emitState();
  emit("player-loaded", { id: rec.id, durationMs: rec.duration_ms });

  const id = rec.id;
  waveform.loadPeaks(`${id}:${rec.audio_path}`, url, rec.duration_ms).then((result) => {
    if (loadedId !== id) return;
    peaks = result;
    redraw();
  });
}

function bindWave() {
  const wave = $("pl-wave");
  let dragging = false;
  const seekTo = (event) => {
    const rect = wave.getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    seek(fraction * durationMs());
  };
  wave.addEventListener("pointerdown", (event) => {
    if (!hasAudio() || event.button !== 0) return;
    dragging = true;
    wave.setPointerCapture(event.pointerId);
    seekTo(event);
  });
  wave.addEventListener("pointermove", (event) => dragging && seekTo(event));
  const stop = () => (dragging = false);
  wave.addEventListener("pointerup", stop);
  wave.addEventListener("pointercancel", stop);
  new ResizeObserver(redraw).observe(wave);
}

export function initPlayer() {
  const a = audio();
  $("pl-play").addEventListener("click", togglePlay);
  $("pl-back").addEventListener("click", () => skip(-10000));
  $("pl-fwd").addEventListener("click", () => skip(10000));
  $("pl-rate").addEventListener("click", () => {
    const index = RATES.indexOf(a.playbackRate);
    setRate(RATES[(index + 1) % RATES.length]);
  });
  // 버튼을 마우스로 누른 뒤 Space 가 버튼을 다시 누르지 않게 포커스를 남기지 않는다.
  for (const id of ["pl-play", "pl-back", "pl-fwd", "pl-rate"]) {
    $(id).addEventListener("mousedown", (event) => event.preventDefault());
  }

  const follow = $("pl-follow");
  follow.checked = localStorage.getItem(FOLLOW_KEY) !== "0";
  follow.addEventListener("change", () => {
    localStorage.setItem(FOLLOW_KEY, follow.checked ? "1" : "0");
    emit("follow", { enabled: follow.checked });
  });

  a.addEventListener("timeupdate", tick);
  a.addEventListener("seeked", tick);
  a.addEventListener("loadedmetadata", () => {
    showTotal();
    redraw();
  });
  a.addEventListener("play", () => {
    emitState();
    if (!raf) raf = requestAnimationFrame(loop);
  });
  a.addEventListener("pause", () => {
    emitState();
    redraw();
  });
  a.addEventListener("ended", emitState);
  a.addEventListener("ratechange", () => ($("pl-rate").textContent = `${a.playbackRate}배`));
  a.addEventListener("error", () => {
    if (loadedId != null) console.warn("[player] 오디오를 열 수 없습니다:", a.error?.message || a.error?.code);
  });

  bindWave();
  setRate(Number(localStorage.getItem(RATE_KEY)) || 1);

  on("select", ({ changed }) => {
    if (changed) load(selected());
  });
  // 부호화가 끝나 audio_path 가 생기거나, 진행이 바뀌면 다시 그린다.
  on("recordings", () => {
    const rec = selected();
    if (rec && rec.id !== loadedId) load(rec);
    else if (!rec) load(null);
    else redraw();
  });
  on("progress", ({ id }) => id === loadedId && redraw());
  on("prefs", redraw);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", redraw);

  // 처음에는 숨긴다.
  $("player-bar").hidden = true;
}
