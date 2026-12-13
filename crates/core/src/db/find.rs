//! 필터 검색(통화별 묶음), 검색 결과 맥락, 통화 목록 거르기.

use rusqlite::{params, params_from_iter, types::Value};

use super::{Db, RECORDING_COLS, Recording, SEGMENT_COLS, Segment, recording_from_row, segment_from_row};
use crate::error::Result;

/// 통화 목록을 거르는 조건. 비어 있는 칸은 조건이 없다는 뜻이다.
#[derive(Debug, Clone, PartialEq, Default, serde::Deserialize)]
#[serde(default)]
pub struct RecordingFilter {
    /// 상대방. `contact` 가 없는 통화는 파일명으로 맞춘다 ([`ContactStat::name`] 과 같은 값).
    ///
    /// [`ContactStat::name`]: super::ContactStat::name
    pub contact: Option<String>,
    /// 이 날부터(포함), `YYYY-MM-DD`
    pub from: Option<String>,
    /// 이 날까지(포함), `YYYY-MM-DD`
    pub to: Option<String>,
    /// 모두 붙어 있어야 하는 태그
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Default, serde::Deserialize)]
#[serde(default)]
pub struct SearchQuery {
    pub query: String,
    /// true: 입력 전체(띄어쓰기 포함)가 그대로 들어 있는 행.
    /// false: 띄어쓰기로 나눈 낱말이 모두 들어 있는 행(순서·위치 무관).
    pub exact: bool,
    #[serde(flatten)]
    pub filter: RecordingFilter,
    /// 최대 통화 수. 없으면 [`DEFAULT_GROUPS`].
    pub limit: Option<i64>,
}

pub const DEFAULT_GROUPS: i64 = 200;
/// 한 번에 모으는 일치 행의 최대 수.
pub const MAX_MATCHES: i64 = 5000;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct SearchMatch {
    pub segment: Segment,
    /// 통화 안에서의 위치 비율 0~1 (start_ms / duration_ms)
    pub position: f64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct SearchGroup {
    pub recording: Recording,
    pub match_count: i64,
    /// 시각 순
    pub matches: Vec<SearchMatch>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct SearchResults {
    /// 최근 통화부터
    pub groups: Vec<SearchGroup>,
    /// 모은 일치 행 수
    pub total_matches: i64,
    /// [`MAX_MATCHES`] 나 통화 수 제한에 걸려 잘렸는지
    pub truncated: bool,
}

const DAY_EXPR: &str = "substr(coalesce(r.recorded_at, r.created_at), 1, 10)";

fn push(args: &mut Vec<Value>, v: Value) -> String {
    args.push(v);
    format!("?{}", args.len())
}

/// 별칭 `r` (recordings) 에 대한 조건들.
fn filter_conditions(f: &RecordingFilter, args: &mut Vec<Value>) -> Vec<String> {
    let mut conds = Vec::new();
    if let Some(c) = f.contact.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        let p = push(args, Value::Text(c.to_string()));
        conds.push(format!("coalesce(r.contact, r.file_name) = {p}"));
    }
    if let Some(d) = f.from.as_deref().filter(|d| !d.is_empty()) {
        let p = push(args, Value::Text(d.to_string()));
        conds.push(format!("{DAY_EXPR} >= {p}"));
    }
    if let Some(d) = f.to.as_deref().filter(|d| !d.is_empty()) {
        let p = push(args, Value::Text(d.to_string()));
        conds.push(format!("{DAY_EXPR} <= {p}"));
    }
    let tags: Vec<&str> = f
        .tags
        .iter()
        .map(|t| t.trim())
        .filter(|t| !t.is_empty())
        .collect();
    if !tags.is_empty() {
        let ps: Vec<String> = tags
            .iter()
            .map(|t| push(args, Value::Text(t.to_string())))
            .collect();
        let n = push(args, Value::Integer(tags.len() as i64));
        conds.push(format!(
            "r.id IN (SELECT rt.recording_id FROM recording_tags rt JOIN tags t ON t.id = rt.tag_id
                      WHERE t.name IN ({}) GROUP BY rt.recording_id
                      HAVING count(DISTINCT t.id) = {n})",
            ps.join(", ")
        ));
    }
    conds
}

/// 낱말 하나의 조건. 3글자 이상은 FTS(trigram), 짧으면 LIKE.
fn term_condition(term: &str, args: &mut Vec<Value>) -> String {
    if term.chars().count() >= 3 {
        // 따옴표로 감싸 FTS 연산자가 아니라 문구 그대로 찾는다.
        let p = push(args, Value::Text(format!("\"{}\"", term.replace('"', "\"\""))));
        format!("s.id IN (SELECT rowid FROM segments_fts WHERE segments_fts MATCH {p})")
    } else {
        let escaped = term
            .replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_");
        let p = push(args, Value::Text(format!("%{escaped}%")));
        format!("s.text LIKE {p} ESCAPE '\\'")
    }
}

