# 작업·시스템 백엔드 (`redesign/jobs-api`)

2단계 UI가 쓸 명령과 이벤트. `invoke("명령", 인자)` / `listen("이벤트", e => e.payload)` 로 쓴다.
JS에서 넘기는 인자 이름은 camelCase(`recordingId`, `modelPath`), 돌려받는 값과 이벤트 필드는 snake_case다.
실패하면 `invoke`가 한국어 오류 문장으로 reject 된다. 새 권한(capabilities) 설정은 필요 없다.

## 명령

### 대기열

| 명령 | 인자 | 돌려주는 값 | 설명 |
|---|---|---|---|
| `get_queue` | 없음 | `Queue` | 처리할 순서 |
| `set_queue_order` | `{ ids: number[] }` | `Queue` | 끌어서 바꾼 순서를 저장. 빠진 녹음은 뒤에 붙는다 |
| `prioritize` | `{ recordingId }` | `Queue` | "다음에 처리". 멈춤·실패 상태면 대기로 되돌린다. 완료된 녹음은 오류 |
| `pause_current` (기존) | 없음 | 없음 | 지금 것을 멈춤 |
| `requeue` (기존) | `{ recordingId }` | 없음 | 다시 대기 |

`Queue` = `{ current: number|null, ids: number[], waiting_power: boolean }`
`ids`는 대기 중·처리 중인 녹음만 담고, 처리 중인 것이 맨 앞이다. 멈춤·실패·완료는 없다.
`set_queue_order`로 처리 중인 것을 뒤로 보내도 지금 작업은 끊지 않는다.
`list_recordings`의 순서(최근 통화부터)는 그대로이므로 작업 현황 화면은 `get_queue().ids` 순서를 쓴다.

### 전원과 설정

| 명령 | 인자 | 돌려주는 값 |
|---|---|---|
| `power_status` | 없음 | `{ on_ac: boolean, has_battery: boolean, battery_percent: number|null }` |

설정(`get_status().settings` / `save_settings`)에 더해진 필드:

| 필드 | 기본값 | 뜻 |
|---|---|---|
| `power_only` | `false` | 전원 연결 시에만 받아쓴다. 배터리면 대기, 연결되면 재개 |
| `notify_on_done` | `true` | 대기열을 다 처리하면 Windows 알림 |
| `sd_folders` | `["Call","Recordings"]` | SD에서 녹음을 찾을 폴더 이름. `Recordings/Call` 같은 경로도 된다 |

`save_settings`는 설정 전체를 덮어쓴다. **`get_status().settings`를 복사해 고친 뒤 통째로 넘긴다.**
빠뜨린 필드는 기본값으로 돌아간다.

받아쓰는 동안(속도 재기·SD 가져오기 포함)에는 절전으로 들어가지 않는다. 설정은 없다.
`power_only`로 멈추면 그 녹음은 `queued`로 돌아가고, 저장 지점(5분 조각) 뒤의 작업은 다시 한다.

### 준비 상태 (첫 실행 마법사)

| 명령 | 인자 | 돌려주는 값 |
|---|---|---|
| `check_setup` | 없음 | 아래 |

```
{ ffmpeg: { found: boolean, path: string|null, version: string|null },
  model:  { path: string, exists: boolean, size: number|null },   // 설정에 지정된 모델
  power:  PowerStatus,
  data_dir: string }
```

### 모델

`model`은 `"base"`, `"large-v3-turbo-q5_0"`, `"large-v3"` 중 하나. 받은 파일은 `<자료 폴더>/models/ggml-<model>.bin`.

