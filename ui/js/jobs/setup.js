// 시안 F: 첫 실행 마법사. 한 화면에 질문 하나: 1) ffmpeg 2) 모델 고르기·내려받기·이미 받은 파일 고르기 3) 속도 재기 → 시작.
// 모델이나 ffmpeg 가 없으면 앱이 뜰 때 자동으로 띄우고, 설정 창과 알림 줄에서 다시 연다.
import { el, toast } from "../dom.js";
import * as api from "../api.js";
import { state, refreshStatus } from "../state.js";
import { onNoticeRender } from "../notice.js";
import { bytes, speedText } from "./fmt.js";

const MODEL_INFO = {
  base: { label: "가볍게", desc: "오래된 노트북도 빨라요. 이름이나 지명은 자주 틀려요.", size: 142e6 },
  "large-v3-turbo-q5_0": { label: "균형", tag: "추천", desc: "통화 녹음은 대부분 이걸로 충분해요.", size: 547e6 },
  "large-v3": { label: "정확하게", desc: "가장 정확해요. 대신 느리고 메모리를 많이 써요.", size: 3.1e9 },
};
const RECOMMENDED = "large-v3-turbo-q5_0";
const LANGS = { ko: "한국어로 할게요", en: "영어로 할게요", auto: "알아서 알아낼게요" };
const LANG_OPTIONS = [
  ["ko", "한국어"],
  ["auto", "알아서 알아내기"],
  ["en", "영어"],
];
const STEPS = 3;

let dialog = null;
let setup = null; // check_setup()
let models = []; // list_models()
let pick = RECOMMENDED;
let download = null; // 마지막 model-download 페이로드
let rate = null; // { model, t0, r0 } 남은 시간 어림용
let bench = null; // { running, cancelling, result, error }
let language = "ko";
let langOpen = false;
let current = 0; // 지금 보여 주는 단계 (0..2)
let dismissed = false; // 이번 실행에서 "닫기"를 눌렀다

function button(text, cls, fn) {
  const b = el("button", cls ? `btn ${cls}` : "btn", text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}
function textButton(text, fn, cls = "") {
  const b = el("button", `setup-link ${cls}`.trim(), text);
  b.type = "button";
  b.addEventListener("click", fn);
  return b;
}

const ready = () => !!(setup?.ffmpeg.found && setup?.model.exists);
const stepDone = (i) => (i === 0 ? !!setup?.ffmpeg.found : i === 1 ? !!setup?.model.exists : !!bench?.result);
const firstUndone = () => (!setup?.ffmpeg.found ? 0 : !setup?.model.exists ? 1 : 2);
const fileName = (p) => String(p || "").split(/[\\/]/).pop();
const info = (id) => MODEL_INFO[id] || { label: id, desc: "" };
const isDownloading = () => download?.state === "downloading";

/** 4분쯤 / 1시간 20분쯤 */
function about(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min}분쯤`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}시간 ${m}분쯤` : `${h}시간쯤`;
}

async function load() {
  try {
    [setup, models] = await Promise.all([api.checkSetup(), api.listModels()]);
  } catch (err) {
    console.error("[setup] 준비 상태를 읽지 못했어요", err);
    toast(`준비 상태를 읽지 못했어요: ${err}`);
    return false;
  }
  const selected = models.find((m) => m.selected);
  const busy = models.find((m) => m.downloading);
  if (busy) pick = busy.id;
  else if (selected) pick = selected.id;
  return true;
}

/** i 단계가 막 끝났으면 다음 단계로 넘어간다. */
function advanceFrom(i) {
  if (current !== i || !stepDone(i)) return;
  current = i === 0 && setup.model.exists ? 2 : Math.min(i + 1, STEPS - 1);
}

function go(i) {
  current = Math.max(0, Math.min(STEPS - 1, i));
  langOpen = false;
  render();
}

// ---------- 그리기 ----------

/** 한 화면: 위 줄(이전·닫기) → n / 3 → 질문 → 설명 → 본문 → (빈칸) → 아래 동작들 */
function screen({ title, lead, body = [], bottom = [] }) {
  const top = el("div", "setup-top");
  const back = textButton("이전", () => go(current - 1));
  back.hidden = current === 0;
  top.append(back, el("span", "setup-spacer"), textButton("닫기", () => close(true)));

  const h = el("h2", "setup-title", title);
  h.id = "setup-title";
  const parts = [top, el("div", "setup-count", `${current + 1} / ${STEPS}`), h];
  if (lead) parts.push(el("p", "setup-lead", lead));
  const main = el("div", "setup-body");
  main.append(...body.filter(Boolean));
  const foot = el("div", "setup-foot");
  foot.append(...bottom.filter(Boolean));
  parts.push(main, el("div", "setup-fill"), foot);
  return parts;
}

