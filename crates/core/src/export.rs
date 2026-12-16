//! 통화 하나를 글로 내보내기: TXT, SRT, "[mm:ss] 글".

use std::path::Path;

use crate::db::{Db, Segment};
use crate::error::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    /// 행마다 글만
    Txt,
    /// 자막(SubRip)
    Srt,
    /// `[mm:ss] 글` (한 시간 넘으면 `[h:mm:ss]`)
    Timestamped,
}

impl Format {
    pub fn parse(s: &str) -> Result<Self> {
        match s.to_ascii_lowercase().as_str() {
            "txt" => Ok(Self::Txt),
            "srt" => Ok(Self::Srt),
            "timestamped" | "stamped" => Ok(Self::Timestamped),
            other => Err(Error::Invalid(format!("알 수 없는 내보내기 형식: {other}"))),
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Self::Srt => "srt",
            Self::Txt | Self::Timestamped => "txt",
        }
    }
}

/// 화자를 알면 앞에 붙인다.
fn speaker_prefix(s: &Segment) -> &'static str {
    match s.speaker.as_deref() {
        Some("me") => "화자 1: ",
        Some("other") => "화자 2: ",
        _ => "",
    }
}

fn clock(ms: i64) -> String {
    let s = ms.max(0) / 1000;
    if s >= 3600 {
        format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
    } else {
        format!("{:02}:{:02}", s / 60, s % 60)
    }
}

fn srt_time(ms: i64) -> String {
    let ms = ms.max(0);
    format!(
        "{:02}:{:02}:{:02},{:03}",
        ms / 3_600_000,
        ms / 60_000 % 60,
        ms / 1000 % 60,
        ms % 1000
    )
}

/// 줄바꿈은 `\r\n` 이 아니라 `\n` 이다. 파일로 쓸 때도 그대로 쓴다.
pub fn render(segments: &[Segment], format: Format) -> String {
    let mut out = String::new();
    match format {
        Format::Txt => {
            for s in segments {
                out.push_str(speaker_prefix(s));
                out.push_str(&s.text);
                out.push('\n');
            }
        }
        Format::Timestamped => {
            for s in segments {
                out.push_str(&format!("[{}] {}{}\n", clock(s.start_ms), speaker_prefix(s), s.text));
            }
        }
        Format::Srt => {
            for (i, s) in segments.iter().enumerate() {
                let end = s.end_ms.max(s.start_ms + 1);
                out.push_str(&format!(
                    "{}\n{} --> {}\n{}{}\n\n",
                    i + 1,
                    srt_time(s.start_ms),
                    srt_time(end),
                    speaker_prefix(s),
                    s.text
                ));
            }
        }
    }
    out
}

/// 통화 하나를 글로 만든다.
pub fn export(db: &Db, recording_id: i64, format: Format) -> Result<String> {
    db.recording(recording_id)?;
    Ok(render(&db.segments(recording_id)?, format))
}

/// 통화 하나를 파일(UTF-8)로 쓴다.
pub fn export_to_file(db: &Db, recording_id: i64, format: Format, path: &Path) -> Result<()> {
    let text = export(db, recording_id, format)?;
    std::fs::write(path, text)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(start_ms: i64, end_ms: i64, text: &str, speaker: Option<&str>) -> Segment {
        Segment {
            id: 0,
            recording_id: 1,
            start_ms,
            end_ms,
            text: text.into(),
            original_text: None,
            confidence: None,
            speaker: speaker.map(Into::into),
        }
    }

    fn sample() -> Vec<Segment> {
        vec![
            seg(0, 2500, "여보세요", Some("me")),
            seg(65_000, 70_123, "네 안녕하세요", Some("other")),
            seg(3_725_000, 3_726_000, "끝", None),
        ]
    }

    #[test]
    fn txt() {
        assert_eq!(render(&sample(), Format::Txt), "화자 1: 여보세요\n화자 2: 네 안녕하세요\n끝\n");
    }

    #[test]
    fn timestamped() {
        assert_eq!(
            render(&sample(), Format::Timestamped),
            "[00:00] 화자 1: 여보세요\n[01:05] 화자 2: 네 안녕하세요\n[1:02:05] 끝\n"
        );
    }

    #[test]
    fn srt() {
        let out = render(&sample()[..2], Format::Srt);
        assert_eq!(
            out,
            "1\n00:00:00,000 --> 00:00:02,500\n화자 1: 여보세요\n\n\
             2\n00:01:05,000 --> 00:01:10,123\n화자 2: 네 안녕하세요\n\n"
        );
    }

    #[test]
    fn export_from_db_to_file() {
        let mut db = Db::open_in_memory().unwrap();
        let (id, _) = db
            .add_recording(&crate::db::NewRecording {
                hash: "h".into(),
                source_path: "/a.m4a".into(),
                file_name: "a.m4a".into(),
                contact: None,
                recorded_at: None,
                duration_ms: 1000,
            })
            .unwrap();
        db.append_segments(id, &[(0, 1000, "안녕".into())], 1000).unwrap();
        assert_eq!(export(&db, id, Format::Timestamped).unwrap(), "[00:00] 안녕\n");
        assert!(export(&db, id + 1, Format::Txt).is_err());
        let path = std::env::temp_dir().join(format!("ewu-export-{}.srt", std::process::id()));
        export_to_file(&db, id, Format::Srt, &path).unwrap();
        assert!(std::fs::read_to_string(&path).unwrap().contains("00:00:01,000"));
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn format_names() {
        assert_eq!(Format::parse("SRT").unwrap(), Format::Srt);
        assert_eq!(Format::parse("timestamped").unwrap(), Format::Timestamped);
        assert!(Format::parse("docx").is_err());
        assert_eq!(Format::Timestamped.extension(), "txt");
    }
}
