// 시안 F: 첫 실행 마법사. 1) ffmpeg 확인 2) 모델 고르기·내려받기·이미 받은 파일 고르기 3) 속도 재기 + 언어 → 시작.
// 모델이나 ffmpeg 가 없으면 앱이 뜰 때 자동으로 띄우고, 설정 창과 알림 줄에서 다시 연다.
import { el, toast } from "../dom.js";
import * as api from "../api.js";
import { state, refreshStatus } from "../state.js";
import { onNoticeRender } from "../notice.js";
import { approx, bytes, speedText } from "./fmt.js";

const MODEL_INFO = {
  base: { label: "가볍게", desc: "오래된 노트북용. 빠르지만 고유명사를 자주 틀립니다.", name: "base", size: 142e6 },
  "large-v3-turbo-q5_0": {
    label: "권장",
    desc: "속도와 정확도의 균형. 통화 녹음에 맞습니다.",
    name: "large-v3-turbo q5",
    size: 547e6,
  },
  "large-v3": { label: "정확하게", desc: "가장 정확하지만 느리고 메모리를 많이 씁니다.", name: "large-v3", size: 3.1e9 },
};
const RECOMMENDED = "large-v3-turbo-q5_0";

let dialog = null;
let setup = null; // check_setup()
let models = []; // list_models()
let pick = RECOMMENDED;
let download = null; // 마지막 model-download 페이로드
let bench = null; // { running, result, error }
let language = "ko";
let dismissed = false; // 이번 실행에서 "나중에"를 눌렀다

const svg = (markup) => {
  const t = document.createElement("template");
  t.innerHTML = markup;
  return t.content.firstChild;
};
const CHECK = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>';
const CROSS = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

