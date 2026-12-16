//! ffmpeg 실행 파일을 호출해 어떤 형식의 음성이든 다룬다.

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use crate::error::{Error, Result};

pub const SAMPLE_RATE: u32 = 16_000;

/// ffmpeg 위치를 정한다: 지정 경로 → 실행 파일 옆 → PATH.
pub fn find_ffmpeg(explicit: Option<&Path>) -> PathBuf {
    if let Some(p) = explicit {
        return p.to_path_buf();
    }
    let exe_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(candidate) = exe.parent().map(|d| d.join(exe_name)) {
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from(exe_name)
}

fn command(ffmpeg: &Path) -> Command {
    let mut cmd = Command::new(ffmpeg);
    cmd.stdin(Stdio::null());
    #[cfg(windows)]
    {
        // GUI 앱에서 호출할 때 콘솔 창이 깜빡이지 않게 한다 (CREATE_NO_WINDOW).
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    cmd
}

/// ffmpeg를 실제로 실행할 수 있는지 확인한다.
pub fn ffmpeg_works(ffmpeg: &Path) -> bool {
    command(ffmpeg)
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn run(ffmpeg: &Path, cmd: &mut Command) -> Result<std::process::Output> {
    cmd.output().map_err(|source| Error::FfmpegSpawn {
        path: ffmpeg.to_path_buf(),
        source,
    })
}

fn stderr_tail(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    lines[lines.len().saturating_sub(3)..].join(" / ")
}

/// 파일을 한 번 열어 알아낸 것
#[derive(Debug, Clone, PartialEq)]
pub struct Probe {
    pub duration_ms: i64,
    /// 파일 안에 적힌 녹음 시각(`creation_time`, 현지 시각으로 바꾼 것). 없거나 엉터리면 None.
    pub created: Option<chrono::NaiveDateTime>,
}

/// 음성 길이와 파일 안에 적힌 녹음 시각. ffmpeg가 출력하는 `Duration:`·`creation_time` 줄을 읽는다.
pub fn probe(ffmpeg: &Path, input: &Path) -> Result<Probe> {
    let out = run(
        ffmpeg,
        command(ffmpeg).args(["-hide_banner", "-i"]).arg(input),
    )?;
    let text = String::from_utf8_lossy(&out.stderr);
    let duration_ms = parse_duration(&text).ok_or_else(|| Error::Ffmpeg(stderr_tail(&out.stderr)))?;
    Ok(Probe {
        duration_ms,
        created: parse_creation_time(&text),
    })
}

/// 음성 길이(ms).
pub fn probe_duration_ms(ffmpeg: &Path, input: &Path) -> Result<i64> {
    probe(ffmpeg, input).map(|p| p.duration_ms)
}

/// `creation_time   : 2025-01-10T08:12:00.000000Z` (UTC) → 현지 시각.
/// 2000년 전(0으로 비워 둔 1970·1904년 같은 값)은 믿지 않는다.
fn parse_creation_time(ffmpeg_stderr: &str) -> Option<chrono::NaiveDateTime> {
    let value = ffmpeg_stderr
        .lines()
        .find_map(|l| l.trim().strip_prefix("creation_time"))?
        .trim_start()
        .strip_prefix(':')?
        .trim();
    let utc = chrono::DateTime::parse_from_rfc3339(value).ok()?;
    let local = utc.with_timezone(&chrono::Local).naive_local();
    (chrono::Datelike::year(&local) >= 2000).then_some(local)
}

fn parse_duration(ffmpeg_stderr: &str) -> Option<i64> {
    let rest = ffmpeg_stderr.split("Duration: ").nth(1)?;
    let stamp = rest.split(',').next()?.trim();
    let mut it = stamp.split(':');
    let h: f64 = it.next()?.parse().ok()?;
    let m: f64 = it.next()?.parse().ok()?;
    let s: f64 = it.next()?.parse().ok()?;
    Some(((h * 3600.0 + m * 60.0 + s) * 1000.0).round() as i64)
}

/// 첫 음성 스트림의 채널 수. 알 수 없으면 None.
pub fn probe_channels(ffmpeg: &Path, input: &Path) -> Result<Option<u32>> {
    let out = run(
        ffmpeg,
        command(ffmpeg).args(["-hide_banner", "-i"]).arg(input),
    )?;
    Ok(parse_channels(&String::from_utf8_lossy(&out.stderr)))
}

fn parse_channels(ffmpeg_stderr: &str) -> Option<u32> {
    let line = ffmpeg_stderr.lines().find(|l| l.contains("Audio:"))?;
    line.split(',').map(str::trim).find_map(|part| match part {
        "mono" => Some(1),
        "stereo" => Some(2),
        p => p.strip_suffix(" channels").and_then(|n| n.trim().parse().ok()),
    })
}

/// 화자 추정용 표본율. 에너지만 보므로 낮아도 된다.
pub const STEREO_RATE: u32 = 8_000;

/// `start_ms`부터 `len_ms` 길이를 8kHz 스테레오로 풀어 (왼쪽, 오른쪽)으로 나눈다.
pub fn decode_chunk_stereo(
    ffmpeg: &Path,
    input: &Path,
    start_ms: i64,
    len_ms: i64,
) -> Result<(Vec<f32>, Vec<f32>)> {
    let out = run(
        ffmpeg,
        command(ffmpeg)
            .args(["-nostdin", "-v", "error"])
            .args(["-ss", &ms_arg(start_ms), "-t", &ms_arg(len_ms), "-i"])
            .arg(input)
            .args(["-vn", "-ac", "2", "-ar", &STEREO_RATE.to_string()])
            .args(["-f", "f32le", "-"]),
    )?;
    if !out.status.success() {
        return Err(Error::Ffmpeg(stderr_tail(&out.stderr)));
    }
    let mut left = Vec::with_capacity(out.stdout.len() / 8);
    let mut right = Vec::with_capacity(out.stdout.len() / 8);
    for frame in out.stdout.chunks_exact(8) {
        left.push(f32::from_le_bytes([frame[0], frame[1], frame[2], frame[3]]));
        right.push(f32::from_le_bytes([frame[4], frame[5], frame[6], frame[7]]));
    }
    Ok((left, right))
}

/// `start_ms`부터 `len_ms` 길이를 16kHz 모노 f32 PCM으로 푼다.
/// 파일 끝을 넘으면 있는 만큼만(없으면 빈 벡터) 돌려준다.
pub fn decode_chunk(ffmpeg: &Path, input: &Path, start_ms: i64, len_ms: i64) -> Result<Vec<f32>> {
    let out = run(
        ffmpeg,
        command(ffmpeg)
            .args(["-nostdin", "-v", "error"])
            .args(["-ss", &ms_arg(start_ms), "-t", &ms_arg(len_ms), "-i"])
            .arg(input)
            .args(["-vn", "-ac", "1", "-ar", &SAMPLE_RATE.to_string()])
            .args(["-f", "f32le", "-"]),
    )?;
    if !out.status.success() {
        return Err(Error::Ffmpeg(stderr_tail(&out.stderr)));
    }
    Ok(out
        .stdout
        .chunks_exact(4)
        .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
        .collect())
}

/// 보관용 Opus(모노, 24kbps)로 변환한다.
pub fn encode_opus(ffmpeg: &Path, input: &Path, output: &Path) -> Result<()> {
    let out = run(
        ffmpeg,
        command(ffmpeg)
            .args(["-nostdin", "-v", "error", "-y", "-i"])
            .arg(input)
            .args(["-vn", "-ac", "1", "-c:a", "libopus", "-b:a", "24k"])
            .args(["-application", "voip"])
            .arg(output),
    )?;
    if !out.status.success() {
        let _ = std::fs::remove_file(output);
        return Err(Error::Ffmpeg(stderr_tail(&out.stderr)));
    }
    Ok(())
}

fn ms_arg(ms: i64) -> String {
    format!("{}.{:03}", ms / 1000, ms % 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duration_line() {
        let s = "Input #0, mov\n  Duration: 04:01:02.50, start: 0.000000, bitrate: 64 kb/s\n";
        assert_eq!(parse_duration(s), Some(14_462_500));
        assert_eq!(parse_duration("no such file"), None);
        assert_eq!(parse_duration("Duration: N/A, bitrate"), None);
    }

    #[test]
    fn creation_time_line() {
        let s = "  Metadata:\n    major_brand     : mp42\n    creation_time   : 2025-01-10T08:12:00.000000Z\n";
        let utc = chrono::DateTime::parse_from_rfc3339("2025-01-10T08:12:00Z").unwrap();
        assert_eq!(parse_creation_time(s), Some(utc.with_timezone(&chrono::Local).naive_local()));
        assert_eq!(parse_creation_time("    creation_time   : 1970-01-01T00:00:00.000000Z"), None);
        assert_eq!(parse_creation_time("no metadata"), None);
    }

    #[test]
    fn channel_count() {
        let s = "  Stream #0:0(und): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, stereo, fltp, 128 kb/s";
        assert_eq!(parse_channels(s), Some(2));
        assert_eq!(parse_channels("Stream #0:0: Audio: amr_nb, 8000 Hz, mono, flt"), Some(1));
        assert_eq!(parse_channels("Audio: pcm_s16le, 48000 Hz, 4 channels, s16"), Some(4));
        assert_eq!(parse_channels("Audio: aac, 48000 Hz, 5.1, fltp"), None);
        assert_eq!(parse_channels("no audio here"), None);
    }

    #[test]
    fn ms_formatting() {
        assert_eq!(ms_arg(0), "0.000");
        assert_eq!(ms_arg(301_050), "301.050");
    }
}
