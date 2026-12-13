//! SQLite 저장소: 녹음, 구간, 전문 검색.

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};

use crate::error::{Error, Result};

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Recording {
    pub id: i64,
    pub hash: String,
    pub source_path: String,
    pub file_name: String,
    pub contact: Option<String>,
    /// 통화 시각, `YYYY-MM-DD HH:MM:SS` (현지 시각)
    pub recorded_at: Option<String>,
    pub duration_ms: i64,
    /// 보관용 Opus 파일 경로
    pub audio_path: Option<String>,
    /// queued | running | paused | done | failed
    pub status: String,
    /// 여기까지 받아쓰기가 끝났다. 중단 후 이 지점부터 이어간다.
    pub progress_ms: i64,
    pub language: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Segment {
    pub id: i64,
    pub recording_id: i64,
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct NewRecording {
    pub hash: String,
    pub source_path: String,
    pub file_name: String,
    pub contact: Option<String>,
    pub recorded_at: Option<String>,
    pub duration_ms: i64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct SearchHit {
    pub segment: Segment,
    pub file_name: String,
    pub contact: Option<String>,
    pub recorded_at: Option<String>,
}

pub struct Db {
    conn: Connection,
}

const SCHEMA_V1: &str = "
CREATE TABLE recordings (
    id          INTEGER PRIMARY KEY,
    hash        TEXT NOT NULL UNIQUE,
    source_path TEXT NOT NULL,
    file_name   TEXT NOT NULL,
    contact     TEXT,
    recorded_at TEXT,
    duration_ms INTEGER NOT NULL,
    audio_path  TEXT,
    status      TEXT NOT NULL DEFAULT 'queued',
    progress_ms INTEGER NOT NULL DEFAULT 0,
    language    TEXT,
    error       TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE segments (
    id           INTEGER PRIMARY KEY,
    recording_id INTEGER NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
    start_ms     INTEGER NOT NULL,
    end_ms       INTEGER NOT NULL,
    text         TEXT NOT NULL
);
CREATE INDEX segments_by_recording ON segments(recording_id, start_ms);
-- trigram: 조사가 붙는 한국어도 부분 문자열로 찾을 수 있다.
CREATE VIRTUAL TABLE segments_fts USING fts5(
    text, content='segments', content_rowid='id', tokenize='trigram'
);
CREATE TRIGGER segments_ai AFTER INSERT ON segments BEGIN
    INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text);
END;
CREATE TRIGGER segments_ad AFTER DELETE ON segments BEGIN
    INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.id, old.text);
END;
CREATE TRIGGER segments_au AFTER UPDATE OF text ON segments BEGIN
    INSERT INTO segments_fts(segments_fts, rowid, text) VALUES ('delete', old.id, old.text);
    INSERT INTO segments_fts(rowid, text) VALUES (new.id, new.text);
END;
";

const RECORDING_COLS: &str = "id, hash, source_path, file_name, contact, recorded_at, \
     duration_ms, audio_path, status, progress_ms, language, error";

fn recording_from_row(r: &rusqlite::Row) -> rusqlite::Result<Recording> {
    Ok(Recording {
        id: r.get(0)?,
        hash: r.get(1)?,
        source_path: r.get(2)?,
        file_name: r.get(3)?,
        contact: r.get(4)?,
        recorded_at: r.get(5)?,
        duration_ms: r.get(6)?,
        audio_path: r.get(7)?,
        status: r.get(8)?,
        progress_ms: r.get(9)?,
        language: r.get(10)?,
        error: r.get(11)?,
    })
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        Self::init(Connection::open(path)?)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version < 1 {
            conn.execute_batch(&format!("BEGIN; {SCHEMA_V1} PRAGMA user_version = 1; COMMIT;"))?;
        }
        Ok(Self { conn })
    }

    /// 같은 내용(해시)의 파일이 이미 있으면 그 id를 돌려준다. 두 번째 값은 새로 넣었는지 여부.
    pub fn add_recording(&self, new: &NewRecording) -> Result<(i64, bool)> {
        let existing: Option<i64> = self
            .conn
            .query_row(
                "SELECT id FROM recordings WHERE hash = ?1",
                [&new.hash],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(id) = existing {
            return Ok((id, false));
        }
        self.conn.execute(
            "INSERT INTO recordings (hash, source_path, file_name, contact, recorded_at, duration_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                new.hash,
                new.source_path,
                new.file_name,
                new.contact,
                new.recorded_at,
                new.duration_ms
            ],
        )?;
        Ok((self.conn.last_insert_rowid(), true))
    }

    pub fn recording(&self, id: i64) -> Result<Recording> {
        self.conn
            .query_row(
                &format!("SELECT {RECORDING_COLS} FROM recordings WHERE id = ?1"),
                [id],
                recording_from_row,
            )
            .optional()?
            .ok_or(Error::NotFound(id))
    }

    /// 최근 통화부터.
    pub fn recordings(&self) -> Result<Vec<Recording>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {RECORDING_COLS} FROM recordings
             ORDER BY coalesce(recorded_at, created_at) DESC, id DESC"
        ))?;
        let rows = stmt.query_map([], recording_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn segments(&self, recording_id: i64) -> Result<Vec<Segment>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, recording_id, start_ms, end_ms, text FROM segments
             WHERE recording_id = ?1 ORDER BY start_ms, id",
        )?;
        let rows = stmt.query_map([recording_id], |r| {
            Ok(Segment {
                id: r.get(0)?,
                recording_id: r.get(1)?,
                start_ms: r.get(2)?,
                end_ms: r.get(3)?,
                text: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 구간 추가와 진행 지점 갱신을 한 트랜잭션으로 묶는다.
    /// 중간에 꺼져도 "구간은 들어갔는데 진행 지점은 그대로"인 상태가 생기지 않는다.
    pub fn append_segments(
        &mut self,
        recording_id: i64,
        segments: &[(i64, i64, String)],
        progress_ms: i64,
    ) -> Result<Vec<Segment>> {
        let tx = self.conn.transaction()?;
        let mut stored = Vec::with_capacity(segments.len());
        {
            let mut insert = tx.prepare(
                "INSERT INTO segments (recording_id, start_ms, end_ms, text) VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (start_ms, end_ms, text) in segments {
                insert.execute(params![recording_id, start_ms, end_ms, text])?;
                stored.push(Segment {
                    id: tx.last_insert_rowid(),
                    recording_id,
                    start_ms: *start_ms,
                    end_ms: *end_ms,
                    text: text.clone(),
                });
            }
        }
        tx.execute(
            "UPDATE recordings SET progress_ms = ?2 WHERE id = ?1",
            params![recording_id, progress_ms],
        )?;
        tx.commit()?;
        Ok(stored)
    }

    pub fn set_status(&self, id: i64, status: &str, error: Option<&str>) -> Result<()> {
        self.conn.execute(
            "UPDATE recordings SET status = ?2, error = ?3 WHERE id = ?1",
            params![id, status, error],
        )?;
        Ok(())
    }

    /// 다음에 처리할 녹음: 하다 만 것 먼저, 그다음 등록 순.
    pub fn next_pending(&self) -> Result<Option<i64>> {
        Ok(self
            .conn
            .query_row(
                "SELECT id FROM recordings WHERE status IN ('running', 'queued')
                 ORDER BY status = 'running' DESC, id LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?)
    }

    pub fn set_language(&self, id: i64, language: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE recordings SET language = ?2 WHERE id = ?1",
            params![id, language],
        )?;
        Ok(())
    }

    pub fn set_audio_path(&self, id: i64, audio_path: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE recordings SET audio_path = ?2 WHERE id = ?1",
            params![id, audio_path],
        )?;
        Ok(())
    }

    /// 구간 본문 검색. 3글자 이상은 FTS, 그보다 짧으면 LIKE.
    pub fn search(&self, query: &str, limit: i64) -> Result<Vec<SearchHit>> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        const SELECT: &str = "SELECT s.id, s.recording_id, s.start_ms, s.end_ms, s.text,
                    r.file_name, r.contact, r.recorded_at
             FROM segments s JOIN recordings r ON r.id = s.recording_id";
        const ORDER: &str = "ORDER BY coalesce(r.recorded_at, r.created_at) DESC, s.start_ms LIMIT ?2";
        let (sql, arg) = if query.chars().count() >= 3 {
            (
                format!("{SELECT} WHERE s.id IN (SELECT rowid FROM segments_fts WHERE segments_fts MATCH ?1) {ORDER}"),
                // 따옴표로 감싸 FTS 연산자가 아니라 문구 그대로 찾는다.
                format!("\"{}\"", query.replace('"', "\"\"")),
            )
        } else {
            let escaped = query
                .replace('\\', "\\\\")
                .replace('%', "\\%")
                .replace('_', "\\_");
            (
                format!("{SELECT} WHERE s.text LIKE ?1 ESCAPE '\\' {ORDER}"),
                format!("%{escaped}%"),
            )
        };
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params![arg, limit], |r| {
            Ok(SearchHit {
                segment: Segment {
                    id: r.get(0)?,
                    recording_id: r.get(1)?,
                    start_ms: r.get(2)?,
                    end_ms: r.get(3)?,
                    text: r.get(4)?,
                },
                file_name: r.get(5)?,
                contact: r.get(6)?,
                recorded_at: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(hash: &str) -> NewRecording {
        NewRecording {
            hash: hash.into(),
            source_path: "/x/a.m4a".into(),
            file_name: "a.m4a".into(),
            contact: Some("홍길동".into()),
            recorded_at: Some("2024-12-13 15:30:00".into()),
            duration_ms: 60_000,
        }
    }

    #[test]
    fn same_hash_is_not_added_twice() {
        let db = Db::open_in_memory().unwrap();
        let (id, added) = db.add_recording(&sample("h1")).unwrap();
        assert!(added);
        assert_eq!(db.add_recording(&sample("h1")).unwrap(), (id, false));
        assert_eq!(db.recordings().unwrap().len(), 1);
    }

    #[test]
    fn append_updates_progress_and_search_finds_korean() {
        let mut db = Db::open_in_memory().unwrap();
        let (id, _) = db.add_recording(&sample("h1")).unwrap();
        db.append_segments(
            id,
            &[
                (0, 2000, "내일 회의실에서 만나요".into()),
                (2000, 4000, "50% 할인은 끝났습니다".into()),
            ],
            4000,
        )
        .unwrap();
        assert_eq!(db.recording(id).unwrap().progress_ms, 4000);
        assert_eq!(db.segments(id).unwrap().len(), 2);

        // 조사가 붙은 단어의 일부 (FTS 경로)
        let hits = db.search("회의실", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].segment.start_ms, 0);
        assert_eq!(hits[0].contact.as_deref(), Some("홍길동"));
        // 2글자 (LIKE 경로)
        assert_eq!(db.search("할인", 10).unwrap().len(), 1);
        // LIKE 특수문자는 글자 그대로
        assert_eq!(db.search("0%", 10).unwrap().len(), 1);
        assert_eq!(db.search("%", 10).unwrap().len(), 1);
        assert_eq!(db.search("_", 10).unwrap().len(), 0);
        // FTS 연산자처럼 보이는 입력도 오류 없이 처리
        assert_eq!(db.search("회의실\" OR *", 10).unwrap().len(), 0);
    }

    #[test]
    fn interrupted_recording_is_picked_before_queued_ones() {
        let db = Db::open_in_memory().unwrap();
        let (a, _) = db.add_recording(&sample("a")).unwrap();
        let (b, _) = db.add_recording(&sample("b")).unwrap();
        let (c, _) = db.add_recording(&sample("c")).unwrap();
        db.set_status(a, "paused", None).unwrap();
        assert_eq!(db.next_pending().unwrap(), Some(b));
        db.set_status(c, "running", None).unwrap();
        assert_eq!(db.next_pending().unwrap(), Some(c));
        for id in [b, c] {
            db.set_status(id, "done", None).unwrap();
        }
        assert_eq!(db.next_pending().unwrap(), None);
    }

    #[test]
    fn missing_recording_is_reported() {
        let db = Db::open_in_memory().unwrap();
        assert!(matches!(db.recording(7), Err(Error::NotFound(7))));
    }
}
