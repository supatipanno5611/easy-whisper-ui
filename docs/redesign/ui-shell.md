# ui-shell (1단계) 결과

브랜치 `redesign/ui-shell`. 맡은 파일은 `ui/**` 와 이 문서뿐이다. Rust·설정 파일은 건드리지 않았다.

시안 A(정돈된 3단 + 하단 재생 막대)를 옮겼다. 상단 막대(검색 Ctrl K·파일 추가·설정), 왼쪽 목록(필터 칩, 날짜 묶음, 이니셜 아바타, 길이, 상태 칩, 진행률 막대), 본문(제목·메타, 고정폭 시각, 현재 행 `#FFF4D6`, 진행 행), 하단 재생 막대(파형, ±10초, 0.75~2배, 따라가기, "현재 위치로")가 들어 있다.

## 파일 구조

```
ui/
  index.html          틀. 화면마다 <section class="view" data-view="…"> 하나
  css/
    tokens.css        색·글꼴 토큰, 밝게/어둡게/시스템 테마
    base.css          바탕, 아이콘, 공용 글자 꼴
    components.css    버튼, 칩, 아바타, 상태 칩, 얇은 진행률 막대, kbd, toast
    layout.css        상단 막대, 왼쪽 목록 틀, 오른쪽 views 틀
    list.css          왼쪽 목록
    transcript.css    본문 행, 현재 행, 진행 행, "현재 위치로"
    player.css        하단 재생 막대
    settings.css      설정 창
  js/                 <script type="module" src="js/main.js"> 하나로 시작
    main.js           시작점: 화면 설정 적용 → 모듈 init → 백엔드 이벤트를 state·bus 로
    api.js            Tauri 경계. invoke·listen·convertFileSrc·dialog 를 감싸고, 명령마다 함수 하나
    bus.js            모듈 사이 이벤트(on/emit). 이벤트 이름과 payload 는 파일 머리에 적혀 있다
    state.js          상태(recordings, selectedId, segments, activeIndex, status, filter)와 동작
                      (refreshRecordings, selectRecording, refreshStatus, indexAt, setActive)
    views.js          오른쪽 화면 전환 showView(name)
    dom.js            $, el, isEditable, toast
    format.js         시각·날짜·이름·상태 글자 (clock, dayLabel, fullDate, statusText, initial, tint …)
    list.js           왼쪽 목록 + 필터 칩
    transcript.js     본문(통화 하나): 머리, 행, 진행 행, 따라가기
    player.js         하단 재생 막대와 <audio>
    waveform.js       Web Audio 로 피크 계산 + 캔버스 그리기(실패 시 단순 진행 막대)
    search.js         상단 검색창 → "search" 화면
    settings.js       설정 창(화면 설정 + 받아쓰기 설정)
    prefs.js          테마·글자 크기(localStorage "ewu.prefs")
    shortcuts.js      단축키 등록부
    notice.js         상단 알림 줄(+ 화면 오류 표시)
    files.js          파일 추가 단추, 끌어다 놓기
```

규칙: 모듈끼리는 export 한 함수와 `bus` 이벤트로만 이야기한다. `window.__TAURI__` 는 `api.js` 에서만 쓴다. 외부 CDN·빌드 도구는 없다. 글꼴은 `IBM Plex Sans KR → Pretendard → Malgun Gothic` 시스템 글꼴 스택(설치돼 있으면 쓰고, 없으면 맑은 고딕).

## 2단계가 쓸 확장 지점

