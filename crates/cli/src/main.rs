//! 핵심 로직을 GUI 없이 돌려 보는 도구.
//!
//!   ewu <모델.bin> <음성파일> [언어=auto] [DB경로=ewu.db]

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::Instant;

use ewu_core::db::Db;
use ewu_core::pipeline::{self, Event, Options};
use ewu_core::transcribe::Transcriber;

fn stamp(ms: i64) -> String {
    let s = ms / 1000;
    format!("{:02}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 2 {
        eprintln!("사용법: ewu <모델.bin> <음성파일> [언어=auto] [DB경로=ewu.db]");
        std::process::exit(2);
    }
    let model = PathBuf::from(&args[0]);
    let input = PathBuf::from(&args[1]);
    let language = args.get(2).cloned().unwrap_or_else(|| "auto".into());
    let db_path = PathBuf::from(args.get(3).map_or("ewu.db", |s| s.as_str()));

    let ffmpeg = ewu_core::audio::find_ffmpeg(None);
    let mut db = Db::open(&db_path)?;
    let (id, added) = pipeline::register_file(&db, &ffmpeg, &input, &ewu_core::filename::RuleSet::defaults())?;
    let rec = db.recording(id)?;
    eprintln!(
        "{} (id {id}, {}) 이름={:?} 시각={:?} 길이={} 진행={}",
        rec.file_name,
        if added { "새 파일" } else { "이미 등록됨" },
        rec.contact,
        rec.recorded_at,
        stamp(rec.duration_ms),
        stamp(rec.progress_ms),
    );
    if rec.status == "done" {
        for s in db.segments(id)? {
            println!("[{}] {}", stamp(s.start_ms), s.text);
        }
        return Ok(());
    }

    // EWU_THREADS로 스레드 수를 바꿔 가며 속도를 재 볼 수 있다.
    let threads = std::env::var("EWU_THREADS").ok().and_then(|v| v.parse().ok());
    let transcriber = Transcriber::load(&model, threads)?;
    let opts = Options {
        ffmpeg,
        archive_dir: db_path.parent().map(|d| d.join("audio")),
        language,
    };
    let started = Instant::now();
    pipeline::process(
        &mut db,
        &transcriber,
        id,
        &opts,
        &Arc::new(AtomicBool::new(false)),
        &mut |event| match event {
            Event::Encoding => eprintln!("보관용 Opus 변환 중…"),
            Event::Segments(segments) => {
                for s in segments {
                    println!("[{}] {}", stamp(s.start_ms), s.text);
                }
            }
            Event::Progress { done_ms, total_ms } => {
                eprintln!("… {} / {}", stamp(done_ms), stamp(total_ms))
            }
        },
    )?;
    let took = started.elapsed().as_secs_f64();
    let remaining = (rec.duration_ms - rec.progress_ms) as f64 / 1000.0;
    eprintln!(
        "완료: {took:.1}초 걸림 (실시간의 {:.1}배 속도)",
        remaining / took.max(0.001)
    );
    Ok(())
}
