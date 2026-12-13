//! 북마크(메모)와 태그.

use rusqlite::{OptionalExtension, params};

use super::{Db, Recording};
use crate::error::{Error, Result};

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Bookmark {
    pub id: i64,
    pub recording_id: i64,
    /// 통화 안의 시각(ms)
    pub at_ms: i64,
    pub note: String,
    /// UTC, `YYYY-MM-DD HH:MM:SS`
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct TagCount {
    pub name: String,
    /// 이 태그가 붙은 통화 수
    pub count: i64,
}

const BOOKMARK_COLS: &str = "id, recording_id, at_ms, note, created_at, updated_at";

fn bookmark_from_row(r: &rusqlite::Row) -> rusqlite::Result<Bookmark> {
    Ok(Bookmark {
        id: r.get(0)?,
        recording_id: r.get(1)?,
        at_ms: r.get(2)?,
        note: r.get(3)?,
        created_at: r.get(4)?,
        updated_at: r.get(5)?,
    })
}

fn clean_tag(name: &str) -> Result<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return Err(Error::Invalid("태그 이름이 비어 있습니다".into()));
    }
    Ok(name)
}

impl Db {
    // ---------- 북마크 ----------

    pub fn add_bookmark(&self, recording_id: i64, at_ms: i64, note: &str) -> Result<Bookmark> {
        self.recording(recording_id)?;
        self.conn.execute(
            "INSERT INTO bookmarks (recording_id, at_ms, note) VALUES (?1, ?2, ?3)",
            params![recording_id, at_ms.max(0), note],
        )?;
        self.bookmark(self.conn.last_insert_rowid())
    }

    pub fn bookmark(&self, id: i64) -> Result<Bookmark> {
        self.conn
            .query_row(
                &format!("SELECT {BOOKMARK_COLS} FROM bookmarks WHERE id = ?1"),
                [id],
                bookmark_from_row,
            )
            .optional()?
            .ok_or_else(|| Error::Missing(format!("북마크 {id}")))
    }

    /// 메모 글이나 시각을 고친다. None인 값은 그대로 둔다.
    pub fn update_bookmark(
        &self,
        id: i64,
        at_ms: Option<i64>,
        note: Option<&str>,
    ) -> Result<Bookmark> {
        let changed = self.conn.execute(
            "UPDATE bookmarks SET at_ms = coalesce(?2, at_ms), note = coalesce(?3, note),
                    updated_at = datetime('now')
             WHERE id = ?1",
            params![id, at_ms.map(|v| v.max(0)), note],
        )?;
        if changed == 0 {
            return Err(Error::Missing(format!("북마크 {id}")));
        }
        self.bookmark(id)
    }

    pub fn delete_bookmark(&self, id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM bookmarks WHERE id = ?1", [id])?;
        Ok(())
    }