| 명령 | 인자 | 돌려주는 값 | 설명 |
|---|---|---|---|
| `list_models` | 없음 | `ModelInfo[]` | |
| `model_size` | `{ model }` | `number` (바이트) | 서버 응답 헤더에서 읽는다. 오프라인이면 오류 |
| `download_model` | `{ model }` | 없음 (바로 돌아옴) | 진행은 `model-download`. 한 번에 하나. 받다 만 것이 있으면 이어받는다. 끝나면 설정의 `model_path`로 자동 지정. 이미 파일이 있으면 바로 `done` |
| `cancel_model_download` | 없음 | 없음 | 받다 만 파일은 남는다 |
| `delete_partial_model` | `{ model }` | 없음 | 받다 만 파일 지우기 |

`ModelInfo` = `{ id, file_name, url, path, downloaded, size: number|null, partial: number|null, downloading, selected }`

### 속도 재기

| 명령 | 인자 | 돌려주는 값 |
|---|---|---|
| `run_benchmark` | `{ modelPath?: string, file?: string }` | 아래. 둘 다 생략하면 설정의 모델, 자동 고른 샘플 |

```
{ speed: number,          // 실시간 대비 배수 (2.0 = 1분을 30초에)
  hour_ms: number,        // 1시간 통화 예상 시간
  sample_ms, elapsed_ms, load_ms, model_path,
  sample: "file" | "library" }
```

샘플은 `file`의 앞 30초, 없으면 최근 녹음의 앞 30초다. 둘 다 없으면 오류를 낸다(말이 아닌 소리로 재면 whisper가 끝나지 않는 일이 있어 만든 소리는 쓰지 않는다). 언어가 `auto`면 재는 동안 `ko`로 고정한다. 받아쓰는 중에는 오류를 낸다. 120초가 넘으면 저절로 멈추고 오류를 낸다. `cancel_benchmark`(인자 없음)로 멈추면 "속도 재기를 멈췄습니다." 오류로 끝난다.

### SD 카드

| 명령 | 인자 | 돌려주는 값 | 설명 |
|---|---|---|---|
| `list_removable_drives` | 없음 | `{ path: "E:\\", label }[]` | 카드가 든 이동식 드라이브 |
| `scan_sd` | `{ root?: string }` | `SdFile[]` | 아직 없는 음성 파일. `root`를 생략하면 모든 이동식 드라이브. 최근 것부터 |
| `import_sd_files` | `{ paths: string[] }` | `ImportResult[]` | 복사 → 해시 확인 → 등록 → 대기열. 진행은 `sd-import-progress` |
| `delete_sd_files` | `{ paths: string[], confirm: true }` | `DeleteResult[]` | SD에서 지우기. `confirm`이 `true`가 아니면 오류 |

- `SdFile` = `{ path, name, size, modified_ms: number|null }`
- `ImportResult` = `{ path, status: "added"|"duplicate"|"failed", recording_id: number|null, error: string|null }`
- `DeleteResult` = `{ path, deleted: boolean, error: string|null }`
- "아직 없는"은 파일 이름(과 원본이 남아 있으면 크기)으로 가른다. 이름이 달라진 같은 파일은 목록에 나오고, 가져오면 `duplicate`가 된다.
- `delete_sd_files`는 **이동식 드라이브의 음성 파일이고, 같은 내용이 PC에 남아 있을 때만** 지운다. 그 밖은 `deleted: false`.
  지우기 전에 사용자에게 개수와 "되돌릴 수 없음"을 보여 주고 확인받는다.
- 가져온 파일은 `<자료 폴더>/imports/<해시 앞 16자>/<원래 이름>`에 남는다.
- 대상 확장자: m4a mp3 wav amr aac ogg opus flac 3gp mp4 wma.

## 이벤트

