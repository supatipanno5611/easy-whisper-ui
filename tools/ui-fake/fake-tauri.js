// 브라우저에서 ui/ 를 띄워 보기 위한 가짜 window.__TAURI__ (ui-jobs 확인용).
// 실제 자료 폴더는 건드리지 않는다. 모델은 실제로 내려받지 않고 타이머로 흉내 낸다.
// 콘솔에서 window.__fake 로 이벤트를 내거나 상태를 바꿀 수 있다.
(() => {
  const listeners = new Map();
  const emit = (event, payload) => {
    for (const fn of listeners.get(event) || []) fn({ event, payload });
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const MIN = 60000;
  const today = new Date();
  const ts = (daysAgo, h, m) => {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, h, m);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(h)}:${p(m)}:00`;
  };
  const rec = (id, contact, file, at, dur, status, progress = 0, error = null) => ({
    id, hash: `h${id}`, source_path: `C:\\calls\\${file}`, file_name: file, contact, recorded_at: at,
    duration_ms: dur, audio_path: null, status, progress_ms: progress, language: "ko", error,
  });

  const db = {
    recordings: [
      rec(1, "김민수", "김민수_20261214.m4a", ts(0, 14, 31), 31 * MIN + 20000, "running", 15 * MIN),
      rec(2, "○○부동산", "부동산.m4a", ts(0, 11, 5), 8 * MIN + 42000, "queued"),
      rec(3, "정하늘", "정하늘.m4a", ts(1, 17, 50), 62 * MIN, "queued"),
      rec(4, null, "통화 녹음 260101_093000.m4a", null, 3 * MIN + 10000, "queued"),
      rec(5, "010-2345-6789", "01023456789.amr", ts(1, 9, 58), 4 * MIN, "failed", 0, "ffmpeg가 파일을 읽지 못했습니다 (형식을 알 수 없음)"),
      rec(6, "엄마", "엄마.m4a", ts(1, 20, 12), 22 * MIN + 5000, "done", 22 * MIN + 5000),
      rec(7, "박지은", "박지은.m4a", ts(3, 10, 0), 12 * MIN, "paused", 5 * MIN),
    ],
    queue: [1, 2, 3, 4],
    waitingPower: false,
    power: { on_ac: true, has_battery: true, battery_percent: 81 },
    settings: {
      model_path: "C:\\fake\\models\\ggml-large-v3-turbo-q5_0.bin",
      ffmpeg_path: null, language: "auto", power_only: false, notify_on_done: true, sd_folders: ["Call", "Recordings"],
    },
    modelExists: new URLSearchParams(location.search).has("ready"),
    ffmpegFound: !new URLSearchParams(location.search).has("noffmpeg"),
    models: {
      base: { size: 147951465, downloaded: false, partial: null },
      "large-v3-turbo-q5_0": { size: 574041195, downloaded: false, partial: 120000000 },
      "large-v3": { size: 3095033483, downloaded: false, partial: null },
    },
    drives: [{ path: "E:\\", label: "SDCARD" }],
    sdFiles: [
      { path: "E:\\Call\\통화 녹음 김민수_261214_143100.m4a", name: "통화 녹음 김민수_261214_143100.m4a", size: 3_100_000, modified_ms: Date.now() - 3600e3 },
      { path: "E:\\Call\\통화 녹음 010-1111-2222_261213_101500.m4a", name: "통화 녹음 010-1111-2222_261213_101500.m4a", size: 1_200_000, modified_ms: Date.now() - 86400e3 },
      { path: "E:\\Recordings\\회의.m4a", name: "회의.m4a", size: 9_800_000, modified_ms: Date.now() - 2 * 86400e3 },
    ],
    exported: [],
    calls: [],
  };
  if (db.modelExists) db.models["large-v3-turbo-q5_0"] = { size: 574041195, downloaded: true, partial: null };

  const find = (id) => db.recordings.find((r) => r.id === id);
  const queueObj = () => ({ current: db.recordings.find((r) => r.status === "running")?.id ?? null, ids: [...db.queue], waiting_power: db.waitingPower });
  const modelPath = (id) => `C:\\fake\\models\\ggml-${id}.bin`;

  // ---------- 받아쓰기 흉내: 3초마다 "조각" 하나(실제로는 5분 조각) ----------
  const SPEED = 2.1;
  let tickTimer = null;
  function progressPayload(r) {
    const left = r.duration_ms - r.progress_ms;
    const waiting = db.queue.filter((id) => id !== r.id).map(find).reduce((s, x) => s + x.duration_ms - x.progress_ms, 0);
    const nextSave = Math.min(r.duration_ms, Math.floor(r.progress_ms / (5 * MIN) + 1) * 5 * MIN);
    return {
      recording_id: r.id, done_ms: r.progress_ms, total_ms: r.duration_ms,
      speed: SPEED, speed_measured: true, eta_ms: left / SPEED, queue_eta_ms: (left + waiting) / SPEED,
      next_save_ms: nextSave, next_save_eta_ms: (nextSave - r.progress_ms) / SPEED,
    };
  }
  function startWorker() {
    clearInterval(tickTimer);
    tickTimer = setInterval(() => {
      if (db.waitingPower) return;
      let r = db.recordings.find((x) => x.status === "running");
      if (!r) {
        const next = db.queue.map(find).find((x) => x && x.status === "queued");
        if (!next) return;
        next.status = "running";
        r = next;
        emit("worker-state", { current: r.id, waiting_power: false });
        emit("recording-changed", r.id);
      }
      const step = Math.min(5 * MIN, r.duration_ms - r.progress_ms);
      const seg = { id: Date.now(), recording_id: r.id, start_ms: r.progress_ms, end_ms: r.progress_ms + step, text: `(${Math.round(r.progress_ms / MIN)}분부터) 받아쓴 글입니다.`, original_text: null, confidence: 0.8, speaker: null };
      r.progress_ms += step;
      emit("segments", { recording_id: r.id, segments: [seg] });
      if (r.progress_ms >= r.duration_ms) {
        r.status = "done";
        db.queue = db.queue.filter((id) => id !== r.id);
        emit("progress", progressPayload(r));
        emit("recording-changed", r.id);
        emit("worker-state", { current: null, waiting_power: false });
        if (!db.queue.length) emit("queue-finished", { done: 1, failed: 0 });
      } else {
        emit("progress", progressPayload(r));
      }
    }, window.__FAKE_TICK || 3000);
  }

  const segmentsFor = (id) => {
    const r = find(id);
    const out = [];
    for (let t = 0; t < r.progress_ms; t += 20000) {
      out.push({ id: id * 1000 + t / 20000, recording_id: id, start_ms: t, end_ms: t + 20000, text: `${r.contact || "상대방"}과 나눈 이야기 ${t / 20000 + 1}번째 줄입니다.`, original_text: null, confidence: 0.9, speaker: null });
    }
    return out;
  };

  // ---------- 모델 내려받기 흉내 ----------
  let dl = null;
  function downloadLoop(id) {
    const m = db.models[id];
    let received = m.partial || 0;
    const total = m.size;
    dl = { id, cancelled: false };
    const me = dl;
    (async () => {
      while (received < total) {
        await sleep(250);
        if (me.cancelled) {
          m.partial = received;
          emit("model-download", { model: id, state: "cancelled", received, total, path: modelPath(id), error: null });
          dl = null;
          return;
        }
        received = Math.min(total, received + total / 24);
        emit("model-download", { model: id, state: "downloading", received, total, path: modelPath(id), error: null });
      }
      m.downloaded = true;
      m.partial = null;
      db.settings.model_path = modelPath(id);
      db.modelExists = true;
      dl = null;
      emit("model-download", { model: id, state: "done", received, total, path: modelPath(id), error: null });
      emit("settings-changed", db.settings);
    })();
  }

  // ---------- 명령 ----------
  const commands = {
    get_status: () => ({ settings: { ...db.settings }, model_found: db.modelExists, ffmpeg_found: db.ffmpegFound, data_dir: "C:\\fake\\data", current: queueObj().current }),
    save_settings: ({ settings }) => {
      if (settings.model_path !== db.settings.model_path) db.modelExists = true; // 다른 파일을 골랐다
      db.settings = { ...settings };
      if (settings.ffmpeg_path) db.ffmpegFound = true;
    },
    add_files: ({ paths }) => ({ added: paths.length, duplicates: 0, failed: [] }),
    list_recordings: () => db.recordings.map((r) => ({ ...r })),
    get_segments: ({ recordingId }) => segmentsFor(recordingId),
    search: () => [],
    pause_current: () => {
      const r = db.recordings.find((x) => x.status === "running");
      if (r) {
        r.status = "paused";
        db.queue = db.queue.filter((id) => id !== r.id);
        emit("worker-state", { current: null, waiting_power: false });
      }
    },
    requeue: ({ recordingId }) => {
      const r = find(recordingId);
      r.status = "queued";
      r.error = null;
      if (!db.queue.includes(r.id)) db.queue.push(r.id);
    },
    get_queue: () => queueObj(),
    set_queue_order: ({ ids }) => {
      db.queue = [...ids.filter((id) => db.queue.includes(id)), ...db.queue.filter((id) => !ids.includes(id))];
      emit("queue-changed", queueObj());
      return queueObj();
    },
    prioritize: ({ recordingId }) => {
      const r = find(recordingId);
      if (r.status === "done") throw "이미 받아쓴 녹음입니다";
      if (r.status !== "running") r.status = "queued";
      const cur = queueObj().current;
      const rest = db.queue.filter((id) => id !== recordingId && id !== cur);
      db.queue = [...(cur != null ? [cur] : []), recordingId, ...rest];
      emit("queue-changed", queueObj());
      return queueObj();
    },
    power_status: () => ({ ...db.power }),
    check_setup: () => ({
      ffmpeg: db.ffmpegFound ? { found: true, path: "C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Gyan.FFmpeg\\ffmpeg.exe", version: "8.1" } : { found: false, path: null, version: null },
      model: { path: db.settings.model_path, exists: db.modelExists, size: db.modelExists ? 574041195 : null },
      power: { ...db.power },
      data_dir: "C:\\fake\\data",
    }),
    list_models: () =>
      Object.entries(db.models).map(([id, m]) => ({
        id, file_name: `ggml-${id}.bin`, url: `https://example.invalid/ggml-${id}.bin`, path: modelPath(id),
        downloaded: m.downloaded, size: m.downloaded ? m.size : null, partial: m.partial,
        downloading: dl?.id === id, selected: db.settings.model_path === modelPath(id) && m.downloaded,
      })),
    model_size: ({ model }) => db.models[model].size,
    download_model: ({ model }) => {
      if (dl) throw "이미 다른 모델을 내려받는 중입니다";
      if (window.__FAKE_DOWNLOAD_FAIL) throw "인터넷에 연결할 수 없습니다";
      downloadLoop(model);
    },
    cancel_model_download: () => {
      if (dl) dl.cancelled = true;
    },
    delete_partial_model: ({ model }) => {
      db.models[model].partial = null;
    },
    run_benchmark: async () => {
      await sleep(1500);
      return { speed: 2.4, hour_ms: 3600e3 / 2.4, sample_ms: 30000, elapsed_ms: 12500, load_ms: 900, model_path: db.settings.model_path, sample: "synthetic" };
    },
    list_removable_drives: () => [...db.drives],
    scan_sd: () => (db.drives.length ? db.sdFiles.map((f) => ({ ...f })) : []),
    import_sd_files: async ({ paths }) => {
      const out = [];
      for (const [i, path] of paths.entries()) {
        await sleep(600);
        const name = path.split("\\").pop();
        const status = i === 1 ? "duplicate" : "added";
        if (status === "added") {
          const id = Math.max(...db.recordings.map((r) => r.id)) + 1;
          db.recordings.unshift(rec(id, null, name, ts(0, 9, i), 6 * MIN, "queued"));
          db.queue.push(id);
          out.push({ path, status, recording_id: id, error: null });
        } else out.push({ path, status, recording_id: null, error: null });
        emit("sd-import-progress", { done: i + 1, total: paths.length, path });
      }
      db.sdFiles = db.sdFiles.filter((f) => !paths.includes(f.path));
      return out;
    },
    delete_sd_files: ({ paths, confirm }) => {
      if (confirm !== true) throw "확인이 필요합니다";
      return paths.map((path) => ({ path, deleted: true, error: null }));
    },
    export_file_name: ({ recordingId, format }) => find(recordingId).file_name.replace(/\.[^.]+$/, "") + (format === "srt" ? ".srt" : ".txt"),
    export_recording_to_file: ({ recordingId, format, path }) => {
      db.exported.push({ recordingId, format, path });
    },
  };

  window.__TAURI__ = {
    core: {
      invoke: async (cmd, args = {}) => {
        db.calls.push([cmd, args]);
        const fn = commands[cmd];
        if (!fn) throw `가짜 Tauri: 모르는 명령 ${cmd}`;
        await sleep(30);
        return structuredClone(await fn(args));
      },
      convertFileSrc: () => "",
    },
    event: {
      listen: async (event, handler) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return () => listeners.get(event).delete(handler);
      },
    },
    dialog: {
      open: async (opts) => (window.__FAKE_OPEN !== undefined ? window.__FAKE_OPEN : opts?.filters?.[0]?.extensions?.includes("bin") ? "D:\\models\\ggml-large-v3-turbo-q5_0.bin" : null),
      save: async (opts) => (window.__FAKE_SAVE !== undefined ? window.__FAKE_SAVE : `C:\\Users\\me\\Documents\\${opts.defaultPath}`),
    },
  };

  window.__fake = {
    db, emit, startWorker,
    unplug() {
      db.power = { on_ac: false, has_battery: true, battery_percent: 64 };
      emit("power-changed", db.power);
      if (db.settings.power_only) {
        db.waitingPower = true;
        emit("worker-state", { current: null, waiting_power: true });
      }
    },
    plug() {
      db.power = { on_ac: true, has_battery: true, battery_percent: 64 };
      db.waitingPower = false;
      emit("power-changed", db.power);
      emit("worker-state", { current: queueObj().current, waiting_power: false });
    },
    newCard() {
      emit("sd-new-recordings", { drive: db.drives[0], files: db.sdFiles });
    },
  };
  if (!new URLSearchParams(location.search).has("still")) startWorker();
})();
