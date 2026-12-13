# ui-listen (2단계) 결과

브랜치 `redesign/ui-listen`. 시안 B(듣기 모드)를 본문(`#view-detail`)에 얹었다. Rust는 고치지 않았다.

## 파일

자기 파일(새로 만듦):

```
ui/css/listen.css          찾기 줄, 북마크 패널, 읽기 화면, 행 꾸미기, 두 창. 색 토큰 --listen-* (밝게/어둡게)
ui/js/listen/
  index.js       initListen(): 틀 끼우기, 머리 단추, 행 꾸미기 등록, 읽기 화면, 설정 창 훅
  common.js      설정(localStorage "ewu.listen"), reloadSegments, replaceSegment, goTo, 파형 표시 합치기
  bookmarks.js   오른쪽 패널: 북마크·메모, B, 단축키 목록
  rows.js        화자 배지·확신도·고친 행 표시, 더블클릭/E 로 고치기, 원문 보기·되돌리기, 나↔상대 바꾸기
  find.js        이 통화에서 찾기(Ctrl+F), 강조, 파형 위 위치, F3/Enter 이동
  replace.js     찾아 바꾸기 창(이 통화 / 모든 통화, 미리보기 후 적용)
  dictionary.js  단어 교체 사전 창(더하기·고치기·지우기, 자동 적용, 이미 받아쓴 글에 미리보기 후 적용)
```

공용 파일에는 줄만 더했다:

| 파일 | 더한 것 |
|---|---|
| `index.html` | `<link href="css/listen.css">` 한 줄, 설정 창에 `<fieldset id="settings-listen">` 한 덩어리 |
| `js/main.js` | `import { initListen }` 한 줄, `initListen();` 한 줄 (`initShortcuts()` 뒤) |
| `js/api.js` | 끝에 `// ---- ui-listen ----` 구역: 북마크·행 수정·화자·사전·찾아 바꾸기 명령 18개 |
| `js/waveform.js` | 표시 그리는 곳에 `kind === "bookmark"` 이면 위에 작은 마름모를 그리는 10줄 (검색 위치와 가르려고) |

공용 HTML 구조는 바꾸지 않고, 실행할 때 JS 로 끼운다: `#detail-head` 뒤에 `#find-bar`, `#rows-scroll` 을 `.listen-body` 로 감싸고 옆에 `#listen-panel`, `#detail-actions` 앞쪽에 단추 넷, `<body>` 끝에 `<dialog id="listen-replace">`·`<dialog id="listen-dictionary">`. `#rows-scroll` 은 id 그대로라 transcript.js 는 바뀐 것을 모른다.

## 기능

