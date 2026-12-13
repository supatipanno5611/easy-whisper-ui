# ui-search (2단계) 결과

브랜치 `redesign/ui-search`. 시안 C(검색 우선)와 D(상대방별 보관함), Ctrl+K 커맨드 팔레트, 태그 붙이기·거르기.
Rust 는 고치지 않았다. data-api 명령(`search_grouped`, `segment_context`, `contact_stats`, `filter_recordings`, 태그 명령)만 쓴다.

## 파일

```
ui/js/search/
  index.js     시작점 initSearchUi(): 아래 넷을 켜고 기본 팔레트 명령을 등록
  results.js   시안 C. 묶음 결과·위치 막대·필터 칩·맥락 미리보기·↑↓ Enter
  palette.js   Ctrl+K 팔레트와 registerCommand 훅
  contacts.js  시안 D. "contacts" 화면
  tags.js      통화 머리 태그 붙이기·떼기, 왼쪽 목록 태그 칩
  store.js     태그 캐시(bus "tags"), 낱말 강조, 떠 있는 고르기 상자
ui/css/search.css    검색 화면·팔레트·고르기 상자·태그
ui/css/contacts.css  상대방 보관함·달력
```

## 공용 파일에 더한 것 (병합 때 볼 곳)

| 파일 | 더한 것 |
|---|---|
| `index.html` | `<link>` 두 줄(search.css, contacts.css), `#topbar-actions` 맨 앞 "상대방" 단추(`#open-contacts`), `#views` 안 `<section id="view-contacts" data-view="contacts">` |
| `js/main.js` | `import { initSearchUi }` 한 줄, `initSearchUi();` 한 줄 (`initFiles()` 뒤, 곧 `initShortcuts()` 뒤여야 한다) |
| `js/api.js` | 끝의 `// ---- ui-search ----` 구역: `searchGrouped, segmentContext, contactStats, dailyCounts, filterRecordings, listTags, recordingTags, allRecordingTags, attachTag, detachTag` |
| `js/search.js` | **작은 훅** `setSearchFetcher(fn)`: 검색창이 부르는 가져오기 함수를 바꾼다(기본 `api.search`). `run()` 의 `api.search(query)` 한 줄을 `fetchHits(query)` 로 바꿨다. 이걸로 평평한 검색을 한 번 더 부르지 않고 `search_grouped` 만 부른다 |
| `js/list.js` | **작은 훅** `rerenderList()`: `FILTERS` 를 바꾼 뒤 칩·목록을 다시 그린다 |

다른 세션도 `api.js` 에 태그 함수를 더했다면 이름이 겹칠 수 있다(`listTags` 등). 같은 명령을 감싼 것이니 하나만 남기면 된다.

## 1. 검색 (시안 C)

- 검색창 입력 → `search_grouped({ query, exact, contact, from, to, tags, limit: 200 })`. 결과는 통화 카드로 묶인다: 이름(누르면 통화 열기)·날짜·길이·"n곳", **통화 안 일치 위치 막대**(눈금 = `position`, 눌러서 그 결과로), 일치 행 3개(나머지는 "n곳 더 보기").
- 낱말 검색이면 낱말마다, "정확히 일치"면 입력 전체를 `<mark>` 로 칠한다.
- **필터 칩**: 상대방(이름 찾기 + `contact_stats` 목록), 기간(전체·7·30·90일·1년 → `from`), 태그(여러 개, AND), 정확히 일치(켜고 끄기), 정렬(최신순·오래된 순·많이 나온 순, 화면에서만 정렬). 켜진 칩은 강조색에 ✕(풀기). 결과가 없고 조건이 있으면 "조건 모두 풀고 다시 찾기".
- 조건은 이번 실행 동안 남는다(검색을 접어도). 칩이 늘 보이니 무엇이 걸려 있는지 알 수 있다.
- **오른쪽 미리보기**: 고른 결과의 앞뒤 3행(`segment_context(id, 3)`), 그 행은 현재 행 색. 행을 누르면 그 행에서 통화를 연다. "여기부터 듣기"(열고 바로 재생), "통화 열기"(그 행으로만 옮김). 창 폭 1000px 미만이면 숨긴다.
- **키보드**: 검색창에서 ↑↓ = 결과 옮기기, Enter = (결과가 지금 검색어의 것이면) 고른 결과 열기. 결과를 누른 뒤에는 목록에 포커스가 가서 ↑↓·Enter 가 그대로 된다. 전역 ↑↓ 단축키를 다시 묶어 검색 화면에서는 결과를, 그 밖에서는 원래대로 이전/다음 행을 옮긴다. 결과 두 번 누르기도 열기.
- 칩 고르기 상자는 ↑↓·Enter·Esc 로 다룬다.