function note(text, cls = "") {
  return el("p", `setup-note ${cls}`.trim(), text);
}

function langLine() {
  const p = el("p", "setup-lang");
  if (langOpen) {
    const select = el("select");
    select.setAttribute("aria-label", "말하는 언어");
    for (const [v, t] of LANG_OPTIONS) {
      const o = el("option", "", t);
      o.value = v;
      select.append(o);
    }
    select.value = language;
    select.addEventListener("change", () => {
      language = select.value;
      langOpen = false;
      saveSettings({ language }).catch((err) => toast(`언어를 바꾸지 못했어요: ${err}`));
      render();
    });
    p.append("말하는 언어 ", select);
    queueMicrotask(() => select.focus());
  } else {
    p.append(`말하는 언어는 ${LANGS[language] || LANGS.ko}. `);
    p.append(
      textButton("바꾸기", () => {
        langOpen = true;
        render();
      }),
    );
  }
  return p;
}

// 1단계: ffmpeg
function ffmpegScreen() {
  const f = setup.ffmpeg;
  if (f.found) {
    const chosen = !!state.status?.settings?.ffmpeg_path;
    return screen({
      title: chosen ? "고른 ffmpeg를 쓸게요" : "ffmpeg를 찾았어요",
      lead: "음성 파일을 읽을 때 써요. 따로 할 일은 없어요.",
      body: [note([f.path || "ffmpeg", f.version].filter(Boolean).join(" · "), "setup-path")],
      bottom: [
        button("다음", "primary setup-cta", () => go(setup.model.exists ? 2 : 1)),
        button("다른 ffmpeg 고르기", "ghost setup-alt", pickFfmpeg),
      ],
    });
  }
  const code = el("code", "setup-code", "winget install Gyan.FFmpeg");
  return screen({
    title: "ffmpeg가 필요해요",
    lead: "음성 파일을 읽으려면 있어야 해요. 아래 명령으로 설치한 뒤 다시 확인해 주세요.",
    body: [code],
    bottom: [
      button("설치했어요, 다시 확인하기", "primary setup-cta", recheckFfmpeg),
      button("ffmpeg.exe 직접 고르기", "ghost setup-alt", pickFfmpeg),
      button("모델부터 받을게요", "ghost setup-alt", () => go(1)),
    ],
  });
}

function modelRow(m) {
  const i = info(m.id);
  const label = el("label", "setup-option");
  if (pick === m.id) label.classList.add("on");
  const text = el("div", "setup-option-text");
  const name = el("div", "setup-option-name", i.label);
  if (i.tag) name.append(el("span", "setup-option-tag", i.tag));
  text.append(name);
  if (i.desc) text.append(el("div", "setup-option-desc", i.desc));
  const sizeParts = [bytes(m.size ?? i.size)];
  if (m.downloaded) sizeParts.push(m.selected ? "쓰는 중" : "받아 둠");
  const radio = el("input");
  radio.type = "radio";
  radio.name = "setup-model";
  radio.value = m.id;
  radio.checked = pick === m.id;
  radio.disabled = isDownloading();
  radio.addEventListener("change", () => {
    pick = m.id;
    render();
  });
  label.append(text, el("span", "setup-option-size", sizeParts.filter(Boolean).join(" · ")), radio);
  return label;
}

function progress(d, m) {
  const total = d.total || m?.size || info(pick).size || 0;
  const wrap = el("div", "setup-progress");
  const bar = el("div", "bar");
  const fill = el("span");
  fill.style.width = total ? `${Math.min(100, (d.received / total) * 100)}%` : "0";
  bar.append(fill);
  const got = total >= 1e9 ? (d.received / 1e9).toFixed(1) : Math.round(d.received / 1e6);
  const done = total ? `${got} / ${bytes(total)}` : bytes(d.received);
  let left = "남은 시간을 재고 있어요";
  if (rate && rate.model === d.model && total) {
    const secs = (performance.now() - rate.t0) / 1000;
    const gained = d.received - rate.r0;
    if (secs > 2 && gained > 0) {
      const ms = ((total - d.received) / (gained / secs)) * 1000;
      left = ms < 60000 ? "곧 끝나요" : `${about(ms)} 남았어요`;
    }
  }
  wrap.append(bar, el("div", "setup-progress-text", `${done} · ${left}`));
  return wrap;
}