function button(text, cls, fn) {
  const b = el("button", cls ? `btn ${cls}` : "btn", text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}

const ready = () => !!(setup?.ffmpeg.found && setup?.model.exists);

async function load() {
  try {
    [setup, models] = await Promise.all([api.checkSetup(), api.listModels()]);
  } catch (err) {
    console.error("[setup] 준비 상태를 읽지 못했습니다", err);
    toast(`준비 상태를 읽지 못했습니다: ${err}`);
    return;
  }
  const selected = models.find((m) => m.selected);
  const busy = models.find((m) => m.downloading);
  if (busy) pick = busy.id;
  else if (selected) pick = selected.id;
}

// ---------- 그리기 ----------

function step(n, status, titleText, body, side) {
  const li = el("li", `setup-step ${status}`);
  const badge = el("div", "setup-badge");
  if (status === "ok") badge.append(svg(CHECK));
  else if (status === "bad") badge.append(svg(CROSS));
  else badge.textContent = String(n);
  const main = el("div", "setup-step-body");
  main.append(el("div", "setup-step-title", titleText));
  if (body) main.append(...[].concat(body));
  li.append(badge, main);
  if (side) li.append(side);
  return li;
}

function ffmpegStep() {
  const f = setup.ffmpeg;
  const change = button(f.found ? "바꾸기" : "직접 고르기", "small", pickFfmpeg);
  if (f.found) {
    const where = el("div", "mono setup-path", [f.path || "ffmpeg", f.version].filter(Boolean).join(" · "));
    const chosen = !!state.status?.settings?.ffmpeg_path;
    return step(1, "ok", chosen ? "1. ffmpeg — 지정한 파일을 씁니다" : "1. ffmpeg — 자동으로 찾았습니다", where, change);
  }
  const help = el("div", "setup-help");
  help.append(
    el("p", "", "음성 파일을 풀어 읽는 데 필요합니다. 아래 명령으로 설치하고 다시 확인하거나, ffmpeg.exe 를 직접 고르세요."),
    el("code", "mono", "winget install Gyan.FFmpeg"),
  );
  const side = el("div", "setup-side");
  side.append(button("다시 확인", "small", refresh), change);
  return step(1, "bad", "1. ffmpeg를 찾지 못했습니다", help, side);
}

function modelCard(m) {
  const info = MODEL_INFO[m.id] || { label: m.id, desc: "", name: m.id };
  const label = el("label", "model-card");
  const radio = el("input");
  radio.type = "radio";
  radio.name = "setup-model";
  radio.value = m.id;
  radio.checked = pick === m.id;
  radio.disabled = !!download && download.state === "downloading";
  radio.addEventListener("change", () => {
    pick = m.id;
    render();
  });
  const top = el("div", "model-top");
  top.append(radio, el("span", "model-label", info.label));
  if (m.downloaded) {
    const tag = el("span", "status", m.selected ? "쓰는 중" : "받음");
    tag.dataset.status = "done";
    top.append(tag);
  }
  const size = m.size ?? info.size;
  label.append(top, el("div", "model-desc", info.desc), el("div", "mono model-file", `${info.name} · ${bytes(size)}`));
  if (pick === m.id) label.classList.add("on");
  return label;
}

function downloadArea() {
  const m = models.find((x) => x.id === pick);
  const area = el("div", "model-actions");
  const left = el("div", "model-progress");
  const d = download && download.model === pick ? download : null;

  if (d && d.state === "downloading") {
    const total = d.total || m?.size || MODEL_INFO[pick]?.size || 0;
    const line = el("div", "progress-line");
    line.append(el("span", "", "내려받는 중"), el("span", "mono", `${bytes(d.received)} / ${total ? bytes(total) : "?"}`));
    const bar = el("div", "bar big");
    const fill = el("span");
    fill.style.width = total ? `${Math.min(100, (d.received / total) * 100)}%` : "0";
    bar.append(fill);
    left.append(line, bar);
    area.append(left, button("취소", "", () => api.cancelModelDownload()));
  } else if (m?.downloaded) {
    left.append(el("div", "ok-text", m.selected ? "이 모델을 씁니다." : "받아 둔 모델입니다."));
    area.append(left);
    if (!m.selected) area.append(button("이 모델 쓰기", "primary-soft", () => useModel(m.path)));
  } else {
    const parts = [];
    if (d?.state === "failed") parts.push(el("div", "error-text", `내려받지 못했습니다: ${d.error || "알 수 없는 오류"}`));
    else if (d?.state === "cancelled") parts.push(el("div", "muted", "내려받기를 취소했습니다."));
    if (m?.partial) parts.push(el("div", "muted small", `받다 만 파일 ${bytes(m.partial)} — 이어받습니다.`));
    if (!parts.length) parts.push(el("div", "muted small", "인터넷으로 한 번만 받습니다. 음성은 이 컴퓨터 밖으로 나가지 않습니다."));
    left.append(...parts);
    area.append(left, button(m?.partial ? "이어받기" : "내려받기", "primary-soft", () => startDownload(pick)));
    if (m?.partial) area.append(button("받다 만 파일 지우기", "small", () => removePartial(pick)));
  }
  area.append(button("이미 받은 파일 고르기", "", pickModelFile));
  return area;
}

function modelStep() {
  const ok = setup.model.exists;
  const group = el("div", "model-grid");
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "모델");
  for (const m of models) group.append(modelCard(m));
  const current = el(
    "div",
    "mono setup-path",
    ok ? `${setup.model.path} · ${bytes(setup.model.size)}` : `지정된 파일이 없습니다: ${setup.model.path}`,
  );
  const li = step(2, ok ? "ok" : "active", ok ? "2. 받아쓰기 모델 — 준비됐습니다" : "2. 받아쓰기 모델 고르기", [
    current,
    group,
    downloadArea(),
  ]);
  return li;
}

