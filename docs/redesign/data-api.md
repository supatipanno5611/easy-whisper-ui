# data-api: 데이터 명령 안내

브랜치 `redesign/data-api`. 2단계 UI 세션은 이 문서만 보고 명령을 쓸 수 있다.

## 부르는 법

```js
const { invoke } = window.__TAURI__.core;
const groups = await invoke("search_grouped", { query: { query: "회의실", tags: ["업무"] } });
```

- **인자 이름은 camelCase**(`recordingId`, `segmentId`, `atMs`)로 넘긴다. Tauri가 Rust의 snake_case로 바꾼다.
- **인자 안의 객체**(`filter`, `query`)와 **반환 JSON 필드는 snake_case** 다(`recording_id`, `start_ms`).
- 실패하면 Promise가 한국어 오류 문자열로 reject 된다.
- `?` 가 붙은 인자는 생략하거나 `null` 로 넘겨도 된다.
- 시각: 통화 안의 위치는 ms(정수). 날짜는 `YYYY-MM-DD`, 통화 시각은 `YYYY-MM-DD HH:MM:SS`(기기 현지 시각). `created_at`·`updated_at` 은 UTC.

## 공통 모양

**Segment** (기존 `get_segments` 도 이 모양으로 바뀜, 필드만 늘었다)

| 필드 | 형 | 뜻 |
|---|---|---|
| `id` | number | |
| `recording_id` | number | |
| `start_ms`, `end_ms` | number | |
| `text` | string | 지금 보이는 글. 고쳤으면 고친 글. 검색은 이 글 기준 |
| `original_text` | string \| null | 받아쓴 원문. **null이 아니면 "고친 행"** |
| `confidence` | number \| null | 0~1, 토큰 확률 평균(소수 셋째 자리). 이 기능 전에 받아쓴 행은 null |
| `speaker` | `"me"` \| `"other"` \| null | 스테레오 원본에서만 추정. 모르면 null |

**Recording**: 기존 `list_recordings` 와 같다 — `id, hash, source_path, file_name, contact, recorded_at, duration_ms, audio_path, status, progress_ms, language, error`.

**RecordingFilter** (비운 칸은 조건 없음)

| 필드 | 형 | 뜻 |
|---|---|---|
| `contact` | string? | 상대방. `contact` 가 없는 통화는 파일명과 맞춘다(= `contact_stats` 의 `name`) |
| `from`, `to` | string? | `YYYY-MM-DD`, 양끝 포함. 통화 시각(없으면 등록 시각)의 날짜 |
| `tags` | string[] | **모두** 붙어 있어야 한다(AND) |

## 명령

### 북마크·메모

| 명령 | 인자 | 반환 |
|---|---|---|
| `list_bookmarks` | `recordingId` | `Bookmark[]` 시각 순 |
| `add_bookmark` | `recordingId, atMs, note?` | `Bookmark` |
| `update_bookmark` | `id, atMs?, note?` (null은 그대로) | `Bookmark` |
| `delete_bookmark` | `id` | null |

`Bookmark = { id, recording_id, at_ms, note, created_at, updated_at }`

### 태그

| 명령 | 인자 | 반환 |
|---|---|---|
| `list_tags` | — | `{ name, count }[]` 많이 쓴 순 (`count` = 통화 수) |
| `recording_tags` | `recordingId` | `string[]` 이름 순 |
| `all_recording_tags` | — | `{ recording_id, tag }[]` 목록 화면에서 칩을 한 번에 그릴 때 |
| `attach_tag` | `recordingId, name` | 그 통화의 `string[]` |
| `detach_tag` | `recordingId, name` | 그 통화의 `string[]` |
| `filter_recordings` | `filter: RecordingFilter` | `Recording[]` 최근 순 |

태그 이름은 앞뒤 공백을 지우고 대소문자를 가리지 않는다(처음 쓴 표기가 남는다). 아무 통화에도 안 붙은 태그는 저절로 지워진다.

### 행 수정·화자