// 2단계: 모델
function modelScreen() {
  const m = models.find((x) => x.id === pick);
  const i = info(pick);
  const d = download && download.model === pick ? download : null;
  const size = bytes(m?.size ?? i.size);
  const body = [];
  const bottom = [langLine()];

  if (d && d.state === "downloading") {
    body.push(progress(d, m));
  } else if (d?.state === "failed") {
    body.push(note(`내려받지 못했어요: ${d.error || "까닭을 알 수 없어요"}`, "error-text"));
  } else if (d?.state === "cancelled") {
    body.push(note("받기를 멈췄어요. 다시 누르면 이어서 받아요."));
  }
  if (setup.model.exists) {
    body.push(note(`지금 ${fileName(setup.model.path)} 모델을 쓰고 있어요.`));
  } else if (setup.model.path && !m?.downloaded) {
    body.push(note(`설정한 모델 파일을 못 찾았어요: ${setup.model.path}`, "setup-path"));
  }

  const group = el("div", "setup-options");
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "모델");
  for (const x of models) group.append(modelRow(x));
  body.push(group);

  if (m?.partial && !(d && d.state === "downloading")) {
    const p = note(`받다 만 파일이 ${bytes(m.partial)} 있어요. 이어서 받을게요. `);
    p.append(textButton("지우기", () => removePartial(pick)));
    body.push(p);
  }

  if (d && d.state === "downloading") {
    bottom.push(button("그만 받기", "setup-cta", () => api.cancelModelDownload()));
  } else if (m?.downloaded && m.selected && setup.model.exists) {
    bottom.push(button("다음", "primary setup-cta", () => go(2)));
  } else if (m?.downloaded) {
    bottom.push(button(`${i.label} 모델 쓰기`, "primary setup-cta", () => useModel(m.path)));
  } else {
    const verb = m?.partial ? "이어서 받기" : "받기";
    bottom.push(button(`${i.label} 모델 ${verb} (${size})`, "primary setup-cta", () => startDownload(pick)));
  }
  bottom.push(button("이미 받은 모델 파일이 있어요", "ghost setup-alt", pickModelFile));
  if (setup.model.exists && !(m?.downloaded && m.selected) && !isDownloading()) {
    bottom.push(button("지금 모델 그대로 쓸게요", "ghost setup-alt", () => go(2)));
  }

  return screen({
    title: "어떤 모델로 받아쓸까요?",
    lead: "한 번만 받으면 돼요. 녹음은 이 컴퓨터 밖으로 나가지 않아요.",
    body,
    bottom,
  });
}

/** 1시간 통화를 2시간 30분쯤 걸려 받아써요 */
function hourSentence(ms) {
  if (ms == null || !isFinite(ms)) return "속도를 쟀어요";
  if (ms < 60000) return "1시간 통화를 1분도 안 걸려 받아써요";
  return `1시간 통화를 ${about(ms)} 걸려 받아써요`;
}

// 3단계: 속도 재기 + 시작
function benchScreen() {
  if (!setup.model.exists) {
    return screen({
      title: "모델을 먼저 받아 주세요",
      lead: "모델이 있어야 속도를 재고 받아쓸 수 있어요.",
      bottom: [button("모델 고르러 가기", "primary setup-cta", () => go(1))],
    });
  }
  const bottom = [langLine()];
  const needFfmpeg = !setup.ffmpeg.found;

  if (bench?.running) {
    const stop = button(bench.cancelling ? "멈추는 중이에요" : "멈추기", "setup-cta", cancelBench);
    stop.disabled = !!bench.cancelling;
    bottom.push(stop);
    const busy = el("div", "bar setup-busy");
    busy.append(el("span"));
    return screen({
      title: bench.cancelling ? "멈추고 있어요" : "속도를 재고 있어요",
      lead: bench.cancelling
        ? "지금 처리하는 부분이 끝나야 멈춰요. 1분쯤 걸릴 수 있어요."
        : "1~2분 걸릴 수 있어요. 2분이 넘으면 알아서 멈춰요.",
      body: [busy],
      bottom,
    });
  }

  if (bench?.result) {
    const r = bench.result;
    const where =
      r.sample === "bundled"
        ? "앱에 넣어 둔 11초 음성으로 쟀어요. 통화를 받아쓰면 실제 속도로 다시 맞춰요."
        : `${r.sample === "file" ? "고른 파일" : "최근 녹음"}의 앞 30초로 쟀어요.`;
    const speed = speedText(r.speed);
    bottom.push(
      button("시작하기", "primary setup-cta", finish),
      button("다시 재기", "ghost setup-alt", () => runBench()),
      button("파일 골라 재기", "ghost setup-alt", pickAndBench),
    );
    return screen({
      title: hourSentence(r.hour_ms),
      lead: `${speed ? `${speed} 속도예요. ` : ""}${where}`,
      bottom,
    });
  }

  const body = [];
  if (bench?.error) body.push(note(`재지 못했어요: ${bench.error}`, "error-text"));
  if (needFfmpeg) body.push(note("ffmpeg가 없어서 아직 시작할 수 없어요.", "error-text"));
  if (needFfmpeg) {
    bottom.push(button("ffmpeg 찾으러 가기", "primary setup-cta", () => go(0)));
  } else {
    bottom.push(
      button("속도 재 보기", "primary setup-cta", () => runBench()),
      button("파일 골라 재기", "ghost setup-alt", pickAndBench),
      button("건너뛰고 시작할게요", "ghost setup-alt", finish),
    );
  }
  return screen({
    title: "이 컴퓨터에서 얼마나 빠른지 재 볼까요?",
    lead: "최근 녹음(없으면 앱에 넣어 둔 짧은 음성)으로 재고, 1시간 통화가 얼마나 걸릴지 알려 드려요.",
    body,
    bottom,
  });
}

