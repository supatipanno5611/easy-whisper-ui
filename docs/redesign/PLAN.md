# Easy Whisper 화면 개편 계획

시안 캔버스: https://claude.ai/artifact/PJmjCikUkQqQfuvnnsZa77
(A 정돈된 3단, B 듣기 모드, C 검색 우선, D 상대방별 보관함, E 작업 현황, F 첫 실행 준비)

이 파일은 조율 세션이 쓰고 고친다. 하위 세션은 읽기만 하고, 자기 브랜치에서 끝낸 결과는 브랜치의 `docs/redesign/<세션이름>.md`에 남긴다.

## 공통 규칙

- 저장소: `C:\rust-fast\easy-whisper-ui` (기본 브랜치 `main`). 이 폴더의 `main`에서는 직접 일하지 않는다.
- 각 세션은 앱이 만들어 준 자기 worktree(`main` 에서 갈라진 브랜치)에서만 일한다. 혹시 worktree 없이 이 폴더에서 열렸다면 `git worktree add C:\rust-fast\ewu-<이름> -b redesign/<이름> main` 으로 만들고 거기로 옮겨 일한다. 커밋은 자기 브랜치에만 하고 push·PR·`main` 병합은 하지 않는다(병합은 조율 세션이 한다).
- 이 계획서는 `main` 에 커밋되어 있지 않을 수 있다. 늘 `C:\rust-fast\easy-whisper-ui\docs\redesign\PLAN.md` 절대 경로로 읽는다.
- 이 노트북은 메모리가 빠듯하다(16GB, 여유 4GB 안팎). 빌드는 반드시 한 번에 하나씩:
  - `CARGO_BUILD_JOBS=1`, `CMAKE_BUILD_PARALLEL_LEVEL=1`
  - `CARGO_TARGET_DIR=C:\rust-fast\ewu-target` (세션끼리 공유. cargo가 잠금으로 순서를 맞춘다)
  - PATH에 `C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin` 와 `C:\Program Files\LLVM\bin`, `LIBCLANG_PATH=C:\Program Files\LLVM\bin`
  - 앱 빌드: `src-tauri` 에서 `npx --yes @tauri-apps/cli@2 build --no-bundle` (설치 파일 묶기는 생략)
- 확인: `cargo test --release -p ewu-core` 가 통과하고, 앱이 뜨고 바뀐 화면이 동작해야 끝.
- UI는 빌드 도구 없는 HTML/CSS/JS를 유지한다. 외부 CDN 금지(오프라인 앱).
- 글꼴·색은 시안을 따른다: 본문 IBM Plex Sans KR(없으면 Pretendard → Malgun Gothic), 숫자·시각은 고정폭, 강조색 `#2F55D4`, 현재 행 `#FFF4D6`, 검색 강조 `#FFE29A`, 다크 모드 유지.
- Tauri 명령은 새 파일(모듈)에 두고 `main.rs` 에는 `mod` 와 `generate_handler!` 등록 줄만 더한다(병합 충돌을 줄이려고).

## 순서

### 1단계 (병렬 3개)
| 세션 | 브랜치 | 맡는 파일 | 내용 |
|---|---|---|---|
| ui-shell | `redesign/ui-shell` | `ui/**` 만 | 시안 A. `app.js` 를 ES 모듈로 쪼갬(아래 2단계가 나눠 맡을 수 있게), 날짜별 목록·상태 칩·진행률 막대, 하단 재생 막대(파형·10초 이동·속도 0.75~2배·따라가기 끄기/“현재 위치로”), 재생 단축키, 다크 모드 수동 전환·글자 크기. 지금 있는 명령만 쓴다. |
| data-api | `redesign/data-api` | `crates/core/**`, `src-tauri/src/data.rs`(새 파일), `main.rs` 등록 줄 | DB·명령: 북마크와 메모, 태그, 행 텍스트 수정(원문 보존), 단어 교체 사전과 찾아 바꾸기, 검색 필터(상대방·기간·정확히 일치·통화 묶음 결과), 상대방별 집계, 세그먼트 확신도 저장(whisper 토큰 확률), 내보내기(TXT/SRT/시각 포함), 스테레오면 채널로 화자(나/상대방) 나누기(되면). |
| jobs-api | `redesign/jobs-api` | `src-tauri/src/worker.rs`, `settings.rs`, `src-tauri/src/jobs.rs`(새 파일), `src-tauri/Cargo.toml`, `capabilities/`, `main.rs` 등록 줄 | 작업: 순서 바꾸기·우선 처리, 속도(실시간 대비)·남은 시간 이벤트, 절전 막기, 전원 연결 시에만, 끝나면 Windows 알림, 모델 내려받기(진행률)와 속도 재기, ffmpeg 자동 확인 결과, SD 카드 새 녹음 감지·가져오기. |