function benchStep() {
  const can = setup.model.exists;
  const body = [];
  if (!can) {
    body.push(el("div", "muted", "모델을 받으면 30초짜리 샘플로 이 컴퓨터에서 얼마나 빠른지 재고, 한 시간 통화가 몇 분 걸릴지 알려 드려요."));
    return step(3, "todo", "3. 속도 재 보기 (선택)", body);
  }
  let side = null;
  if (bench?.running) {
    body.push(el("div", "muted", bench.cancelling ? "멈추는 중… 지금 처리하는 부분이 끝나야 멈춰서 1분쯤 걸릴 수 있어요." : "재는 중… 1~2분 걸릴 수 있고, 2분이 넘으면 저절로 멈춥니다."));
    side = button(bench.cancelling ? "멈추는 중…" : "멈추기", "small", cancelBench);
  } else if (bench?.result) {
    const r = bench.result;
    const res = el("div", "bench-result");
    res.append(
      el("div", "bench-big", `1시간 통화 ${approx(r.hour_ms)}`),
      el("div", "muted", `${speedText(r.speed)} · ${r.sample === "file" ? "고른 파일" : "최근 녹음"}의 앞 30초로 쟀습니다`),
    );
    body.push(res);
    side = benchButtons("다시 재기", "small");
  } else {
    if (bench?.error) body.push(el("div", "error-text", `재지 못했습니다: ${bench.error}`));
    body.push(el("div", "muted", "최근 녹음(또는 고른 파일)의 앞 30초로 이 컴퓨터에서 얼마나 빠른지 재고, 한 시간 통화가 몇 분 걸릴지 알려 드려요."));
    side = benchButtons("속도 재기", "");
  }
  return step(3, bench?.result ? "ok" : "active", "3. 속도 재 보기 (선택)", body, side);
}

function render() {
  if (!dialog || !setup) return;
  const head = [
    el("div", "eyebrow", "처음 한 번만"),
    el("h2", "", "받아쓰기 준비"),
    el("p", "hint", "음성은 이 컴퓨터 밖으로 나가지 않습니다. 두 가지만 갖추면 바로 시작할 수 있어요."),
  ];
  head[1].id = "setup-title";
  const steps = el("ol", "setup-steps");
  steps.append(ffmpegStep(), modelStep(), benchStep());

  const foot = el("div", "setup-foot");
  const lang = el("label", "setup-lang", "언어 ");
  const select = el("select");
  for (const [v, t] of [
    ["ko", "한국어"],
    ["auto", "자동 감지"],
    ["en", "영어"],
  ]) {
    const o = el("option", "", t);
    o.value = v;
    select.append(o);
  }
  select.value = language;
  select.addEventListener("change", () => (language = select.value));
  lang.append(select);
  const later = button("나중에", "ghost", () => close(true));
  const start = button(ready() ? "시작" : setup.ffmpeg.found ? "모델을 받으면 시작" : "ffmpeg가 있어야 시작", "primary", finish);
  start.disabled = !ready();
  foot.append(lang, el("span", "spacer"), later, start);

  dialog.replaceChildren(...head, steps, foot);
}

// ---------- 동작 ----------

async function refresh() {
  await load();
  render();
}

async function saveSettings(patch) {
  const status = await refreshStatus();
  await api.saveSettings({ ...status.settings, ...patch });
  await refreshStatus();
}

async function pickFfmpeg() {
  const path = await api.openDialog({ title: "ffmpeg 실행 파일 선택", filters: [{ name: "ffmpeg", extensions: ["exe"] }] });
  if (!path) return;
  await saveSettings({ ffmpeg_path: path });
  await refresh();
}

async function pickModelFile() {
  const path = await api.openDialog({ title: "모델 파일 선택", filters: [{ name: "Whisper 모델", extensions: ["bin"] }] });
  if (!path) return;
  await useModel(path);
}

async function useModel(path) {
  await saveSettings({ model_path: path });
  bench = null;
  await refresh();
}

