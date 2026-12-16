//! SQLite 저장소: 녹음, 구간, 전문 검색.
//!
//! 기능별 쿼리는 하위 모듈에 나눠 둔다:
//! `notes`(북마크·태그), `edit`(행 수정·단어 사전·찾아 바꾸기),
//! `find`(필터 검색·맥락), `stats`(상대방·일별 집계).

mod edit;
mod find;
mod notes;
mod stats;

use std::path::Path;

use rusqlite::{Connection, OptionalExtension, params};

pub use edit::{DictEntry, DictPreview, DictPreviewItem, ReplacePreview, ReplaceSample};
pub use find::{RecordingFilter, SearchGroup, SearchMatch, SearchQuery, SearchResults};
pub use notes::{Bookmark, TagCount};
pub use stats::{ContactStat, DayCount};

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
    /// 지금 보이는 글(고쳤으면 고친 글). 검색은 이 글을 기준으로 한다.
    pub text: String,
    /// 고치기 전 받아쓴 원문. 고친 적이 없으면 None.
    pub original_text: Option<String>,
    /// 토큰 확률 평균(0~1). 이 기능 전에 받아쓴 행은 None.
    pub confidence: Option<f64>,
    /// "me" | "other". 스테레오 원본에서만 추정한다. 모르면 None.
    pub speaker: Option<String>,
}

/// 새로 저장할 구간.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct NewSegment {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
    pub confidence: Option<f64>,
    pub speaker: Option<String>,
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

