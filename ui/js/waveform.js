// 재생 막대의 파형. 오디오를 Web Audio 로 풀어 피크를 구해 캔버스에 그린다.
// 풀지 못하면(파일이 너무 길거나, 형식·보안 정책 때문에 못 읽으면) 단순 진행 막대를 그린다.
//
// 색: 들은 부분(--wave-played) · 받아쓰기 끝난 부분(--wave-done) · 아직 안 받아쓴 부분(--wave-rest)
// 표시(markers): [{ ms, kind, color? }] — 2단계에서 검색 위치·북마크를 얹는다.

const FINE = 2000; // 미리 구해 두는 피크 칸 수. 그릴 때 막대 수만큼 다시 묶는다.
const DECODE_RATE = 3000; // 디코드 표본률. 낮을수록 메모리가 적다(45분 ≈ 32MB).
const MAX_DECODE_MS = 3 * 3600 * 1000; // 이보다 긴 녹음은 파형을 만들지 않는다.

const cache = new Map(); // key → Float32Array(FINE) | null(실패)
let blocked = false; // 보안 정책(CSP)이 오디오 파일 읽기를 막으면 다시 시도하지 않는다.

document.addEventListener("securitypolicyviolation", (event) => {
  if (/asset/.test(event.blockedURI || "")) blocked = true;
});

/** 피크를 구한다. 실패하면 null. 같은 key 는 한 번만 계산한다. */
export async function loadPeaks(key, url, durationMs) {
  if (cache.has(key)) return cache.get(key);
  if (blocked || !url || durationMs > MAX_DECODE_MS || typeof OfflineAudioContext === "undefined") {
    return null;
  }
  let peaks = null;
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = await response.arrayBuffer();
    const ctx = new OfflineAudioContext(1, 1, DECODE_RATE);
    const buffer = await ctx.decodeAudioData(bytes);
    peaks = computePeaks(buffer);
  } catch (err) {
    console.info("[waveform] 파형을 만들지 못해 진행 막대로 대신합니다:", err?.message || err);
  }
  cache.set(key, peaks);
  return peaks;
}

function computePeaks(buffer) {
  const peaks = new Float32Array(FINE);
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  const length = buffer.length;
  if (!length) return peaks;
  for (let i = 0; i < FINE; i++) {
    const from = Math.floor((i * length) / FINE);
    const to = Math.max(from + 1, Math.floor(((i + 1) * length) / FINE));
    let max = 0;
    for (const data of channels) {
      for (let j = from; j < to; j++) {
        const v = data[j] < 0 ? -data[j] : data[j];
        if (v > max) max = v;
      }
    }
    peaks[i] = max;
  }
  // 작은 소리도 보이게 상위 값 기준으로 맞춘다.
  const sorted = Array.from(peaks).sort((a, b) => a - b);
  const top = sorted[Math.floor(sorted.length * 0.98)] || sorted[sorted.length - 1] || 1;
  for (let i = 0; i < FINE; i++) peaks[i] = Math.min(1, peaks[i] / (top || 1));
  return peaks;
}

/**
 * 캔버스에 그린다.
 * @param {HTMLCanvasElement} canvas
 * @param {{ peaks: Float32Array|null, played: number, done: number, markers?: Array<{ms:number, kind?:string, color?:string}>, durationMs: number }} view
 *   played·done 은 0~1 비율.
 */
export function draw(canvas, view) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);

  const css = getComputedStyle(canvas);
  const colors = {
    played: css.getPropertyValue("--wave-played").trim() || "#2f55d4",
    done: css.getPropertyValue("--wave-done").trim() || "#c9d0dc",
    rest: css.getPropertyValue("--wave-rest").trim() || "#eceef2",
    marker: css.getPropertyValue("--mark").trim() || "#ffe29a",
  };
  const colorAt = (fraction) => (fraction < view.played ? colors.played : fraction < view.done ? colors.done : colors.rest);

  if (view.peaks) {
    const bar = 2 * dpr;
    const gap = 2 * dpr;
    const count = Math.max(1, Math.floor((width + gap) / (bar + gap)));
    const step = (width + gap) / count;
    const fine = view.peaks.length;
    for (let i = 0; i < count; i++) {
      const from = Math.floor((i * fine) / count);
      const to = Math.max(from + 1, Math.floor(((i + 1) * fine) / count));
      let peak = 0;
      for (let j = from; j < to; j++) if (view.peaks[j] > peak) peak = view.peaks[j];
      const h = Math.max(3 * dpr, peak * height * 0.92);
      const x = i * step;
      ctx.fillStyle = colorAt((i + 0.5) / count);
      roundRect(ctx, x, (height - h) / 2, bar, h, Math.min(bar / 2, dpr));
    }
  } else {
    // 단순 진행 막대: 가운데 얇은 띠 세 구간 + 손잡이
    const h = 4 * dpr;
    const y = (height - h) / 2;
    ctx.fillStyle = colors.rest;
    roundRect(ctx, 0, y, width, h, h / 2);
    if (view.done > 0) {
      ctx.fillStyle = colors.done;
      roundRect(ctx, 0, y, width * Math.min(1, view.done), h, h / 2);
    }
    if (view.played > 0) {
      ctx.fillStyle = colors.played;
      roundRect(ctx, 0, y, width * Math.min(1, view.played), h, h / 2);
    }
    ctx.fillStyle = colors.played;
    ctx.beginPath();
    ctx.arc(Math.max(6 * dpr, Math.min(width - 6 * dpr, width * view.played)), height / 2, 6 * dpr, 0, Math.PI * 2);
    ctx.fill();
  }

  if (view.markers?.length && view.durationMs > 0) {
    for (const m of view.markers) {
      const x = Math.round((m.ms / view.durationMs) * width);
      ctx.fillStyle = m.color || colors.marker;
      ctx.fillRect(x - dpr, 0, 2 * dpr, height);
      if (m.kind === "bookmark") {
        // 북마크는 위에 작은 마름모를 얹어 검색 위치와 가른다.
        const r = 4 * dpr;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x + r, r);
        ctx.lineTo(x, 2 * r);
        ctx.lineTo(x - r, r);
        ctx.fill();
      }
    }
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
  ctx.fill();
}
