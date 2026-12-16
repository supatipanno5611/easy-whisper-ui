# Easy Whisper

음성 녹음을 노트북에서 받아쓰고, 찾아보고, 들으면서 읽는 Windows용 앱.
받아쓰기는 [whisper.cpp](https://github.com/ggml-org/whisper.cpp)가 기기 안에서 처리하며 음성은 밖으로 나가지 않는다.

## 지금 되는 것

- 음성 파일 추가 (버튼 또는 창에 끌어다 놓기). 형식은 ffmpeg가 읽을 수 있으면 무엇이든 된다.
- 파일 이름 규칙(이름 붙은 정규식)으로 파일 이름에서 녹음 시각과 사람 이름을 읽는다. 통화 녹음·삼성 음성 녹음 같은 흔한 형식은 기본 규칙으로 들어 있고,
  설정에서 AI에게 물어볼 질문을 복사해 받은 답으로 규칙을 더할 수 있다. 여러 규칙이 맞으면 파일 이름을 가장 빠짐없이 설명하는 규칙을 쓴다.
  맞는 규칙이 없으면 파일에 적힌 녹음 시각, 그것도 없으면 파일 수정 시각을 쓴다.
- 같은 파일은 내용 해시로 알아보고 다시 넣지 않는다.
- 한 번에 한 파일씩 백그라운드에서 받아쓴다. 5분 단위로 진행 지점을 저장하므로
  멈추거나 앱을 꺼도 그 지점부터 이어간다.
- 받아쓴 구간이 생기는 대로 화면에 나타난다. 행을 누르면 그 시각부터 재생한다.
- 녹음 내용 전체 검색. 결과를 누르면 해당 녹음의 그 행으로 간다.
- 보관용 Opus(모노 24kbps, 시간당 약 11MB) 변환.
- 녹음 폴더: 정해 둔 폴더(하위 폴더 포함)에 새 녹음이 생기면 알아서 넣는다. 원본은 건드리지 않는다.
- 받아쓴 글 폴더: 받아쓰기가 끝난 녹음을 `[mm:ss] 화자 1: …` 꼴의 텍스트 파일로 써 둔다.
- 사용법 탭과 처음 한 번 열리는 둘러보기.
- 보관함 사본: 앱을 켤 때 하루 한 번 DB를 복사해 두고 최근 5개만 남긴다.

## 준비물

1. **ffmpeg** — `winget install Gyan.FFmpeg` 로 설치하거나, `ffmpeg.exe` 를 앱 실행 파일 옆에 두거나,
   앱의 설정에서 위치를 지정한다.
2. **모델 파일** — [ggml-large-v3-turbo-q5_0.bin](https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin)
   (약 550MB)을 내려받아 앱의 설정에서 지정한다.

## 설치 파일

[Releases](https://github.com/supatipanno5611/easy-whisper-ui/releases/latest) 에서
`Easy.Whisper_x.y.z_x64-setup.exe` 를 받아 실행한다. 서명되지 않은 파일이라 Windows가 "PC 보호" 경고를 띄우면
"추가 정보 → 실행"을 누른다. 처음 켜면 ffmpeg와 모델을 준비하는 안내가 나온다.

`main` 에 올라갈 때마다 GitHub Actions도 설치 파일을 만든다 (Actions 탭 → "Windows build" → Artifacts).

새 버전을 낼 때는 `src-tauri/Cargo.toml`·`tauri.conf.json`의 버전을 올리고 `docs/releases/v<버전>.md`에 바뀐 것을 적어
`main`에 머지한 뒤, 그 커밋에 태그를 붙여 푸시한다. 그러면 "Release" 액션이 설치 파일을 빌드해 Release로 올린다.

```bash
git tag v0.1.3 && git push origin v0.1.3
```

## 직접 빌드

Rust, CMake, LLVM(libclang), Visual Studio C++ 빌드 도구, Node.js가 필요하다.

```bash
cd src-tauri
npx @tauri-apps/cli@2 build
```

GUI 없이 핵심 로직만 돌려 볼 수도 있다. 이 노트북에서 속도가 얼마나 나오는지 잴 때 쓴다.

```bash
cargo run --release -p ewu -- 모델.bin 음성파일 [언어=auto] [DB경로=ewu.db]
```

`EWU_THREADS` 환경 변수로 스레드 수를 바꿀 수 있다.

## 구성

| 위치 | 내용 |
|---|---|
| `crates/core` | ffmpeg 호출, 받아쓰기, SQLite 저장과 검색, 처리 흐름 |
| `crates/cli` | 핵심 로직을 명령줄에서 돌리는 도구 |
| `src-tauri` | Tauri 앱 (명령, 설정, 받아쓰기 스레드) |
| `ui` | 화면 (빌드 도구 없는 HTML/CSS/JS) |

앱의 자료(DB, 보관 음성, 설정)는 `%APPDATA%\com.easywhisperui.app` 에 있다. 앱을 켤 때 하루 한 번 DB 사본을 `backups\library YYYY-MM-DD.db`로 남기고 최근 5개만 둔다. 되살리려면 앱을 끄고 사본을 `library.db` 자리에 넣은 뒤 `library.db-wal`, `library.db-shm`이 있으면 지운다.

## 라이선스

[MIT](LICENSE). 함께 들어 있는 Pretendard 글꼴은 SIL OFL 1.1(`ui/fonts/OFL-Pretendard.txt`),
속도 재기용 음성 `src-tauri/assets/jfk.opus` 는 퍼블릭 도메인이다.
