//! 보관함 사본: 앱을 켤 때 하루에 한 번 `library.db`를 통째로 복사해 둔다.
//!
//! 업데이트로 보관함 구조를 바꾸다 틀리거나, 찾아 바꾸기로 모든 통화를 잘못 고쳤을 때
//! 되돌릴 수 있게 하려는 것이다. 보관함을 열기(구조 바꾸기) 전에 부른다.
//! 되살리기는 앱을 끄고 사본을 `library.db` 자리에 바꿔 넣으면 된다.

use std::path::{Path, PathBuf};

use chrono::NaiveDate;
use rusqlite::{Connection, OpenFlags};

use crate::Result;

const PREFIX: &str = "library ";
const SUFFIX: &str = ".db";

/// 이 컴퓨터 시각으로 오늘
pub fn today() -> NaiveDate {
    chrono::Local::now().date_naive()
}

/// 사본 파일 이름: `library 2026-12-15.db`
pub fn file_name(day: NaiveDate) -> String {
    format!("{PREFIX}{}{SUFFIX}", day.format("%Y-%m-%d"))
}

/// 오늘 사본이 없으면 만들고, 가장 최근 `keep`개만 남긴다.
/// 만든 사본의 경로를 돌려준다(이미 있었거나 보관함이 아직 없으면 `None`).
pub fn daily(db_path: &Path, dir: &Path, today: NaiveDate, keep: usize) -> Result<Option<PathBuf>> {
    if !db_path.is_file() {
        return Ok(None);
    }
    std::fs::create_dir_all(dir)?;
    let target = dir.join(file_name(today));
    let made = if target.exists() {
        None
    } else {
        // 파일만 복사하면 WAL에 남은 내용을 놓칠 수 있어, SQLite가 한 파일로 써 주게 한다.
        let partial = dir.join(format!("{}.partial", file_name(today)));
        let _ = std::fs::remove_file(&partial);
        let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        conn.execute("VACUUM INTO ?1", [partial.to_string_lossy()])?;
        drop(conn);
        std::fs::rename(&partial, &target)?;
        Some(target)
    };
    prune(dir, keep)?;
    Ok(made)
}

/// 이름이 사본 꼴인 파일만 골라, 날짜가 새로운 `keep`개를 빼고 지운다.
fn prune(dir: &Path, keep: usize) -> Result<()> {
    let mut days: Vec<(NaiveDate, PathBuf)> = std::fs::read_dir(dir)?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let day = name.strip_prefix(PREFIX)?.strip_suffix(SUFFIX)?;
            Some((NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()?, e.path()))
        })
        .collect();
    days.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in days.into_iter().skip(keep) {
        std::fs::remove_file(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ewu-snap-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn day(d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, d).unwrap()
    }

    #[test]
    fn copies_once_a_day_with_wal_contents_and_keeps_the_newest() {
        let root = temp_dir("daily");
        let db = root.join("library.db");
        let backups = root.join("backups");
        // WAL에만 있는 행도 사본에 들어가야 한다: 연결을 연 채로 사본을 뜬다.
        let conn = Connection::open(&db).unwrap();
        conn.pragma_update(None, "journal_mode", "WAL").unwrap();
        conn.execute_batch("CREATE TABLE t (x); INSERT INTO t VALUES (42);").unwrap();

        let first = daily(&db, &backups, day(10), 3).unwrap().unwrap();
        assert!(first.ends_with("library 2026-12-10.db"));
        let copy = Connection::open(&first).unwrap();
        let x: i64 = copy.query_row("SELECT x FROM t", [], |r| r.get(0)).unwrap();
        assert_eq!(x, 42);
        drop(copy);

        assert!(daily(&db, &backups, day(10), 3).unwrap().is_none(), "하루에 한 번만");
        std::fs::write(backups.join("notes.txt"), "keep me").unwrap();
        for d in 11..=14 {
            daily(&db, &backups, day(d), 3).unwrap();
        }
        let mut names: Vec<String> = std::fs::read_dir(&backups)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(
            names,
            ["library 2026-12-12.db", "library 2026-12-13.db", "library 2026-12-14.db", "notes.txt"]
        );
        drop(conn);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn no_library_yet_means_no_copy() {
        let root = temp_dir("none");
        assert!(daily(&root.join("library.db"), &root.join("backups"), day(1), 5).unwrap().is_none());
        assert!(!root.join("backups").exists());
        let _ = std::fs::remove_dir_all(root);
    }
}
