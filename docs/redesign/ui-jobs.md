# ui-jobs (2단계) 결과

브랜치 `redesign/ui-jobs` (worktree `C:\rust-fast\ewu-ui-jobs`). 시안 E(작업 현황)와 F(첫 실행 마법사), 진행 덧말, 작업 설정, SD 가져오기, 내보내기 메뉴를 넣었다. Rust 는 고치지 않았다.

## 파일

자기 파일(새로 만듦):

```
ui/js/jobs/
  index.js     initJobs(): 아래를 모두 켠다. 앱이 뜰 때 준비가 안 됐으면 마법사를 띄운다
  live.js      progress·worker-state·queue-changed·power-changed 를 모은 상태(live)와 추정(estimate):
               조각(5분) 사이를 speed 로 흘려 보내되 다음 저장 지점은 넘지 않는다. 1초마다 bus "jobs-tick"
  progress.js  registerProgressSuffix("남은 시간 약 6분 · 실시간의 2.1배"), 대기 통화는 "앞에 N개".
               왼쪽 목록의 받아쓰는 통화 막대·상태 칩 %도 추정값으로 1초마다 고친다(칩 title 에 남은 시간·속도)
  queue.js     작업 현황 화면(views "jobs")과 상단 막대 "작업" 단추(대기 개수 배지, 실패만 있으면 !)
  sd.js        SD 카드 가져오기 창, sd-new-recordings 알림 줄 + "가져오기" 단추
  setup.js     첫 실행 마법사, "모델 파일이 없습니다" 알림 줄을 마법사 단추가 있는 안내로 바꿈
  settings.js  설정 창 "작업" 묶음(onSettingsOpen / onSettingsSave)
  export.js    #detail-actions 의 "내보내기" 메뉴 (TXT / SRT / 시각 포함 텍스트)
  commands.js  커맨드 팔레트에 넣을 명령 목록과 registerJobCommands()
  fmt.js       약 6분, 실시간의 2.1배, 547 MB
ui/css/jobs.css   작업 현황, 상단 단추, 설정 묶음, 내보내기 메뉴, SD 창
ui/css/setup.css  마법사
tools/ui-fake/    브라우저 확인용 가짜 Tauri 층 (아래)
```

공용 파일(줄을 더하기만 함):

| 파일 | 더한 것 |
|---|---|
| `ui/index.html` | `<link>` 2줄(jobs.css, setup.css), `#views` 안 `<section id="view-jobs" data-view="jobs">`, 설정 창 `<fieldset id="settings-jobs">` |
| `ui/js/main.js` | `import { initJobs }` 1줄, `initJobs();` 1줄 |
| `ui/js/api.js` | 끝의 `// ---- ui-jobs ----` 구역: jobs-api 명령 함수, 내보내기 3개, `saveDialog`, `JOB_EVENTS` |
| `ui/js/notice.js` | **새 훅** `onNoticeRender(fn(node, status))`: 알림 줄을 그린 뒤 불린다. `render()` 끝에 한 줄 + 함수 하나 |
| `src-tauri/capabilities/default.json` | `"dialog:allow-save"` (내보내기 저장 대화상자). **병합 때 꼭 남길 것**, 없으면 내보내기가 권한 오류로 실패한다 |

## 한 일

1. **작업 현황(시안 E)**: 상단 막대 "작업" 단추로 열고 닫는다(`views.showView("jobs")`, 통화를 고르면 본문으로 돌아감).
   - 지금 받아쓰는 통화: 이름·시각, 진행 막대, 진행(`19:44 / 31:20`), 속도(`실시간의 2.1배`, 지난번 값이면 "(지난번)", 처음 모델이면 "재는 중"), 남은 시간, 다음 저장 지점(마우스를 올리면 그때까지 남은 시간). 멈추기, 열어 보기. 받아쓰는 것이 없으면 "곧 시작합니다 / 쉬는 중 / 전원 연결을 기다리는 중".
   - 순서: `get_queue().ids` 순서. 끌어서 바꾸면 `set_queue_order`, 키보드는 항목에 초점을 두고 Alt+↑↓. 두 번째부터 "다음에 처리"(`prioritize`). 대기 항목에 "예상 N분"(길이 ÷ 마지막 속도).
   - 멈춤 · 실패: 실패 이유(빨간 글)와 "다시 시도", 멈춤은 "이어서 하기"(둘 다 `requeue`).
   - 오늘 완료: DB 에 완료 시각이 없어서, 화면이 상태가 `done` 으로 바뀌는 것을 본 통화를 localStorage `ewu.jobs.today` 에 날짜와 함께 적는다(걸린 시간은 받아쓰기 시작을 본 때부터). **앱을 끈 동안 끝난 것은 빠진다.** 정확히 하려면 core 에 `finished_at` 열이 필요하다(아래).
   - 언제 받아쓸까: 절전 막기(늘 켜짐, 잠긴 상자), 전원 연결 시에만, 끝나면 알림. 바로 저장(`get_status().settings` 를 복사해 통째로 `save_settings`). 지금 전원 상태 한 줄.
   - 끌어다 놓는 곳: 창 전체 끌어다 놓기는 이미 `files.js` 가 받으므로 여기는 안내와 "파일 고르기", "SD 카드에서 새 녹음 가져오기" 단추, SD 상태 한 줄("SD 카드에 새 녹음 3개가 있습니다").