### 1단계 결과 (2026-12-14, `main` 에 병합 완료)
`ui-shell`, `data-api`, `jobs-api` 세 브랜치를 모두 `main` 에 합쳤다. CSP의 connect-src에 asset을 더했다. 테스트 34+1개가 통과하고, 앱이 시안 A 모습으로 뜬다.
명령·이벤트·확장 지점은 `docs/redesign/ui-shell.md`, `data-api.md`, `jobs-api.md` 에 있다.

### 2단계 (병렬 3개, `main` 에서 갈라짐)
| 세션 | 브랜치 | 새로 만드는 파일(자기 것) | 내용 |
|---|---|---|---|
| ui-listen | `redesign/ui-listen` | `ui/js/listen/*.js`, `ui/css/listen.css` | 시안 B: 파형 위 검색·북마크 표시, 큰 글씨 읽기 화면, 북마크·메모, 행 수정과 되돌리기, 찾아 바꾸기와 단어 교체 사전, 확신도 낮은 곳 옅게, 화자 표시와 바꾸기 |
| ui-search | `redesign/ui-search` | `ui/js/search/*.js`, `ui/css/search.css`, `ui/css/contacts.css` | 시안 C·D: 묶음 검색 결과, 필터 칩(상대방·기간·태그·정확히 일치), 맥락 미리보기와 "여기부터 듣기", Ctrl+K 커맨드 팔레트, 상대방별 보관함, 통화 달력, 태그 붙이기와 거르기 |
| ui-jobs | `redesign/ui-jobs` | `ui/js/jobs/*.js`, `ui/css/jobs.css`, `ui/css/setup.css` | 시안 E·F: 작업 현황 화면(순서 끌기, 다음에 처리, 속도·남은 시간, 실패 이유와 다시 시도), 진행 행에 남은 시간, 전원·알림 설정, 첫 실행 마법사(준비 상태, 모델 고르기·내려받기, 속도 재기), SD 카드 가져오기, 내보내기 메뉴(TXT/SRT/시각 포함) |

2단계 공통 규칙:
- 새 기능은 자기 폴더의 새 파일에 둔다. 공용 파일(`index.html`, `js/main.js`, `js/api.js`, `js/list.js`, `js/search.js`, `js/transcript.js`, `js/player.js`, `js/settings.js`, `css/tokens.css`)은 **줄을 더하는 것만** 한다: `<link>`·`<section>`·`<fieldset>` 한 덩어리, `import`·`init…()` 한 줄, `api.js` 끝의 자기 구역(`// ---- ui-<이름> ----`) 아래 함수. 공용 확장 지점(ui-shell.md 표)이 모자라면 작은 훅만 더하고 문서에 적는다. 병합 때 줄 단위 충돌은 조율 세션이 정리한다.
- 빌드 산출물: 각자 자기 target을 쓴다(`CARGO_TARGET_DIR=C:\rust-fast\ewu-target-<이름>`). 공유 target은 다른 worktree의 결과가 최신으로 보이는 문제가 있었다. 처음 한 번은 오래 걸리지만 `-j1` 은 그대로 지킨다. 동시에 둘 이상 빌드가 돌면 메모리가 모자랄 수 있으니, 다른 세션의 cargo가 돌고 있으면(작업 관리자나 `Get-Process cargo,rustc,cl`) 끝날 때까지 기다린다.
- UI는 Rust를 고치지 않으므로 대부분 브라우저 + 가짜 `window.__TAURI__`(ui-shell이 쓴 방식)로 확인하고, 마지막에 앱을 한 번 빌드해 실제 창에서 콘솔 오류가 없는지 본다.
- 실제 사용자 자료 폴더 `%APPDATA%\com.easywhisperui.app` 에 쓰지 않는다. 자료가 필요한 시험은 가짜 Tauri 층에서 한다. WebView2 원격 디버깅 포트는 세션마다 다르게 쓴다(listen 9341, search 9342, jobs 9343).

### 3단계
조율 세션이 병합하고 전체 빌드·실행 점검.