| 무엇 | 어디 | 쓰는 세션 |
|---|---|---|
| 새 백엔드 명령 | `api.js` 에 함수 한 줄씩 (`export const getBookmarks = (id) => invoke("get_bookmarks", { recordingId: id })`) | 모두 |
| 행 꾸미기(북마크·메모·확신도 옅게·화자) | `transcript.registerRowDecorator((li, segment, index) => …)` — 행을 만들 때마다 불린다. 바뀐 행은 `refreshRow(index)` | ui-listen |
| 파형 위 표시(검색 위치·북마크) | `player.setMarkers([{ ms, kind, color? }])` | ui-listen |
| 재생 제어 | `player.seek(ms, { play })`, `togglePlay`, `skip(ms)`, `setRate`, `stepRate(±1)`, `currentMs`, `durationMs`, `isPlaying`, `followEnabled` | ui-listen |
| 본문 머리 단추(내보내기, 찾아 바꾸기 등) | `index.html` 의 `#detail-actions` 에 단추를 더하거나 JS 로 append | ui-listen, ui-jobs |
| 진행 행 덧말(남은 시간, 실시간 대비 속도) | `transcript.registerProgressSuffix((rec) => "남은 시간 약 6분")` | ui-jobs |
| 새 화면(작업 현황, 상대방 보관함, 읽기 화면) | `index.html` 의 `#views` 안에 `<section class="view" data-view="jobs" hidden>` 를 더하고 `views.showView("jobs")`. 바뀌면 bus `view` | ui-jobs, ui-search, ui-listen |
| 검색 결과 그리기 | `search.setResultRenderer((hits, query) => …)`, `highlighted(text, query)`, `focusSearch()`, `clearSearch()` | ui-search |
| 목록 필터 칩 | `list.js` 의 `FILTERS` 배열에 `{ key, label, test }` 를 더한다 | ui-search |
| 단축키 | `shortcuts.bind("Ctrl+F", fn, { inInputs, description })`, `unbind`, `listBindings()`(도움말용). 글자·괄호는 `event.code` 로 읽어 한글 자판에서도 같다 | 모두 (Ctrl+K 를 팔레트로 바꿀 때 `bind("Ctrl+K", openPalette, { inInputs: true })` 로 덮어쓴다) |
| 설정 창 항목(알림·전원 등) | `index.html` 의 `<dialog id="settings">` 에 `<fieldset>` 을 더하고 `settings.onSettingsOpen(status => …)`, `onSettingsSave(async draft => …)` | ui-jobs |
| 상단 막대 단추 | `#topbar-actions` | ui-jobs (작업 현황 단추 등) |
| 화면 오류·안내 | `notice.showNotice(text)`, `dom.toast(text)` | 모두 |
| CSS | 화면마다 `ui/css/<화면>.css` 를 새로 만들고 `index.html` 에 `<link>` 한 줄. 색은 `tokens.css` 변수만 쓴다(다크 모드가 따라온다) | 모두 |

bus 이벤트: `recordings`, `select`, `segments`, `segments-added`, `progress`, `status`, `active-row`, `player-time`, `player-state`, `player-loaded`, `follow`, `view`, `prefs` (payload 는 `bus.js` 머리).

## 동작 메모

- 따라가기: 재생 중 현재 행을 가운데로 옮긴다. 사용자가 휠·터치·스크롤 막대·PageUp/Down 으로 움직여 현재 행이 화면 밖으로 나가면 따라가기를 잠시 멈추고 "현재 위치로" 단추를 띄운다. 단추, 행 누르기, ↑↓ 로 다시 따라간다. "따라가기" 상자를 끄면 아예 옮기지 않는다(상태는 localStorage `ewu.follow`).
- 속도는 0.75, 1, 1.25, 1.5, 1.75, 2배. 단추는 돌아가며 바꾸고 `[` `]` 는 한 칸씩. localStorage `ewu.rate`.
- 단축키: Space 재생/멈춤, ←→ 5초, ↑↓ 이전/다음 행, `[` `]` 속도, Ctrl+K 검색창. 입력창에 포커스가 있거나 설정 창이 열려 있으면 무시한다(Ctrl+K 만 입력창에서도 동작). 검색창에서 Esc 는 검색을 접는다.
- 파형: `fetch(asset URL)` → `OfflineAudioContext(1, 1, 3000).decodeAudioData` 로 낮은 표본률로 풀어 2000칸 피크를 만들고 막대 수(폭/4px)만큼 묶어 그린다. 3시간보다 길면 만들지 않는다. 색은 들은 부분 / 받아쓰기 끝난 부분 / 아직 안 받아쓴 부분 세 가지. 실패하면 같은 세 구간의 얇은 진행 막대와 손잡이를 그린다.
- 화면 설정(테마·글자 크기)은 설정 창에서 바꾸면 바로 미리 보이고, 취소·Esc 면 되돌린다. 저장하면 localStorage `ewu.prefs`.