## 2. 커맨드 팔레트 (Ctrl+K)

- `bind("Ctrl+K", togglePalette, { inInputs: true })` 로 ui-shell 의 "검색창으로"를 덮었다. 검색창으로 가는 키는 `/` 로 옮겼다(입력 중이 아닐 때). 상단 검색창의 `Ctrl K` 표시는 ui-shell 것이라 그대로 두었다(팔레트에서 Enter 한 번이면 본문 검색으로 넘어간다).
- `<dialog>` 라 열려 있는 동안 다른 단축키는 쉰다. Esc·바깥 누르기·Ctrl+K 로 닫는다.
- 항목 순서: ① `모든 통화 본문에서 "…" 찾기`(입력이 있을 때 늘 첫 줄 → Enter 한 번이면 검색 화면), ② 통화(이름·번호·파일명·날짜: "오늘", "12월 3일", "12/3", "2026-12-03", "12-03", "오후 2:30"; 비었으면 최근 5개), ③ 상대방(→ 보관함), ④ 명령, ⑤ 단축키(묶인 키 가운데 명령이 아닌 것: 재생·5초 이동·속도 등. 고르면 그 키를 누른 것처럼 실행).
- 명령·단축키 옆에 단축키를 `<kbd>` 로 보인다(`shortcuts.listBindings()`).
- 기본 명령: 파일 추가, 설정 열기, 상대방 보관함 열기, 모든 통화 본문에서 찾기(`/`), 검색 조건 모두 풀기, 다시 받아쓰기(멈춘·실패한 통화만), 이 통화에 태그 붙이기, 받아쓴 글 복사, 작업 현황 열기(`data-view="jobs"` 화면이 있을 때만), 밝게/어둡게 바꾸기.

### 다른 세션이 명령을 더하는 법

```js
import { registerCommand } from "./search/palette.js"; // js/ 아래 모듈 기준

registerCommand({
  id: "jobs.open",              // 같은 id 면 바꿔 끼운다 (기본 "작업 현황 열기"도 이렇게 바꿀 수 있다)
  label: "작업 현황 열기",
  run: () => showView("jobs"),  // 팔레트를 닫은 뒤 불린다. async 가능
  shortcut: "Ctrl+J",           // 선택. 표시하고, 아직 아무 키에도 묶이지 않았으면 run 을 그 키에 묶는다
  when: () => true,             // 선택. false 면 목록에서 뺀다 (예: 통화를 골랐을 때만)
  keywords: "대기열 큐",         // 선택. 찾기용 낱말
  group: "명령",                // 선택. 묶음 이름
});
```

돌려받은 함수(또는 `unregisterCommand(id)`)로 뺀다. 이미 `shortcuts.bind` 로 묶은 키를 `shortcut` 에 적으면 묶음은 그대로 두고 표시만 한다(그 키는 "단축키" 묶음에 따로 나오지 않는다). `openPalette(text?)` 로 팔레트를 열 수도 있다.

**ui-jobs 에게**: 작업 현황 화면을 만들면 `registerCommand({ id: "jobs.open", … })` 로 기본 명령을 바꾸거나 그대로 두면 된다(기본 명령은 `#views > .view[data-view="jobs"]` 가 있으면 `showView("jobs")`).

## 3. 상대방별 보관함 (시안 D)