| 이벤트 | 페이로드 | 언제 |
|---|---|---|
| `progress` (확장) | 아래 | 5분 조각을 시작할 때마다, 끝날 때 |
| `worker-state` | `{ current: number|null, waiting_power: boolean }` | 작업 시작·끝, 전원 대기 시작·끝 |
| `queue-changed` | `Queue` | `set_queue_order`, `prioritize` |
| `queue-finished` | `{ done: number, failed: number }` | 대기열을 다 처리함 |
| `power-changed` | `PowerStatus` | 어댑터를 꽂거나 뺌 (약 3초 안) |
| `model-download` | `{ model, state: "downloading"|"done"|"cancelled"|"failed", received, total, path, error }` | 내려받는 동안 약 0.25초마다. `total`이 0이면 아직 모름 |
| `settings-changed` | `Settings` | 모델을 다 받아 설정이 바뀜 |
| `removable-drives` | `{ path, label }[]` | 드라이브가 꽂히거나 빠짐 (약 4초 안) |
| `sd-new-recordings` | `{ drive: { path, label }, files: SdFile[] }` | 새로 꽂힌 드라이브에 새 녹음이 있음 |
| `sd-import-progress` | `{ done, total, path: string|null }` | 파일마다, 마지막에 `done == total` |
| `recording-changed`, `segments`, `worker-error` (기존) | 그대로 | |

앱이 뜰 때 이미 꽂혀 있던 카드의 `sd-new-recordings`는 화면이 듣기 전에 지나갈 수 있다.
화면을 열 때 `scan_sd()`를 한 번 부른다.

`progress` 페이로드:

```
{ recording_id, done_ms, total_ms,          // 기존
  speed: number|null,                       // 실시간 대비 배수
  speed_measured: boolean,                  // false면 지난번에 잰 값
  eta_ms: number|null,                      // 이 녹음의 남은 시간
  queue_eta_ms: number|null,                // 뒤에 기다리는 것까지 (작업 시작 때의 대기열 기준)
  next_save_ms: number,                     // 다음 저장 지점 (음성 위치)
  next_save_eta_ms: number|null }           // 그때까지 걸릴 시간
```

소식은 조각마다(빠른 PC에서도 수십 초 간격) 온다. 그 사이의 막대와 남은 시간은
`speed`로 화면에서 흘려보내면 된다. 처음 쓰는 모델은 첫 조각이 끝날 때까지 `speed`가 `null`이다.
`next_save_ms`는 말이 잘리지 않게 끊느라 실제로는 조금 앞당겨질 수 있다.

## 저장 위치

- 대기 순서와 모델별 속도: `<자료 폴더>/jobs.json` (core DB 스키마는 건드리지 않았다)

## 병합할 때

- `main.rs`는 `mod jobs;`와 `generate_handler!` 줄만 더했다. 알림 플러그인과 감시 스레드는 `Worker::spawn`에서 띄운다.
- data-api가 `pipeline::Options`, `pipeline::Event`, `Transcriber::transcribe`의 모양을 바꿨다면
  `worker.rs`의 해당 호출을 맞춰야 한다.
- core에 있으면 좋았을 것(이번에는 고치지 않음): 해시로 녹음 찾기(지금은 전체 목록을 훑는다),
  whisper 진행 콜백(조각 안의 진행률).
- `register_file`은 해시를 다시 계산하므로 SD 가져오기는 파일을 세 번 읽는다. 통화 녹음 크기에서는 문제없다.

## 확인한 것과 못 한 것

별도 식별자의 시험용 빌드에서 더미 모델(whisper.cpp `for-tests-ggml-tiny.bin`)로 확인했다:
SD 폴더 검색·가져오기·중복, 순서 바꾸기·다음에 처리, 진행·속도 이벤트, 멈춤, 대기열 완료 이벤트, 속도 재기,
로컬 서버로 내려받기·취소·이어받기, 배터리를 흉내 낸 대기·재개. 실제 Hugging Face로는 크기 읽기만 했다.

확인하지 못한 것:

- 실제 모델로 받아쓰기 속도와 실제 모델 내려받기
- 실제 SD 카드: 꽂힘 감지 이벤트, `delete_sd_files`가 지우는 경로(거절 경로만 확인)
- 실제로 어댑터를 뺐을 때, 받아쓰는 동안 절전이 막히는지
- Windows 알림이 화면에 뜨는지 (호출 오류는 없었다)