    /// 통화 하나의 북마크, 시각 순.
    pub fn bookmarks(&self, recording_id: i64) -> Result<Vec<Bookmark>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {BOOKMARK_COLS} FROM bookmarks WHERE recording_id = ?1 ORDER BY at_ms, id"
        ))?;
        let rows = stmt.query_map([recording_id], bookmark_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    // ---------- 태그 ----------

    /// 태그를 붙인다. 처음 쓰는 이름이면 태그를 만든다. 대소문자는 가리지 않는다.
    pub fn attach_tag(&self, recording_id: i64, name: &str) -> Result<()> {
        let name = clean_tag(name)?;
        self.recording(recording_id)?;
        self.conn
            .execute("INSERT OR IGNORE INTO tags (name) VALUES (?1)", [&name])?;
        self.conn.execute(
            "INSERT OR IGNORE INTO recording_tags (recording_id, tag_id)
             SELECT ?1, id FROM tags WHERE name = ?2",
            params![recording_id, name],
        )?;
        Ok(())
    }

    /// 태그를 뗀다. 더 붙은 통화가 없는 태그는 지운다.
    pub fn detach_tag(&self, recording_id: i64, name: &str) -> Result<()> {
        let name = clean_tag(name)?;
        self.conn.execute(
            "DELETE FROM recording_tags
             WHERE recording_id = ?1 AND tag_id IN (SELECT id FROM tags WHERE name = ?2)",
            params![recording_id, name],
        )?;
        self.conn.execute(
            "DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM recording_tags)",
            [],
        )?;
        Ok(())
    }

    pub fn tags_for(&self, recording_id: i64) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT t.name FROM tags t JOIN recording_tags rt ON rt.tag_id = t.id
             WHERE rt.recording_id = ?1 ORDER BY t.name",
        )?;
        let rows = stmt.query_map([recording_id], |r| r.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 모든 통화의 (통화 id, 태그) 쌍. 목록 화면에서 한 번에 칩을 그릴 때 쓴다.
    pub fn all_recording_tags(&self) -> Result<Vec<(i64, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT rt.recording_id, t.name FROM recording_tags rt JOIN tags t ON t.id = rt.tag_id
             ORDER BY rt.recording_id, t.name",
        )?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 전체 태그와 붙은 통화 수, 많이 쓴 순.
    pub fn tag_counts(&self) -> Result<Vec<TagCount>> {
        let mut stmt = self.conn.prepare(
            "SELECT t.name, count(rt.recording_id) AS n FROM tags t
             LEFT JOIN recording_tags rt ON rt.tag_id = t.id
             GROUP BY t.id ORDER BY n DESC, t.name",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(TagCount {
                name: r.get(0)?,
                count: r.get(1)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 주어진 태그가 모두 붙은 통화, 최근 순.
    pub fn recordings_with_tags(&self, tags: &[String]) -> Result<Vec<Recording>> {
        self.recordings_filtered(&super::RecordingFilter {
            tags: tags.to_vec(),
            ..Default::default()
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::db::tests::sample;
    use crate::db::*;

    #[test]
    fn bookmarks_add_update_delete_list() {
        let db = Db::open_in_memory().unwrap();
        let (id, _) = db.add_recording(&sample("h")).unwrap();
        let b2 = db.add_bookmark(id, 20_000, "계약 금액").unwrap();
        let b1 = db.add_bookmark(id, 5_000, "").unwrap();
        let list = db.bookmarks(id).unwrap();
        assert_eq!(list.iter().map(|b| b.id).collect::<Vec<_>>(), vec![b1.id, b2.id]);

        let b1 = db.update_bookmark(b1.id, None, Some("인사")).unwrap();
        assert_eq!((b1.at_ms, b1.note.as_str()), (5_000, "인사"));
        let b1 = db.update_bookmark(b1.id, Some(6_000), None).unwrap();
        assert_eq!((b1.at_ms, b1.note.as_str()), (6_000, "인사"));

        db.delete_bookmark(b2.id).unwrap();
        assert_eq!(db.bookmarks(id).unwrap().len(), 1);
        assert!(db.update_bookmark(b2.id, None, Some("x")).is_err());
        assert!(db.add_bookmark(999, 0, "").is_err());
    }

    #[test]
    fn tags_attach_detach_count_filter() {
        let db = Db::open_in_memory().unwrap();
        let (a, _) = db.add_recording(&sample("a")).unwrap();
        let (b, _) = db.add_recording(&sample("b")).unwrap();
        db.attach_tag(a, "업무").unwrap();
        db.attach_tag(a, " 업무 ").unwrap(); // 같은 태그 두 번
        db.attach_tag(a, "계약").unwrap();
        db.attach_tag(b, "업무").unwrap();
        db.attach_tag(b, "Family").unwrap();
        db.attach_tag(b, "family").unwrap(); // 대소문자 무시
        assert!(db.attach_tag(a, "  ").is_err());

        assert_eq!(db.tags_for(a).unwrap(), vec!["계약", "업무"]);
        assert_eq!(db.tags_for(b).unwrap(), vec!["Family", "업무"]);
        let counts = db.tag_counts().unwrap();
        assert_eq!(counts[0], TagCount { name: "업무".into(), count: 2 });
        assert_eq!(counts.len(), 3);

        let ids = |v: Vec<Recording>| v.into_iter().map(|r| r.id).collect::<Vec<_>>();
        assert_eq!(ids(db.recordings_with_tags(&["업무".into()]).unwrap()).len(), 2);
        assert_eq!(
            ids(db.recordings_with_tags(&["업무".into(), "계약".into()]).unwrap()),
            vec![a]
        );
        assert_eq!(db.all_recording_tags().unwrap().len(), 4);

        db.detach_tag(a, "계약").unwrap();
        assert_eq!(db.tags_for(a).unwrap(), vec!["업무"]);
        // 아무 데도 안 붙은 태그는 목록에서 사라진다.
        assert!(db.tag_counts().unwrap().iter().all(|t| t.name != "계약"));
    }
}