/// v2: 행 수정·확신도·화자, 북마크, 태그, 단어 사전, 설정값.
/// 기존 테이블은 ALTER로만 늘려 이미 받아쓴 내용을 그대로 둔다.
const SCHEMA_V2: &str = "
ALTER TABLE segments ADD COLUMN original_text TEXT;
ALTER TABLE segments ADD COLUMN confidence REAL;
ALTER TABLE segments ADD COLUMN speaker TEXT;
CREATE TABLE bookmarks (
    id           INTEGER PRIMARY KEY,
    recording_id INTEGER NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
    at_ms        INTEGER NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX bookmarks_by_recording ON bookmarks(recording_id, at_ms);
CREATE TABLE tags (
    id   INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE recording_tags (
    recording_id INTEGER NOT NULL REFERENCES recordings(id) ON DELETE CASCADE,
    tag_id       INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    PRIMARY KEY (recording_id, tag_id)
) WITHOUT ROWID;
CREATE INDEX recording_tags_by_tag ON recording_tags(tag_id);
CREATE TABLE dictionary (
    id         INTEGER PRIMARY KEY,
    wrong_text TEXT NOT NULL UNIQUE,
    right_text TEXT NOT NULL
);
CREATE TABLE meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
";

const SEGMENT_COLS: &str =
    "id, recording_id, start_ms, end_ms, text, original_text, confidence, speaker";

fn segment_from_row(r: &rusqlite::Row) -> rusqlite::Result<Segment> {
    Ok(Segment {
        id: r.get(0)?,
        recording_id: r.get(1)?,
        start_ms: r.get(2)?,
        end_ms: r.get(3)?,
        text: r.get(4)?,
        original_text: r.get(5)?,
        confidence: r.get(6)?,
        speaker: r.get(7)?,
    })
}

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
        if version < 2 {
            conn.execute_batch(&format!("BEGIN; {SCHEMA_V2} PRAGMA user_version = 2; COMMIT;"))?;
        }
        Ok(Self { conn })
    }

    pub(crate) fn meta(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0))
            .optional()?)
    }

    pub(crate) fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn segment(&self, id: i64) -> Result<Segment> {
        self.conn
            .query_row(
                &format!("SELECT {SEGMENT_COLS} FROM segments WHERE id = ?1"),
                [id],
                segment_from_row,
            )
            .optional()?
            .ok_or(Error::SegmentNotFound(id))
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

    /// 파일 이름에서 다시 읽은 사람 이름과 녹음 시각으로 바꾼다. 실제로 바뀌었는지 돌려준다.
    pub fn set_name_and_time(
        &self,
        id: i64,
        contact: Option<&str>,
        recorded_at: &str,
    ) -> Result<bool> {
        let changed = self.conn.execute(
            "UPDATE recordings SET contact = ?2, recorded_at = ?3
             WHERE id = ?1 AND (contact IS NOT ?2 OR recorded_at IS NOT ?3)",
            params![id, contact, recorded_at],
        )?;
        Ok(changed > 0)
    }

    /// 최근 녹음부터.
    pub fn recordings(&self) -> Result<Vec<Recording>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {RECORDING_COLS} FROM recordings
             ORDER BY coalesce(recorded_at, created_at) DESC, id DESC"
        ))?;
        let rows = stmt.query_map([], recording_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn segments(&self, recording_id: i64) -> Result<Vec<Segment>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {SEGMENT_COLS} FROM segments
             WHERE recording_id = ?1 ORDER BY start_ms, id"
        ))?;
        let rows = stmt.query_map([recording_id], segment_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 글과 시각만 있는 구간을 더한다. [`Db::append_new_segments`] 참고.
    pub fn append_segments(
        &mut self,
        recording_id: i64,
        segments: &[(i64, i64, String)],
        progress_ms: i64,
    ) -> Result<Vec<Segment>> {
        let segments: Vec<NewSegment> = segments
            .iter()
            .map(|(start_ms, end_ms, text)| NewSegment {
                start_ms: *start_ms,
                end_ms: *end_ms,
                text: text.clone(),
                ..Default::default()
            })
            .collect();
        self.append_new_segments(recording_id, &segments, progress_ms)
    }

    /// 구간 추가와 진행 지점 갱신을 한 트랜잭션으로 묶는다.
    /// 중간에 꺼져도 "구간은 들어갔는데 진행 지점은 그대로"인 상태가 생기지 않는다.
    ///
    /// 단어 사전 자동 적용이 켜져 있으면 사전대로 고친 글을 저장하고
    /// 받아쓴 그대로의 글은 `original_text` 에 남긴다.
    pub fn append_new_segments(
        &mut self,
        recording_id: i64,
        segments: &[NewSegment],
        progress_ms: i64,
    ) -> Result<Vec<Segment>> {
        let dict = if self.dict_auto_apply()? {
            self.dictionary()?
        } else {
            Vec::new()
        };
        let tx = self.conn.transaction()?;
        let mut stored = Vec::with_capacity(segments.len());
        {
            let mut insert = tx.prepare(
                "INSERT INTO segments
                   (recording_id, start_ms, end_ms, text, original_text, confidence, speaker)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )?;
            for s in segments {
                let fixed = edit::apply_dictionary(&dict, &s.text);
                let (text, original_text) = match fixed {
                    Some(fixed) => (fixed, Some(s.text.clone())),
                    None => (s.text.clone(), None),
                };
                insert.execute(params![
                    recording_id,
                    s.start_ms,
                    s.end_ms,
                    text,
                    original_text,
                    s.confidence,
                    s.speaker
                ])?;
                stored.push(Segment {
                    id: tx.last_insert_rowid(),
                    recording_id,
                    start_ms: s.start_ms,
                    end_ms: s.end_ms,
                    text,
                    original_text,
                    confidence: s.confidence,
                    speaker: s.speaker.clone(),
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

    /// 녹음 하나와 받아쓴 글·북마크·태그 연결을 모두 지운다 (검색 색인은 트리거가 지운다).
    /// 원본 파일과 앱이 만든 소리 파일은 건드리지 않는다: 지운 녹음의 audio_path 를 돌려주니 부르는 쪽이 정한다.
    pub fn delete_recording(&mut self, id: i64) -> Result<Option<String>> {
        let rec = self.recording(id)?;
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM segments WHERE recording_id = ?1", [id])?;
        tx.execute("DELETE FROM bookmarks WHERE recording_id = ?1", [id])?;
        tx.execute("DELETE FROM recording_tags WHERE recording_id = ?1", [id])?;
        tx.execute("DELETE FROM recordings WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(rec.audio_path)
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
                    s.original_text, s.confidence, s.speaker,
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
                segment: segment_from_row(r)?,
                file_name: r.get(8)?,
                contact: r.get(9)?,
                recorded_at: r.get(10)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn sample(hash: &str) -> NewRecording {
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
    fn delete_recording_removes_text_and_search_index() {
        let mut db = Db::open_in_memory().unwrap();
        let (keep, _) = db.add_recording(&sample("h1")).unwrap();
        let (gone, _) = db.add_recording(&sample("h2")).unwrap();
        db.append_segments(keep, &[(0, 1000, "남길 회의실 이야기".into())], 1000).unwrap();
        db.append_segments(gone, &[(0, 1000, "지울 회의실 이야기".into())], 1000).unwrap();
        db.delete_recording(gone).unwrap();
        assert_eq!(db.recordings().unwrap().len(), 1);
        assert!(db.segments(gone).unwrap().is_empty());
        let hits = db.search("회의실", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].segment.recording_id, keep);
        assert!(db.delete_recording(gone).is_err());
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
    fn v1_database_is_migrated_without_losing_rows() {
        let path = std::env::temp_dir().join(format!(
            "ewu-migrate-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(&format!("BEGIN; {SCHEMA_V1} PRAGMA user_version = 1; COMMIT;"))
                .unwrap();
            conn.execute_batch(
                "INSERT INTO recordings (hash, source_path, file_name, duration_ms)
                   VALUES ('h', '/a.m4a', 'a.m4a', 1000);
                 INSERT INTO segments (recording_id, start_ms, end_ms, text)
                   VALUES (1, 0, 1000, '예전에 받아쓴 회의실 이야기');",
            )
            .unwrap();
        }
        {
            let db = Db::open(&path).unwrap();
            let segs = db.segments(1).unwrap();
            assert_eq!(segs.len(), 1);
            assert_eq!(segs[0].text, "예전에 받아쓴 회의실 이야기");
            assert_eq!(segs[0].confidence, None);
            assert_eq!(segs[0].original_text, None);
            assert_eq!(db.search("회의실", 10).unwrap().len(), 1);
            db.attach_tag(1, "업무").unwrap();
        }
        // 다시 열어도 마이그레이션을 되풀이하지 않는다.
        let db = Db::open(&path).unwrap();
        assert_eq!(db.tags_for(1).unwrap(), vec!["업무".to_string()]);
        drop(db);
        for suffix in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
    }

    #[test]
    fn missing_recording_is_reported() {
        let db = Db::open_in_memory().unwrap();
        assert!(matches!(db.recording(7), Err(Error::NotFound(7))));
    }
}