| 명령 | 인자 | 반환 |
|---|---|---|
| `edit_segment` | `segmentId, text` | `Segment` |
| `revert_segment` | `segmentId` | `Segment` (원문으로, `original_text` = null) |
| `set_segment_speaker` | `segmentId, speaker: "me"\|"other"\|null` | `Segment` |
| `swap_speakers` | `recordingId` | 바뀐 행 수. 통화 하나의 나/상대방을 맞바꿈 |

여러 번 고쳐도 `original_text` 는 처음 받아쓴 글로 남는다. 원문과 똑같이 고치면 `original_text` 는 null이 된다.

### 단어 교체 사전

| 명령 | 인자 | 반환 |
|---|---|---|
| `list_dictionary` | — | `{ id, wrong, right }[]` |
| `add_dict_entry` | `wrong, right` | `DictEntry`. 같은 `wrong` 이 있으면 `right` 만 바뀜 |
| `update_dict_entry` | `id, wrong, right` | `DictEntry` |
| `delete_dict_entry` | `id` | null |
| `get_dict_auto_apply` | — | bool (기본 true) |
| `set_dict_auto_apply` | `on` | null |
| `preview_dictionary` | `recordingId?` (없으면 전체) | `{ segments, items: { id, wrong, right, segments, occurrences }[] }` |
| `apply_dictionary` | `recordingId?` | 바뀐 행 수 |

- 자동 적용이 켜져 있으면 **새로 받아쓴 행**에 사전을 적용해 저장하고, 받아쓴 그대로의 글은 `original_text` 에 남긴다(그래서 `revert_segment` 로 되돌릴 수 있다).
- 긴 `wrong` 부터 바꾼다. 대소문자를 가리는 글자 그대로 바꾸기다.
- 미리보기의 맨 위 `segments` 는 하나라도 바뀌는 행 수(겹침은 한 번), 항목별 `segments`·`occurrences` 는 그 항목 때문에 바뀌는 행 수와 곳 수.

### 찾아 바꾸기

| 명령 | 인자 | 반환 |
|---|---|---|
| `preview_replace` | `find, replace, recordingId?` | `{ segments, occurrences, samples: { segment_id, recording_id, start_ms, before, after }[] }` (samples 최대 50개, 최근 통화·시각 순) |
| `apply_replace` | `find, replace, recordingId?` | 바뀐 행 수 |

대소문자를 가린다. `find` 가 비면 오류. 바꾼 행의 원문은 남는다.

### 검색

| 명령 | 인자 | 반환 |
|---|---|---|
| `search_grouped` | `query: SearchQuery` | `SearchResults` |
| `segment_context` | `segmentId, n?` (기본 2) | `Segment[]` 그 행과 앞뒤 n행씩(같은 통화), 시각 순 |

`SearchQuery = { query, exact?, contact?, from?, to?, tags?, limit? }` (RecordingFilter 필드를 그대로 펼쳐 넣는다)

- `exact: false`(기본): 띄어쓰기로 나눈 낱말이 **모두** 들어 있는 행. 순서 무관.
- `exact: true`: 입력 전체(띄어쓰기 포함)가 그대로 들어 있는 행.
- 낱말마다 3글자 이상은 FTS(trigram), 2글자 이하는 LIKE. 둘 다 부분 일치라 "회의실" 로 "회의실에서" 를 찾는다. 영문 대소문자는 가리지 않는다.
- `limit`: 최대 통화 수(기본 200). 일치 행은 최대 5000개까지 모은다.

```
SearchResults = {
  groups: [{                 // 최근 통화부터
    recording: Recording,
    match_count: number,
    matches: [{ segment: Segment, position: number /* 0~1 = start_ms / duration_ms */ }]  // 시각 순
  }],
  total_matches: number,
  truncated: boolean         // 통화 수 제한이나 5000개 제한으로 잘렸으면 true
}
```

기존 `search`(평평한 목록)도 그대로 있다.

### 집계

