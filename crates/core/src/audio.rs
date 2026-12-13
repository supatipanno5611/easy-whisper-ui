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

/// 음성 길이(ms). ffmpeg가 출력하는 `Duration:` 줄을 읽는다.
pub fn probe_duration_ms(ffmpeg: &Path, input: &Path) -> Result<i64> {
    let out = run(
        ffmpeg,
        command(ffmpeg).args(["-hide_banner", "-i"]).arg(input),
    )?;
    let text = String::from_utf8_lossy(&out.stderr);
    parse_duration(&text).ok_or_else(|| Error::Ffmpeg(stderr_tail(&out.stderr)))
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
    fn ms_formatting() {
        assert_eq!(ms_arg(0), "0.000");
        assert_eq!(ms_arg(301_050), "301.050");
    }
}