- 상단 "상대방" 단추, 팔레트("상대방 보관함 열기" 또는 상대방 이름)로 연다. `views` 의 `contacts` 화면. 왼쪽 통화 목록에서 통화를 누르면 원래 화면으로.
- 왼쪽: `상대방 n명`, 이름·번호 찾기, 사람마다 아바타·통화 수·"마지막 오늘/12월 3일". ↑↓ 로 옮긴다. 상대방 정보가 없는 통화는 data-api 대로 파일 이름으로 묶인다(머리에 그렇게 적는다).
- 오른쪽: 큰 아바타·이름·"통화 n건 · 모두 2시간 14분"·"이 사람과의 통화에서 찾기"(검색 상대방 필터를 걸고 검색창으로).
- **최근 12주 통화 달력**: 열 = 주(월~일), 칸 = 하루, 0/1/2/3건 이상 네 단계 색. 미래 칸은 비움. 칸에 마우스를 올리면 날짜·건수. 그 사람의 `filter_recordings({ contact })` 로 센다(`daily_counts` 는 상대방을 가리지 않아 쓰지 않았다).
- **통화 기록**(최신순): 날짜·시각, 첫 줄 미리보기(두 줄까지, 보일 때만 `get_segments` 로 읽는다), 태그 칩, 길이. 누르면 통화를 연다.
- 통화 목록이 바뀌면(`recordings`) 다음에 열 때 다시 받는다(보고 있으면 바로).

## 4. 태그

- 통화 머리(메타 줄 아래)에 `#태그 ✕` 칩과 "+ 태그". 누르면 입력칸: 기존 태그 자동 완성(↑↓ 고르기, Tab 채우기, Enter 붙이기, `,` 붙이고 계속, Esc 취소, 빈칸에서 Backspace 는 마지막 태그 떼기). 포커스를 잃으면 쓴 것을 붙인다.
- 왼쪽 목록 필터 칩 뒤에 많이 쓴 태그 5개를 `#계약 3` 칩으로 더한다(`FILTERS` 에 `key: "tag:이름"`). 붙이거나 떼면 바로 다시 센다. 그보다 많은 태그는 검색의 태그 칩으로 거른다.
- 태그 캐시는 `search/store.js` (`tagsOf(id)`, `tagList()`, `refreshTags()`). 바뀌면 **bus `tags`** (payload 없음) — bus.js 머리 목록에는 적지 않았다(공용 파일).

## 확인 (2026-12-14)

가짜 `window.__TAURI__`(통화 32개, 상대방 8명, 태그 5개, 8kHz WAV)로 브라우저에서 확인했다. 가짜 층과 개발 서버는 저장소에 넣지 않았다(세션 메모 폴더에 설명).

- 검색: 묶음 카드·위치 막대·강조, 상대방(한글 입력으로 찾기)·기간 30일·태그·정확히 일치 칩이 `search_grouped` 인자로 들어가는 것, ✕ 풀기, 결과 없음 → "조건 모두 풀고", 많이 나온 순 정렬, 눈금 누르기 → 펼쳐서 그 결과 고르기, ↑↓(검색창·목록 포커스 둘 다)·Enter 로 열기(그 행이 현재 행), "여기부터 듣기" → 그 시각부터 재생.
- 팔레트: Ctrl+K, 최근 통화, 이름·`12/3` 날짜 찾기, 상대방 → 보관함, "빠르게" 단축키 실행(재생 속도 1.25×), Esc.
- 보관함: 목록·달력·기록·미리보기, "이 사람과의 통화에서 찾기" → 상대방 칩이 걸린 검색.
- 태그: 자동 완성으로 붙이기, 새 태그, ✕ 떼기, 왼쪽 목록 태그 칩 개수와 거르기.
- 어둡게 테마. 콘솔 오류 없음.

실제 앱:
- `cargo test --release -p ewu-core`: 34개 통과 (target `C:\rust-fast\ewu-target-search`, `-j1`).
- `npx @tauri-apps/cli@2 build --no-bundle`: 성공. 띄워서 WebView2 원격 디버깅(포트 9342, 따로 둔 WebView2 사용자 폴더)으로 다시 불러 보니 콘솔 오류·예외가 없다. 팔레트 열기, 상대방 보관함, 검색(`search_grouped`)·태그 명령이 실제 백엔드에서 오류 없이 돌아온다.
- 실제 자료 폴더의 라이브러리가 비어 있어 빈 화면만 확인했다. 자료에 쓰는 동작(태그 붙이기 등)은 실제 앱에서 하지 않았다.
- 병합 메모: ui-listen 은 `Ctrl+F`·`Ctrl+H`·`F3`·`B`·`E`·`R` 를 쓴다. ui-search 는 `Ctrl+K`(팔레트), `/`(검색창), `↑`·`↓`(다시 묶음)만 쓰므로 겹치지 않는다.