async function startDownload(id) {
  download = { model: id, state: "downloading", received: models.find((m) => m.id === id)?.partial || 0, total: 0 };
  render();
  try {
    await api.downloadModel(id);
  } catch (err) {
    download = { model: id, state: "failed", received: 0, total: 0, error: String(err) };
    render();
  }
}

async function removePartial(id) {
  try {
    await api.deletePartialModel(id);
  } catch (err) {
    toast(String(err));
  }
  await refresh();
}

function benchButtons(label, cls) {
  const wrap = el("div", "bench-actions");
  wrap.append(button(label, cls, () => runBench()), button("파일 골라 재기", "small", pickAndBench));
  return wrap;
}

async function pickAndBench() {
  const file = await api.openDialog({ title: "속도를 잴 음성 파일 선택" });
  if (file) await runBench(Array.isArray(file) ? file[0] : file);
}

async function runBench(file = null) {
  bench = { running: true };
  render();
  try {
    bench = { result: await api.runBenchmark(file ? { file } : {}) };
  } catch (err) {
    bench = { error: String(err) };
  }
  render();
}

async function cancelBench() {
  if (!bench?.running || bench.cancelling) return;
  bench.cancelling = true;
  render();
  try {
    await api.cancelBenchmark();
  } catch (err) {
    toast(String(err));
  }
}

async function finish() {
  const status = state.status || (await refreshStatus());
  if (status.settings.language !== language) await saveSettings({ language });
  close(false);
  await refreshStatus();
  toast("준비가 끝났습니다. 음성 파일을 추가하면 받아쓰기를 시작합니다.", 2600);
}

function close(later) {
  if (later) dismissed = true;
  dialog?.close();
}

function ensureDialog() {
  if (dialog) return;
  dialog = el("dialog", "setup-dialog");
  dialog.id = "setup-wizard";
  dialog.setAttribute("aria-labelledby", "setup-title");
  dialog.addEventListener("cancel", () => (dismissed = true));
  document.body.append(dialog);
}

export async function openSetup() {
  ensureDialog();
  const status = state.status || (await refreshStatus());
  language = status.settings.language || "ko";
  await load();
  render();
  if (!dialog.open) dialog.showModal();
}

/** 준비가 안 됐으면 띄운다 (앱 시작 때). */
export async function openSetupIfNeeded() {
  try {
    setup = await api.checkSetup();
  } catch (err) {
    console.warn("[setup] check_setup", err);
    return;
  }
  if (!ready() && !dismissed && !document.querySelector("dialog[open]")) await openSetup();
}

export function initSetup() {
  api.listen(api.JOB_EVENTS.modelDownload, async (event) => {
    download = event.payload;
    if (download.state === "downloading") {
      const m = models.find((x) => x.id === download.model);
      if (m) m.downloading = true;
      render();
      return;
    }
    if (download.state === "done") {
      toast("모델을 다 받았습니다");
      bench = null;
    }
    await refresh(); // done/cancelled/failed: 파일 상태를 다시 읽는다
    if (download.state === "done") await refreshStatus();
  });
  api.listen(api.JOB_EVENTS.settingsChanged, () => refreshStatus());

  // "모델 파일이 없습니다" 알림 줄 → 마법사 열기 단추가 있는 안내
  onNoticeRender((node, status) => {
    if (!status || (status.model_found && status.ffmpeg_found)) return;
    const missing = [!status.model_found && "모델 파일 없음", !status.ffmpeg_found && "ffmpeg 없음"].filter(Boolean).join(" · ");
    const rest = node.textContent
      .replace("모델 파일이 없습니다. 설정에서 모델 파일을 지정하세요.", "")
      .replace("ffmpeg를 찾을 수 없습니다. 설치하거나 설정에서 위치를 지정하세요.", "")
      .trim();
    node.replaceChildren(`받아쓰기 준비가 덜 됐습니다 (${missing}). `);
    node.append(button("준비 마법사 열기", "small", openSetup));
    if (rest) node.append(" ", rest);
  });
}