1. **파형 위 표시**: `player.setMarkers` 로 북마크(강조색 선 + 위 마름모)와 통화 안 찾기 결과(주황 `#D08A00` 선)를 함께 넘긴다. 여러 모듈 몫은 `common.setMarkerSource(name, list)` 로 모아서 한 번에 넘긴다. 다른 통화를 열면 player 가 표시를 비우므로 `player-loaded` 때 다시 넣는다.
2. **읽기 화면**: 새 화면 대신 본문 전환 토글(머리의 "읽기 화면" 단추, `R`). `#view-detail.reading` 이면 글이 1.3배, 가운데 760px, 지금 문장은 `--listen-now`(#FFE9A8) 바탕, 지난 문장은 `--listen-past` 로 흐리게(`.row:has(~ .row.current)`). 따라가기·재생은 원래 본문 그대로라 따로 짤 것이 없다. 켜짐 여부는 저장된다.
3. **북마크와 메모**: 오른쪽 패널(머리 "북마크" 단추로 숨기기, 900px 아래에서는 겹쳐 뜸). `B` 또는 "지금 위치에 북마크" → 재생 위치(오디오가 없으면 현재 행 시작)에 달고 바로 메모 칸이 열린다(Enter 저장, Shift+Enter 줄바꿈, Esc 취소, 포커스를 잃으면 저장). 카드의 시각·메모를 누르면 그 위치로, "메모"·메모 더블클릭으로 고치기, "지우기". 북마크가 든 행은 시각 옆에 마름모. 패널 아래에 `shortcuts.listBindings()` 로 단축키 목록.
4. **행 고치기와 되돌리기**: 행 더블클릭 또는 `E`(현재 행) → 그 자리 입력칸. 재생 중이면 멈춘다. Enter 저장(`edit_segment`), Esc 취소, 포커스를 잃으면 저장, 빈 글은 거절. 고친 행(`original_text != null`)은 글 밑줄 + "고침" 꼬리표 → 누르면 원문과 "원문으로 되돌리기"(`revert_segment`). 원문과 같게 고치면 표시가 사라진다.
5. **찾아 바꾸기**: 머리 "이 통화에서 찾기"(`Ctrl+F`) → 찾기 줄(대소문자 무시 강조, "16곳 중 3", Enter/F3 다음, Shift+Enter/Shift+F3 이전, Esc 닫기). "바꾸기…"(`Ctrl+H`) → 창: 찾을 말·바꿀 말·범위(이 통화/모든 통화) → "미리보기"(`preview_replace`: 행 수·곳 수·예시 최대 50, 바뀌는 부분 `del`/`ins`) → "바꾸기 적용"(`apply_replace`). 미리 본 조건이 바뀌면 적용 단추가 다시 잠긴다. 백엔드처럼 대소문자를 가린다. 적용 뒤 구간을 다시 받아 그린다(`reloadSegments`, 현재 행 유지).
   **단어 교체 사전**: 설정 창 "단어 교체 사전 관리…" 또는 찾아 바꾸기 창의 "단어 교체 사전…" → 창: 새 항목 더하기, 목록에서 바로 고치기(칸을 떠나면 저장)·지우기, "새로 받아쓴 글에 자동으로 적용"(즉시 저장), 이미 받아쓴 글에 범위 골라 미리보기(항목별 행·곳 수) 후 적용.
6. **확신도**: `confidence < 0.5` 행은 `.low-conf`(풍선 도움말에 %). 설정 창 "확신도가 낮은 행을 옅게 표시"(기본 켬)를 끄면 `#view-detail.dim-low` 가 빠져 보통 글로 보인다. 저장은 설정 창 "저장" 때(`ewu.listen.dimLowConfidence`). 기준값은 `ewu.listen.lowConfidence`(0.5)로 두었고 화면에는 아직 없다.
7. **화자**: 행마다 시각 옆 배지("나" 강조색 / "상대" 회색). 모르는 행은 배지가 숨어 있다가 행에 마우스를 올리면 "?" 로 보인다. 배지를 누를 때마다 모름 → 나 → 상대방 → 모름(`set_segment_speaker`). 화자를 아는 행이 하나라도 있으면 머리에 "나↔상대 바꾸기"(`swap_speakers`).
8. **단축키**(`shortcuts.bind`): `B` 북마크, `E` 현재 행 고치기, `R` 읽기 화면, `Ctrl+F` 이 통화에서 찾기, `F3`/`Shift+F3` 다음/이전, `Ctrl+H` 찾아 바꾸기. Ctrl 조합과 F3 은 입력창에서도 동작한다. 창이 열려 있으면 기존 규칙대로 모두 무시된다.

bus 에 더한 이벤트(내 모듈끼리만 씀): `listen-prefs`(설정), `segment-changed`({ index, segment }).

## 조율 세션에 넘길 것

- **단축키 충돌 확인**: 글자 `B`·`E`·`R` 과 `Ctrl+F`·`Ctrl+H`·`F3` 을 썼다. ui-search 가 `Ctrl+F` 를 다른 뜻(전체 검색)으로 쓰면 병합 때 하나를 고른다. 지금은 `Ctrl+K` 가 전체 검색, `Ctrl+F` 가 통화 안 찾기다.
- **"내보내기" 단추**: 시안 B 머리에 있지만 ui-jobs 몫이라 넣지 않았다. ui-jobs 가 `#detail-actions` 에 넣으면 내 단추(찾기·읽기 화면·바꾸기·북마크)는 앞쪽(prepend)에 붙으므로 섞여도 괜찮다.
- 시안의 "빈 구간 건너뛰기"·장(章) 띠는 명령이 없어 하지 않았다.
- `api.js` 끝 구역에 다른 세션도 함수를 더한다. 이름이 겹칠 만한 것은 없어 보이지만(`listBookmarks`, `editSegment`, `previewReplace` …) 병합 때 한 번 본다.

## 확인 (2026-12-14)

- 브라우저 + 가짜 `window.__TAURI__`(ui-shell 의 mock 을 늘려 data-api 명령을 메모리로 흉내): 위 1~8 을 모두 눌러 보고 상태를 읽어 확인했다. 찾기 16곳 → Enter 로 0:22 행으로 이동·파형 위 주황 선, Ctrl+H 미리보기 16행 16곳 → 적용 → 16행 "고침" → 하나 되돌리기 → 찾기 개수 1곳으로 갱신, 더블클릭 고치기(Enter 저장·Esc 취소·입력칸 안 Space 는 재생 안 함), 화자 배지 돌리기와 통화 전체 바꾸기, B → 0:40 북마크 + 메모 저장 + 행 마름모, 읽기 화면(현재 행 #FFE9A8, 지난 행 #8A8F98, 18.2px), 설정에서 확신도 옅게 끄고 켜기, 사전 더하기·미리보기(항목별 수)·적용·고치기·지우기·자동 적용 끄기, 대기 통화에서 북마크 단추 잠김, 받아쓰는 중 `segments` 이벤트로 온 행에도 강조·확신도·화자 꾸미기, 다크 모드 창 모양. 콘솔 오류·예외 없음.
- `CARGO_TARGET_DIR=C:\rust-fast\ewu-target-listen`, `-j1` 로 `npx @tauri-apps/cli@2 build --no-bundle` 성공(처음 빌드 15분 40초). 이어서 `cargo test --release -p ewu-core`: 34개 통과.
- 실제 앱(WebView2 원격 디버깅 9341, WebView2 사용자 폴더는 따로)을 띄워 CDP 로 다시 불러와 보니 콘솔 오류·예외가 없다. 찾기 줄·북마크 패널·머리 단추·두 창·설정 fieldset 이 생기고, 설정 → "단어 교체 사전 관리…" 가 실제 `list_dictionary`·`get_dict_auto_apply` 를 불러 창을 연다(읽기만 했다).
- 실제 자료 폴더에는 녹음이 없고, 쓰지 않기로 했으므로 실제 앱에서 북마크 달기·행 고치기·바꾸기 적용은 하지 않았다. 이 동작들은 가짜 Tauri 층에서만 확인했다.