## 조율 세션에 넘길 것

- **CSP (병합 때 한 줄 고쳐야 함)**: 지금 `tauri.conf.json` 의 `connect-src ipc: http://ipc.localhost` 는 asset URL `fetch` 를 막는다(실제 앱 WebView2 에서 확인: "violates the following Content Security Policy directive: connect-src …"). 그대로 두면 오디오가 있는 통화를 처음 열 때 콘솔에 CSP 오류가 한 번 찍히고 단순 진행 막대로 대신한다(한 번 막히면 그 실행 동안 다시 시도하지 않는다). 파형을 쓰려면 `"csp"` 를 `default-src 'self'; media-src 'self' asset: http://asset.localhost; connect-src ipc: http://ipc.localhost asset: http://asset.localhost` 로 바꾼다. 이 파일은 ui-shell 담당이 아니라 고치지 않았다.
- 진행 행의 "남은 시간"은 jobs-api 이벤트가 생기면 `registerProgressSuffix` 로 붙인다.
- "내보내기" 단추는 시안에 있지만 명령이 없어 넣지 않았다(ui-jobs 몫). "텍스트 복사"는 클립보드로 바로 한다.

## 확인 (2026-12-14)

- `cargo test --release -p ewu-core`: 14개 통과.
- `npx @tauri-apps/cli@2 build --no-bundle`: 성공. 실행하면 창이 뜨고, WebView2 원격 디버깅(CDP)으로 보니 첫 로드에 콘솔 오류·예외가 없다. ES 모듈 로드, 글꼴 스택, "모델 파일이 없습니다" 알림, 빈 목록, Ctrl+K → 검색창 포커스, 설정 창 열기·어둡게 미리 보기·취소로 되돌리기를 실제 앱에서 확인했다.
- 실제 앱의 자료 폴더에 모델이 없어(설정의 모델 경로에 파일 없음) 받아쓰기·부호화가 돌지 않으므로, 실제 앱에서 녹음 목록·재생은 확인하지 못했다(공유 자료 폴더에 시험 파일을 넣지도 않았다). 받아쓰기 확인은 건너뛰었다.
- 대신 같은 `ui/` 를 가짜 `window.__TAURI__`(녹음 7개: 받아쓰는 중·대기·완료·실패·날짜 없음, 90초 WAV)로 브라우저에서 띄워 확인했다: 날짜 묶음(오늘·어제·12월 10일·날짜 없음), 아바타·상태 칩·진행률 막대, 필터 칩 개수, 행·현재 행, 진행 행("받아쓰는 중 · 0:56까지 완료 (62%)"), 받아쓰기 중 `segments`·`progress` 이벤트로 행이 진행 행 앞에 붙는 것, 실패 통화의 오류·"다시 시도", 대기 통화의 재생 막대 숨김, Web Audio 파형(세 가지 색), 재생·Space·↑↓·←→·[ ]·Ctrl+K, 입력창 포커스 때 단축키 무시, 따라가기와 휠 스크롤 시 "현재 위치로", 검색 결과와 강조, 테마·글자 크기 저장. 콘솔 오류 없음.
- 마지막에 고친 것(빈 목록 안내를 목록 위로 옮김)은 브라우저에서만 확인했고 앱은 다시 빌드하지 않았다.