2. **진행 행 덧말**: `받아쓰는 중 · 20:00까지 완료 (63%) · 남은 시간 약 5분 · 실시간의 2.1배`. 조각 사이에도 1초마다 남은 시간이 줄어든다. "까지 완료"는 저장된 지점(`progress_ms`)이라 추정으로 바꾸지 않았다. 왼쪽 목록 막대와 % 는 추정값으로 흐른다.
3. **설정 창 "작업"**: 절전 막기(설명만), 전원 연결 시에만, 끝나면 알림, SD 폴더(쉼표로 나눔, `\` → `/`, 비우면 기본값 `Call, Recordings`), "첫 실행 준비 다시 열기"(설정 창을 취소하고 마법사를 연다).
4. **첫 실행 마법사(시안 F)**: 앱이 뜰 때 `check_setup` 에서 모델이나 ffmpeg 가 없으면 띄운다("나중에"·Esc 를 누르면 그 실행 동안 다시 안 띄움). 알림 줄은 "받아쓰기 준비가 덜 됐습니다 (모델 파일 없음). [준비 마법사 열기]"로 바뀐다.
   - ffmpeg: 찾았으면 경로·버전과 "바꾸기", 못 찾았으면 `winget install Gyan.FFmpeg` 안내, "다시 확인", "직접 고르기".
   - 모델 세 개(가볍게 base / 권장 large-v3-turbo q5 / 정확하게 large-v3) 고르기, 내려받기(진행률·취소), 받다 만 파일이 있으면 "이어받기"와 "받다 만 파일 지우기", 실패·취소 문구, "이미 받은 파일 고르기", 받아 둔 다른 모델은 "이 모델 쓰기".
   - 모델이 생기면 "속도 재기" → "1시간 통화 약 25분", "실시간의 2.4배", 샘플이 `synthetic` 이면 "어림값".
   - 언어 고르기(지금 설정값으로 시작) → "시작"(모델과 ffmpeg 가 다 있어야 눌림)이 언어를 저장하고 닫는다.
5. **내보내기**: 본문 머리에 "내보내기 ▾" 메뉴. 고르면 `export_file_name` 을 기본 이름으로 저장 대화상자 → `export_recording_to_file`. 취소하면 아무것도 안 함. 받아쓴 행이 없으면 단추가 꺼진다. 메뉴는 ↑↓·Esc·바깥 누르기로 다룬다.
6. **SD 가져오기**: 창에서 감지된 새 녹음(이름·날짜·크기)을 고르고(기본 모두) 가져오기 → `sd-import-progress` 로 `1 / 2` 막대 → 결과(가져옴·이미 있음·실패와 이유) → 원하면 "SD 카드에서 N개 지우기…" → 개수와 "되돌릴 수 없습니다" 확인 뒤 `delete_sd_files`. 작업 현황을 열 때와 드라이브가 바뀔 때 `scan_sd` 를 다시 부른다. `sd-new-recordings` 가 오면 알림 줄에 "SD 카드(…)에 새 녹음 N개" + "가져오기".

## 커맨드 팔레트에 넣을 명령 (ui-search 병합 때)

`ui/js/jobs/commands.js` 의 `JOB_COMMANDS` (`{ id, title, keywords, run, enabled? }`):

| id | 제목 |
|---|---|
| `jobs.open` | 작업 현황 열기 |
| `jobs.pause` | 지금 받아쓰기 멈추기 (받아쓰는 중일 때만) |
| `jobs.sd` | SD 카드에서 새 녹음 가져오기 |
| `jobs.setup` | 첫 실행 준비 열기 |
| `export.txt` / `export.srt` / `export.timestamped` | 내보내기: 텍스트 / 자막 / 시각 포함 텍스트 (받아쓴 행이 있을 때만) |

지금은 `window.ewuPalette.registerCommand` 가 있거나 bus `palette-ready`({ registerCommand })가 오면 넣는다(브라우저에서 `palette-ready` 로 확인함). ui-search 의 모양이 다르면 병합 때 `main.js` 에 `registerJobCommands(palette.registerCommand)` 한 줄을 더하면 된다(두 번 불러도 한 번만 넣는다). `enabled` 를 모르는 팔레트면 `run` 안에서 아무 일도 안 일어나는 경우가 있다(행 없는 통화 내보내기 → 서버가 빈 파일을 쓸 수 있음).

## 확인

### 브라우저 + 가짜 Tauri 층

`node tools/ui-fake/server.mjs 5193` → `http://127.0.0.1:5193/` (`?ready` 모델 있음, `?noffmpeg`, `?still` 받아쓰기 흉내 멈춤). `ui/index.html` 에 `fake-tauri.js` 를 끼워 넣어 내보낸다. 녹음 7개(받아쓰는 중·대기 3·실패·완료·멈춤), 3초마다 5분 조각을 흉내 낸 `progress`·`segments`, 모델 내려받기(0.25초마다, 취소·실패), 속도 재기(synthetic), SD 파일 3개, 저장 대화상자. 콘솔에서 `__fake.unplug()`, `plug()`, `newCard()`, `__fake.db`. 실제 모델은 받지 않았다.

확인한 것(콘솔 오류 없음):
- 마법사: 자동으로 뜸, 이어받기 → 진행률 → 다 받음 → "준비됐습니다"·"쓰는 중", 취소·실패 문구, 속도 재기 결과와 어림값, 이미 받은 파일 고르기, ffmpeg 없음 안내와 직접 고르기, 언어 저장 후 시작, 나중에, 알림 줄·설정 창에서 다시 열기
- 작업 현황: 끌기로 순서 바꾸기(`set_queue_order [1,4,2,3]`), 다음에 처리, Alt+↓ (초점 유지), 멈추기 → 멈춤 목록, 다시 시도 → 대기열 끝, 진행·속도·남은 시간·다음 저장 지점과 1초마다 흐르는 막대, 오늘 완료, 전원 설정 저장, 배터리로 바꾸면 "전원 연결을 기다리는 중", 다크 모드
- 진행 행 덧말과 왼쪽 목록 %·막대
- SD: 고르기·일부 빼기·가져오기 진행·결과(1개 가져옴 · 1개는 이미 있음)·지우기 확인, 새 카드 알림과 단추
- 내보내기: 메뉴 3개, SRT 저장 경로·토스트, 저장 취소, 행 없는 통화에서 꺼짐
- 설정 창: 값 보이기, 저장(SD 폴더 다듬기), 마법사 다시 열기
- 팔레트: `palette-ready` 로 명령 7개 등록

### 실제 앱 (2026-12-14)

- 빌드: `CARGO_TARGET_DIR=C:\rust-fast\ewu-target-jobs`, `-j1`, `src-tauri` 에서 `npx @tauri-apps/cli@2 build --no-bundle --config <{"identifier":"com.easywhisperui.uijobs-test"}>`. 처음이라 19분 51초. **식별자를 바꾼 시험용 빌드**라 자료 폴더는 `%APPDATA%\com.easywhisperui.uijobs-test` 이고, 실제 `com.easywhisperui.app` 은 건드리지 않았다.
- `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9343` + 따로 둔 `WEBVIEW2_USER_DATA_FOLDER` 로 띄우고 CDP 로 다시 읽기 → 콘솔 오류·예외 없음.
- 실제 백엔드로 확인: 빈 자료 폴더라 마법사가 자동으로 뜸, ffmpeg 확인 결과(`C:\ProgramData\chocolatey\bin\ffmpeg.exe · 8.1-essentials_build-www.gyan.dev`), 모델 세 개 목록, 알림 줄 "받아쓰기 준비가 덜 됐습니다 (모델 파일 없음). [준비 마법사 열기]", 작업 현황(쉬는 중, 전원 연결됨), SD 창(꽂힌 카드 없음), 설정 창 "작업" 묶음과 SD 폴더 값, 내보내기 단추. `dialog.save()` 를 부르면 거절되지 않고 저장 대화상자가 열린다(`dialog:allow-save` 가 들어감).
- 못 한 것: 실제 모델 내려받기·속도 재기(모델을 받지 않기로 함), 실제 녹음으로 받아쓰기 진행·끌기·내보내기 파일 쓰기(자료 폴더가 비어 있음), 실제 SD 카드. 이것들은 가짜 층에서만 확인했다.
- `cargo test --release -p ewu-core`: 34개 통과.

## 조율 세션에 넘길 것

- `capabilities/default.json` 의 `dialog:allow-save` 를 남길 것.
- `notice.js` 에 `onNoticeRender` 훅을 더했다(ui-shell.md 확장 지점 표에 한 줄 더하면 좋다).
- 팔레트 연결: 위 절.
- core 에 있으면 좋을 것: 녹음 `finished_at`(오늘 완료를 정확히), 녹음별 `started_at`(걸린 시간).
- 화면 오류 줄 관련: 알림 줄은 `showNotice` 한 개만 기억한다. SD 알림과 파일 추가 결과가 겹치면 나중 것만 남는다(기존 동작).
