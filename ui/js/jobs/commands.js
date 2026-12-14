// 커맨드 팔레트(ui-search, Ctrl+K)에 넣을 작업 명령.
// 팔레트의 registerCommand 는 ui-search 가 만들고, 병합 전이라 여기서는 모른다.
// 그래서 (1) 명령 목록을 내보내고 (2) 팔레트가 window.ewuPalette.registerCommand 나 bus "palette-ready" 로
// 등록 함수를 알려 주면 그때 넣는다. 병합 때는 main.js 에서 registerJobCommands(palette.registerCommand) 한 줄이면 된다.
import { on } from "../bus.js";
import { state } from "../state.js";
import { openJobs } from "./queue.js";
import { openSetup } from "./setup.js";
import { openFolderSettings } from "../folders.js";
import { exportSelected } from "./export.js";
import * as api from "../api.js";
import { refreshRecordings } from "../state.js";

const hasText = () => state.selectedId != null && state.segments.length > 0;

/** { id, title, keywords, run, enabled? } */
export const JOB_COMMANDS = [
  { id: "jobs.open", title: "작업 현황 열기", keywords: "대기열 큐 순서 진행", run: openJobs },
  {
    id: "jobs.pause",
    title: "지금 받아쓰기 멈추기",
    keywords: "중지 정지",
    enabled: () => state.status?.current != null || state.recordings.some((r) => r.status === "running"),
    run: async () => {
      await api.pauseCurrent();
      await refreshRecordings();
    },
  },
  { id: "jobs.folders", title: "녹음 폴더 정하기", keywords: "폴더 지켜보기 자동 가져오기 SD 카드 동기화 import", run: openFolderSettings },
  { id: "jobs.setup", title: "첫 실행 준비 열기", keywords: "모델 내려받기 ffmpeg 속도 재기 마법사", run: openSetup },
  { id: "export.txt", title: "내보내기: 텍스트 (TXT)", keywords: "저장 export", enabled: hasText, run: () => exportSelected("txt") },
  { id: "export.srt", title: "내보내기: 자막 (SRT)", keywords: "저장 export subtitle", enabled: hasText, run: () => exportSelected("srt") },
  {
    id: "export.timestamped",
    title: "내보내기: 시각 포함 텍스트",
    keywords: "저장 export 타임스탬프",
    enabled: hasText,
    run: () => exportSelected("timestamped"),
  },
];

let registered = false;
/** 팔레트 등록 함수를 받아 모든 작업 명령을 넣는다. 두 번 불러도 한 번만 넣는다. */
export function registerJobCommands(registerCommand) {
  if (registered || typeof registerCommand !== "function") return;
  registered = true;
  for (const cmd of JOB_COMMANDS) registerCommand(cmd);
}

export function initCommands() {
  registerJobCommands(window.ewuPalette?.registerCommand);
  on("palette-ready", (payload) => registerJobCommands(payload?.registerCommand));
}