| 명령 | 인자 | 반환 |
|---|---|---|
| `contact_stats` | — | `{ name, is_contact, recordings, total_ms, last_at }[]` 최근에 통화한 순 |
| `daily_counts` | `from?, to?` (`YYYY-MM-DD`, 포함) | `{ date, count, total_ms }[]` 날짜 순, 통화가 있는 날만 |

`name` 은 상대방 이름(번호), 없으면 파일명(`is_contact: false`). `filter_recordings`·`search_grouped` 의 `contact` 에 그대로 넣는다.

### 내보내기

`format`: `"txt"` | `"srt"` | `"timestamped"`

| 명령 | 인자 | 반환 |
|---|---|---|
| `export_recording` | `recordingId, format` | string (클립보드 복사용) |
| `export_file_name` | `recordingId, format` | 저장 대화상자 기본 이름 (`원본이름.srt` / `.txt`) |
| `export_recording_to_file` | `recordingId, format, path` | null. UTF-8로 쓴다 |

- `txt`: 행마다 글 한 줄.
- `timestamped`: `[mm:ss] 글`, 한 시간 넘는 곳은 `[h:mm:ss] 글`.
- `srt`: SubRip 자막.
- 화자를 아는 행은 글 앞에 `나: ` / `상대방: ` 이 붙는다. 줄바꿈은 `\n`.
- 저장 경로는 `tauri-plugin-dialog` 의 `save()` 로 받는다(이미 앱에 있다).

## 저장소 변경(DB v2)

`PRAGMA user_version` 1 → 2 마이그레이션. 기존 테이블은 `ALTER TABLE ADD COLUMN` 으로만 늘려 이미 받아쓴 내용은 그대로다.

- `segments`: `original_text`, `confidence`, `speaker` 열 추가. FTS 트리거는 `text` 를 따라가므로 검색은 고친 글 기준.
- 새 테이블: `bookmarks`, `tags`, `recording_tags`, `dictionary`, `meta`(설정값: `dict_auto_apply`).

## 확신도

`transcribe.rs` 에서 세그먼트의 토큰 가운데 글자 토큰(id < EOT)의 `token_probability` 평균을 낸다. 시각·특수 토큰은 뺀다. 새로 받아쓴 행부터 들어가고 기존 행은 null이다. UI에서 "낮음" 기준은 0.5 안팎에서 시작해 보길 권한다(모델마다 분포가 다르다).

## 화자(나/상대방)

- 원본 파일이 **스테레오**면(ffmpeg가 `stereo` 라고 알려 줄 때) 조각마다 8kHz 스테레오로 한 번 더 풀어, 세그먼트 구간의 채널별 평균 에너지를 비교한다. 한쪽이 다른 쪽의 2배(약 3dB) 이상이면 그쪽 화자, 아니면 null.
- **왼쪽 = 나** 로 가정한다. 녹음 앱마다 다를 수 있어 통화 단위로 `swap_speakers`, 행 단위로 `set_segment_speaker` 를 둔다.
- 두 채널이 같은 파일(모노를 복사한 스테레오), 모노 파일, 원본이 지워져 보관용 Opus(모노)에서 받아쓰는 경우는 모두 null이다.
- 스테레오 분리 디코딩이 실패해도 받아쓰기는 그대로 진행한다(화자만 null).
- 실제 통화 녹음 파일로는 확인하지 못했다. 단위 테스트는 합성 신호로만 했다.

## 그 밖

- 핵심 로직은 `crates/core/src/db/{notes,edit,find,stats}.rs`, `export.rs`, `speaker.rs`. 명령은 `src-tauri/src/data.rs`.
- `pipeline::Options` 는 바꾸지 않았다(jobs-api의 `worker.rs` 와 충돌하지 않게). 사전 자동 적용 여부는 DB `meta` 에서 읽는다.
- `Db::append_segments`(튜플)는 그대로 있고, 확신도·화자를 함께 넣는 `append_new_segments` 가 새로 생겼다.
