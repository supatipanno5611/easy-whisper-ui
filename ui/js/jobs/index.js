// ui-jobs 시작점 (main.js 에서 initJobs() 한 줄). 작업 현황·진행 덧말·설정·첫 실행 마법사·SD·내보내기.
import { initLive } from "./live.js";
import { initProgress } from "./progress.js";
import { initQueue } from "./queue.js";
import { initSd } from "./sd.js";
import { initSetup, openSetupIfNeeded } from "./setup.js";
import { initJobSettings } from "./settings.js";
import { initExport } from "./export.js";
import { initCommands } from "./commands.js";

export function initJobs() {
  initLive();
  initQueue();
  initProgress();
  initSd();
  initSetup();
  initJobSettings();
  initExport();
  initCommands();
  openSetupIfNeeded();
}