fn prefixed(cols: &str, alias: &str) -> String {
    cols.split(',')
        .map(|c| format!("{alias}.{}", c.trim()))
        .collect::<Vec<_>>()
        .join(", ")
}

impl Db {
    /// 조건에 맞는 통화, 최근 순.
    pub fn recordings_filtered(&self, filter: &RecordingFilter) -> Result<Vec<Recording>> {
        let mut args = Vec::new();
        let conds = filter_conditions(filter, &mut args);
        let where_ = if conds.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", conds.join(" AND "))
        };
        let sql = format!(
            "SELECT {} FROM recordings r {where_}
             ORDER BY coalesce(r.recorded_at, r.created_at) DESC, r.id DESC",
            prefixed(RECORDING_COLS, "r")
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args), recording_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 필터 검색. 결과는 통화별로 묶인다.
    pub fn search_grouped(&self, q: &SearchQuery) -> Result<SearchResults> {
        let mut results = SearchResults {
            groups: Vec::new(),
            total_matches: 0,
            truncated: false,
        };
        let query = q.query.trim();
        let terms: Vec<&str> = if q.exact {
            vec![query]
        } else {
            query.split_whitespace().collect()
        };
        if query.is_empty() {
            return Ok(results);
        }
        let mut args = Vec::new();
        let mut conds: Vec<String> = terms.iter().map(|t| term_condition(t, &mut args)).collect();
        conds.extend(filter_conditions(&q.filter, &mut args));
        let limit = push(&mut args, Value::Integer(MAX_MATCHES + 1));
        let sql = format!(
            "SELECT {} FROM segments s JOIN recordings r ON r.id = s.recording_id
             WHERE {}
             ORDER BY coalesce(r.recorded_at, r.created_at) DESC, r.id DESC, s.start_ms, s.id
             LIMIT {limit}",
            prefixed(SEGMENT_COLS, "s"),
            conds.join(" AND ")
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let mut segments: Vec<Segment> = stmt
            .query_map(params_from_iter(args), segment_from_row)?
            .collect::<rusqlite::Result<_>>()?;
        if segments.len() as i64 > MAX_MATCHES {
            segments.truncate(MAX_MATCHES as usize);
            results.truncated = true;
        }

        let max_groups = q.limit.unwrap_or(DEFAULT_GROUPS).max(1) as usize;
        for seg in segments {
            let same = results
                .groups
                .last()
                .is_some_and(|g| g.recording.id == seg.recording_id);
            if !same {
                if results.groups.len() == max_groups {
                    results.truncated = true;
                    break;
                }
                results.groups.push(SearchGroup {
                    recording: self.recording(seg.recording_id)?,
                    match_count: 0,
                    matches: Vec::new(),
                });
            }
            let g = results.groups.last_mut().expect("방금 넣었다");
            let duration = g.recording.duration_ms;
            let position = if duration > 0 {
                (seg.start_ms as f64 / duration as f64).clamp(0.0, 1.0)
            } else {
                0.0
            };
            g.match_count += 1;
            g.matches.push(SearchMatch {
                segment: seg,
                position,
            });
            results.total_matches += 1;
        }
        Ok(results)
    }

    /// 행 하나와 그 앞뒤 `n` 행씩(같은 통화 안), 시각 순.
    pub fn segment_context(&self, segment_id: i64, n: i64) -> Result<Vec<Segment>> {
        let seg = self.segment(segment_id)?;
        let n = n.max(0);
        let side = |cmp: &str, dir: &str| -> Result<Vec<Segment>> {
            let mut stmt = self.conn.prepare(&format!(
                "SELECT {SEGMENT_COLS} FROM segments
                 WHERE recording_id = ?1 AND (start_ms {cmp} ?2 OR (start_ms = ?2 AND id {cmp} ?3))
                 ORDER BY start_ms {dir}, id {dir} LIMIT ?4"
            ))?;
            let rows = stmt.query_map(
                params![seg.recording_id, seg.start_ms, seg.id, n],
                segment_from_row,
            )?;
            Ok(rows.collect::<rusqlite::Result<_>>()?)
        };
        let mut out = side("<", "DESC")?;
        out.reverse();
        out.push(seg.clone());
        out.extend(side(">", "ASC")?);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use crate::db::tests::sample;
    use crate::db::*;

    fn rec(db: &mut Db, hash: &str, contact: Option<&str>, at: &str, lines: &[&str]) -> i64 {
        let mut n = sample(hash);
        n.contact = contact.map(Into::into);
        n.file_name = format!("{hash}.m4a");
        n.recorded_at = Some(at.into());
        n.duration_ms = lines.len() as i64 * 1000;
        let (id, _) = db.add_recording(&n).unwrap();
        let rows: Vec<(i64, i64, String)> = lines
            .iter()
            .enumerate()
            .map(|(i, t)| (i as i64 * 1000, i as i64 * 1000 + 1000, t.to_string()))
            .collect();
        db.append_segments(id, &rows, 0).unwrap();
        id
    }

    fn q(query: &str) -> SearchQuery {
        SearchQuery {
            query: query.into(),
            ..Default::default()
        }
    }

    #[test]
    fn grouped_search_with_positions_and_filters() {
        let mut db = Db::open_in_memory().unwrap();
        let a = rec(
            &mut db,
            "a",
            Some("홍길동"),
            "2024-12-13 15:30:00",
            &["회의실 예약했어요", "네", "회의실에서 봐요", "끝"],
        );
        let b = rec(&mut db, "b", None, "2025-01-02 09:00:00", &["내일 회의실 어때", "좋아"]);
        db.attach_tag(b, "업무").unwrap();

        let r = db.search_grouped(&q("회의실")).unwrap();
        assert_eq!(r.total_matches, 3);
        assert!(!r.truncated);
        // 최근 통화 먼저
        assert_eq!(r.groups[0].recording.id, b);
        assert_eq!(r.groups[1].recording.id, a);
        assert_eq!(r.groups[1].match_count, 2);
        assert_eq!(r.groups[1].matches[0].position, 0.0);
        assert_eq!(r.groups[1].matches[1].position, 0.5);

        // 상대방: 이름, 없으면 파일명
        let mut qq = q("회의실");
        qq.filter.contact = Some("홍길동".into());
        assert_eq!(db.search_grouped(&qq).unwrap().groups.len(), 1);
        qq.filter.contact = Some("b.m4a".into());
        assert_eq!(db.search_grouped(&qq).unwrap().groups[0].recording.id, b);

        // 기간
        let mut qq = q("회의실");
        qq.filter.from = Some("2025-01-01".into());
        assert_eq!(db.search_grouped(&qq).unwrap().groups.len(), 1);
        qq.filter.from = Some("2024-12-13".into());
        qq.filter.to = Some("2024-12-13".into());
        assert_eq!(db.search_grouped(&qq).unwrap().groups[0].recording.id, a);

        // 태그
        let mut qq = q("회의실");
        qq.filter.tags = vec!["업무".into()];
        assert_eq!(db.search_grouped(&qq).unwrap().total_matches, 1);

        // 낱말 모두 vs 정확히 일치
        assert_eq!(db.search_grouped(&q("봐요 회의실")).unwrap().total_matches, 1);
        let mut qq = q("봐요 회의실");
        qq.exact = true;
        assert_eq!(db.search_grouped(&qq).unwrap().total_matches, 0);
        let mut qq = q("회의실에서 봐");
        qq.exact = true;
        assert_eq!(db.search_grouped(&qq).unwrap().total_matches, 1);

        // 짧은 말(LIKE), 특수문자, 빈 입력
        assert_eq!(db.search_grouped(&q("좋아")).unwrap().total_matches, 1);
        assert_eq!(db.search_grouped(&q("%")).unwrap().total_matches, 0);
        assert_eq!(db.search_grouped(&q("  ")).unwrap().total_matches, 0);
        assert_eq!(db.search_grouped(&q("회의실\" OR *")).unwrap().total_matches, 0);

        // 통화 수 제한
        let mut qq = q("회의실");
        qq.limit = Some(1);
        let r = db.search_grouped(&qq).unwrap();
        assert_eq!(r.groups.len(), 1);
        assert!(r.truncated);
    }

    #[test]
    fn context_around_a_segment() {
        let mut db = Db::open_in_memory().unwrap();
        let a = rec(&mut db, "a", None, "2024-01-01 00:00:00", &["0", "1", "2", "3", "4", "5"]);
        let segs = db.segments(a).unwrap();
        let ctx = db.segment_context(segs[3].id, 2).unwrap();
        let texts: Vec<&str> = ctx.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(texts, vec!["1", "2", "3", "4", "5"]);
        let ctx = db.segment_context(segs[0].id, 1).unwrap();
        assert_eq!(ctx.len(), 2);
        assert_eq!(db.segment_context(segs[5].id, 0).unwrap().len(), 1);
    }

    #[test]
    fn filtered_recording_list() {
        let mut db = Db::open_in_memory().unwrap();
        let a = rec(&mut db, "a", Some("엄마"), "2024-03-01 10:00:00", &["x"]);
        let _b = rec(&mut db, "b", Some("아빠"), "2024-03-02 10:00:00", &["x"]);
        let f = RecordingFilter {
            contact: Some("엄마".into()),
            ..Default::default()
        };
        let list = db.recordings_filtered(&f).unwrap();
        assert_eq!(list.iter().map(|r| r.id).collect::<Vec<_>>(), vec![a]);
        assert_eq!(db.recordings_filtered(&RecordingFilter::default()).unwrap().len(), 2);
    }
}
