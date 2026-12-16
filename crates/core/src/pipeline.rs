//! 파일 등록과 받아쓰기 흐름.
//!
//! 긴 통화(4시간 이상)도 메모리를 조금만 쓰고, 중간에 꺼져도 이어갈 수 있도록
//! 음성을 5분 조각으로 나눠 처리하고 조각마다 진행 지점을 DB에 남긴다.

use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::audio;
use crate::db::{Db, NewRecording, NewSegment, Segment};
use crate::error::{Error, Result};
use crate::filename;
use crate::speaker;
use crate::transcribe::{RawSegment, Transcriber};

/// 한 번에 받아쓰는 조각 길이.
pub const CHUNK_MS: i64 = 5 * 60 * 1000;
/// 조각 끝에서 이만큼 안쪽까지 닿은 구간은 "말이 잘렸을 수 있다"고 본다.
const EDGE_MS: i64 = 1000;
/// 조각 하나에서 최소한 이만큼은 전진한다 (제자리 반복 방지).
const MIN_ADVANCE_MS: i64 = 30 * 1000;

#[derive(Debug, Clone)]
pub enum Event {
    /// 보관용 Opus 변환 시작
    Encoding,
    /// 새로 받아쓴 구간들 (DB에 저장된 뒤에 온다)
    Segments(Vec<Segment>),
    Progress { done_ms: i64, total_ms: i64 },
}

pub fn hash_file(path: &Path) -> Result<String> {
    let mut hasher = blake3::Hasher::new();
    std::io::copy(&mut File::open(path)?, &mut hasher)?;
    Ok(hasher.finalize().to_hex().to_string())
}

/// 파일을 DB에 등록한다. 같은 내용의 파일이 이미 있으면 그 id를 돌려준다.
///
/// 녹음 시각은 파일 이름 규칙 → 파일 안에 적힌 녹음 시각 → 파일을 고친 시각 순으로 정한다.
pub fn register_file(
    db: &Db,
    ffmpeg: &Path,
    path: &Path,
    rules: &filename::RuleSet,
) -> Result<(i64, bool)> {
    let hash = hash_file(path)?;
    let probe = audio::probe(ffmpeg, path)?;
    let duration_ms = probe.duration_ms;
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let parsed = rules.parse(&file_name);
    let recorded_at = parsed
        .recorded_at
        .or(probe.created)
        .or_else(|| file_modified(path));
    db.add_recording(&NewRecording {
        hash,
        source_path: path.to_string_lossy().into_owned(),
        file_name,
        contact: parsed.contact,
        recorded_at: recorded_at.map(|t| t.format("%Y-%m-%d %H:%M:%S").to_string()),
        duration_ms,
    })
}

pub fn file_modified(path: &Path) -> Option<chrono::NaiveDateTime> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(chrono::DateTime::<chrono::Local>::from(modified).naive_local())
}

/// 조각 하나의 결과에서 무엇을 남기고 다음 조각을 어디서 시작할지 정한다.
///
/// 조각 끝에 걸친 마지막 구간은 말이 중간에 잘렸을 수 있으므로 버리고,
/// 다음 조각을 그 구간의 시작 지점에서 다시 시작한다.
/// 돌려주는 구간의 시각은 파일 전체 기준이다.
fn settle_chunk(
    chunk_start: i64,
    chunk_len: i64,
    is_last: bool,
    mut segments: Vec<RawSegment>,
) -> (Vec<RawSegment>, i64) {
    let mut next = chunk_start + chunk_len;
    if !is_last {
        if let Some(last) = segments.last() {
            if last.end_ms >= chunk_len - EDGE_MS && last.start_ms >= MIN_ADVANCE_MS {
                next = chunk_start + last.start_ms;
                segments.pop();
            }
        }
    }
    for s in &mut segments {
        s.start_ms = (s.start_ms + chunk_start).min(next);
        s.end_ms = (s.end_ms + chunk_start).min(next);
    }
    (segments, next)
}

pub struct Options {
    pub ffmpeg: PathBuf,
    /// 보관용 Opus를 둘 폴더. None이면 변환하지 않는다.
    pub archive_dir: Option<PathBuf>,
    /// "auto"면 첫 조각에서 감지한 언어를 파일 끝까지 쓴다.
    pub language: String,
}

/// 등록된 녹음을 끝까지(또는 취소될 때까지) 받아쓴다. 이전에 중단된 지점부터 이어간다.
pub fn process(
    db: &mut Db,
    transcriber: &Transcriber,
    recording_id: i64,
    opts: &Options,
    cancel: &Arc<AtomicBool>,
    on_event: &mut dyn FnMut(Event),
) -> Result<()> {
    db.set_status(recording_id, "running", None)?;
    match run(db, transcriber, recording_id, opts, cancel, on_event) {
        Ok(()) => db.set_status(recording_id, "done", None),
        Err(Error::Cancelled) => {
            // 진행 지점은 남아 있다. 다시 대기 상태로 돌리면 이어서 한다.
            db.set_status(recording_id, "paused", None)?;
            Err(Error::Cancelled)
        }
        Err(e) => {
            db.set_status(recording_id, "failed", Some(&e.to_string()))?;
            Err(e)
        }
    }
}

