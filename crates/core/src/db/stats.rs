//! 상대방별 집계와 일별 통화 수.

use super::Db;
use crate::error::Result;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ContactStat {
    /// 상대방 이름(번호). 없으면 파일명. [`RecordingFilter::contact`] 에 그대로 넣을 수 있다.
    ///
    /// [`RecordingFilter::contact`]: super::RecordingFilter::contact
    pub name: String,
    /// 파일명에서 상대방을 알아냈는지 (false면 `name` 은 파일명)
    pub is_contact: bool,
    pub recordings: i64,
    pub total_ms: i64,
    /// 마지막 통화 시각 `YYYY-MM-DD HH:MM:SS`
    pub last_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct DayCount {
    /// `YYYY-MM-DD`
    pub date: String,
    pub count: i64,
    pub total_ms: i64,
}

impl Db {
    /// 상대방별 통화 수·총 길이·마지막 통화, 최근에 통화한 순.
    pub fn contact_stats(&self) -> Result<Vec<ContactStat>> {
        let mut stmt = self.conn.prepare(
            "SELECT coalesce(contact, file_name) AS name, max(contact IS NOT NULL),
                    count(*), sum(duration_ms), max(coalesce(recorded_at, created_at)) AS last
             FROM recordings GROUP BY name ORDER BY last DESC, name",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(ContactStat {
                name: r.get(0)?,
                is_contact: r.get(1)?,
                recordings: r.get(2)?,
                total_ms: r.get(3)?,
                last_at: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 날짜별 통화 수(달력용). `from`/`to` 는 `YYYY-MM-DD`(포함), None이면 끝없음.
    pub fn daily_counts(&self, from: Option<&str>, to: Option<&str>) -> Result<Vec<DayCount>> {
        let mut stmt = self.conn.prepare(
            "SELECT substr(coalesce(recorded_at, created_at), 1, 10) AS day,
                    count(*), sum(duration_ms)
             FROM recordings
             WHERE (?1 IS NULL OR day >= ?1) AND (?2 IS NULL OR day <= ?2)
             GROUP BY day ORDER BY day",
        )?;
        let rows = stmt.query_map(rusqlite::params![from, to], |r| {
            Ok(DayCount {
                date: r.get(0)?,
                count: r.get(1)?,
                total_ms: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
}

#[cfg(test)]
mod tests {
    use crate::db::tests::sample;
    use crate::db::*;

    fn add(db: &Db, hash: &str, contact: Option<&str>, at: &str, ms: i64) {
        let mut n = sample(hash);
        n.contact = contact.map(Into::into);
        n.file_name = format!("{hash}.m4a");
        n.recorded_at = Some(at.into());
        n.duration_ms = ms;
        db.add_recording(&n).unwrap();
    }

    #[test]
    fn per_contact_and_per_day() {
        let db = Db::open_in_memory().unwrap();
        add(&db, "a", Some("엄마"), "2024-03-01 10:00:00", 60_000);
        add(&db, "b", Some("엄마"), "2024-03-05 09:00:00", 30_000);
        add(&db, "c", None, "2024-03-05 20:00:00", 10_000);

        let stats = db.contact_stats().unwrap();
        assert_eq!(stats.len(), 2);
        assert_eq!(stats[0].name, "c.m4a");
        assert!(!stats[0].is_contact);
        let mom = &stats[1];
        assert_eq!((mom.recordings, mom.total_ms), (2, 90_000));
        assert!(mom.is_contact);
        assert_eq!(mom.last_at.as_deref(), Some("2024-03-05 09:00:00"));

        let days = db.daily_counts(None, None).unwrap();
        assert_eq!(days.len(), 2);
        assert_eq!((days[1].date.as_str(), days[1].count, days[1].total_ms), ("2024-03-05", 2, 40_000));
        assert_eq!(db.daily_counts(Some("2024-03-02"), None).unwrap().len(), 1);
        assert_eq!(db.daily_counts(None, Some("2024-03-01")).unwrap().len(), 1);
    }
}