function render() {
  if (!dialog || !setup) return;
  const parts = current === 0 ? ffmpegScreen() : current === 1 ? modelScreen() : benchScreen();
  dialog.replaceChildren(...parts);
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

async function recheckFfmpeg() {
  await load();
  if (!setup?.ffmpeg.found) toast("아직 못 찾았어요. 설치가 끝났는지 봐 주세요.", 2400);
  advanceFrom(0);
  render();
}

async function pickFfmpeg() {
  const path = await api.openDialog({ title: "ffmpeg 실행 파일을 골라 주세요", filters: [{ name: "ffmpeg", extensions: ["exe"] }] });
  if (!path) return;
  await saveSettings({ ffmpeg_path: path });
  await load();
  advanceFrom(0);
  render();
}

async function pickModelFile() {
  const path = await api.openDialog({ title: "모델 파일을 골라 주세요", filters: [{ name: "Whisper 모델", extensions: ["bin"] }] });
  if (!path) return;
  await useModel(path);
}

async function useModel(path) {
  await saveSettings({ model_path: path });
  bench = null;
  await load();
  if (current === 1 && setup?.model.exists) current = 2;
  render();
}

async function startDownload(id) {
  download = { model: id, state: "downloading", received: models.find((m) => m.id === id)?.partial || 0, total: 0 };
  rate = { model: id, t0: performance.now(), r0: download.received };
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

async function pickAndBench() {
  const file = await api.openDialog({ title: "속도를 잴 음성 파일을 골라 주세요" });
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
  toast("준비가 끝났어요. 음성 파일을 넣으면 바로 받아써요.", 2600);
  (await import("../tour.js")).maybeStartTour();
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
  langOpen = false;
  await load();
  current = firstUndone();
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
  // 이미 준비돼 있으면 (처음 한 번만) 둘러보기를 연다
  else if (ready()) (await import("../tour.js")).maybeStartTour();
}

export function initSetup() {
  api.listen(api.JOB_EVENTS.modelDownload, async (event) => {
    download = event.payload;
    if (download.state === "downloading") {
      if (!rate || rate.model !== download.model) rate = { model: download.model, t0: performance.now(), r0: download.received };
      const m = models.find((x) => x.id === download.model);
      if (m) m.downloading = true;
      render();
      return;
    }
    rate = null;
    if (download.state === "done") {
      toast("모델을 다 받았어요");
      bench = null;
    }
    await load(); // done/cancelled/failed: 파일 상태를 다시 읽는다
    if (download.state === "done") advanceFrom(1);
    render();
    if (download.state === "done") await refreshStatus();
  });
  api.listen(api.JOB_EVENTS.settingsChanged, () => refreshStatus());

  // "모델 파일이 없습니다" 알림 줄 → 마법사 열기 단추가 있는 안내
  onNoticeRender((node, status) => {
    if (!status || (status.model_found && status.ffmpeg_found)) return;
    const missing = !status.model_found && !status.ffmpeg_found ? "모델과 ffmpeg가" : !status.model_found ? "모델이" : "ffmpeg가";
    const rest = node.textContent
      .replace("모델 파일이 없어요. 설정에서 모델 파일을 골라 주세요.", "")
      .replace("ffmpeg를 찾지 못했어요. 설치하거나 설정에서 위치를 골라 주세요.", "")
      .trim();
    node.replaceChildren(`받아쓰려면 ${missing} 있어야 해요. `);
    node.append(button("준비하기", "small", openSetup));
    if (rest) node.append(" ", rest);
  });
}