fn run(
    db: &mut Db,
    transcriber: &Transcriber,
    recording_id: i64,
    opts: &Options,
    cancel: &Arc<AtomicBool>,
    on_event: &mut dyn FnMut(Event),
) -> Result<()> {
    let rec = db.recording(recording_id)?;
    let source = PathBuf::from(&rec.source_path);
    let archived = rec.audio_path.as_ref().map(PathBuf::from);

    // 원본이 남아 있으면 원본에서, 없으면 보관본에서 읽는다.
    let input = if source.is_file() {
        source
    } else {
        match &archived {
            Some(p) if p.is_file() => p.clone(),
            _ => return Err(Error::Io(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                format!("음성 파일이 없습니다: {}", rec.source_path),
            ))),
        }
    };

    if let (Some(dir), None) = (&opts.archive_dir, &archived) {
        on_event(Event::Encoding);
        std::fs::create_dir_all(dir)?;
        let out = dir.join(format!("{}.opus", &rec.hash[..16]));
        audio::encode_opus(&opts.ffmpeg, &input, &out)?;
        db.set_audio_path(recording_id, &out.to_string_lossy())?;
    }

    let mut language = match (&rec.language, opts.language.as_str()) {
        (Some(detected), "auto") => detected.clone(),
        (_, wanted) => wanted.to_string(),
    };
    let chunk_samples = (CHUNK_MS * audio::SAMPLE_RATE as i64 / 1000) as usize;
    let mut start = rec.progress_ms;
    // 스테레오 원본이면 채널 에너지로 화자를 추정한다. 알아내지 못해도 받아쓰기는 계속한다.
    let stereo = matches!(audio::probe_channels(&opts.ffmpeg, &input), Ok(Some(2)));

    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(Error::Cancelled);
        }
        on_event(Event::Progress {
            done_ms: start.min(rec.duration_ms),
            total_ms: rec.duration_ms,
        });
        let samples = audio::decode_chunk(&opts.ffmpeg, &input, start, CHUNK_MS)?;
        if samples.is_empty() {
            break;
        }
        let is_last = samples.len() < chunk_samples;
        let chunk_len = samples.len() as i64 * 1000 / audio::SAMPLE_RATE as i64;

        let (raw, detected) = transcriber.transcribe(&samples, &language, cancel)?;
        if language == "auto" && !raw.is_empty() {
            language = detected;
            db.set_language(recording_id, &language)?;
        }

        let (kept, next) = settle_chunk(start, chunk_len, is_last, raw);
        let channels = if stereo && !kept.is_empty() {
            audio::decode_chunk_stereo(&opts.ffmpeg, &input, start, chunk_len).ok()
        } else {
            None
        };
        let rows: Vec<NewSegment> = kept
            .into_iter()
            .map(|s| NewSegment {
                speaker: channels.as_ref().and_then(|(l, r)| {
                    speaker::speaker_for(
                        l,
                        r,
                        audio::STEREO_RATE,
                        s.start_ms - start,
                        s.end_ms - start,
                    )
                    .map(String::from)
                }),
                confidence: s.confidence.map(|c| (c as f64 * 1000.0).round() / 1000.0),
                start_ms: s.start_ms,
                end_ms: s.end_ms,
                text: s.text,
            })
            .collect();
        let stored = db.append_new_segments(recording_id, &rows, next)?;
        if !stored.is_empty() {
            on_event(Event::Segments(stored));
        }
        start = next;
        if is_last {
            break;
        }
    }
    on_event(Event::Progress {
        done_ms: rec.duration_ms,
        total_ms: rec.duration_ms,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(start_ms: i64, end_ms: i64) -> RawSegment {
        RawSegment {
            start_ms,
            end_ms,
            text: "x".into(),
            confidence: None,
        }
    }

    #[test]
    fn segment_touching_the_edge_is_redone_in_next_chunk() {
        let (kept, next) = settle_chunk(
            600_000,
            300_000,
            false,
            vec![seg(0, 280_000), seg(280_000, 300_000)],
        );
        assert_eq!(kept, vec![seg(600_000, 880_000)]);
        assert_eq!(next, 880_000);
    }

    #[test]
    fn clean_ending_advances_a_whole_chunk() {
        let (kept, next) = settle_chunk(0, 300_000, false, vec![seg(0, 200_000)]);
        assert_eq!(kept.len(), 1);
        assert_eq!(next, 300_000);
    }

    #[test]
    fn last_chunk_keeps_everything() {
        let (kept, next) = settle_chunk(300_000, 40_000, true, vec![seg(0, 40_000)]);
        assert_eq!(kept, vec![seg(300_000, 340_000)]);
        assert_eq!(next, 340_000);
    }

    #[test]
    fn always_advances_even_if_one_segment_spans_the_chunk() {
        let (kept, next) = settle_chunk(0, 300_000, false, vec![seg(10_000, 300_000)]);
        assert_eq!(kept.len(), 1);
        assert_eq!(next, 300_000);
        let (kept, next) = settle_chunk(0, 300_000, false, vec![]);
        assert!(kept.is_empty());
        assert_eq!(next, 300_000);
    }

    #[test]
    fn timestamps_never_run_past_the_chunk() {
        // whisper가 조각 길이보다 큰 끝 시각을 낼 때가 있다.
        let (kept, _) = settle_chunk(0, 40_000, true, vec![seg(30_000, 41_500)]);
        assert_eq!(kept[0].end_ms, 40_000);
    }
}
