//! 행 텍스트 수정(원문 보존), 단어 교체 사전, 찾아 바꾸기.

use std::collections::BTreeMap;

use rusqlite::{OptionalExtension, params, params_from_iter, types::Value};

use super::{Db, Segment};
use crate::error::{Error, Result};

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct DictEntry {
    pub id: i64,
    /// 틀린 말(받아쓰기에 나오는 글)
    pub wrong: String,
    /// 바른 말
    pub right: String,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct DictPreviewItem {
    pub id: i64,
    pub wrong: String,
    pub right: String,
    /// 이 항목 때문에 바뀌는 행 수
    pub segments: i64,
    /// 바뀌는 곳의 수
    pub occurrences: i64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct DictPreview {
    /// 하나라도 바뀌는 행 수(항목끼리 겹쳐도 한 번만 센다)
    pub segments: i64,
    pub items: Vec<DictPreviewItem>,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ReplaceSample {
    pub segment_id: i64,
    pub recording_id: i64,
    pub start_ms: i64,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ReplacePreview {
    /// 바뀌는 행 수
    pub segments: i64,
    /// 바뀌는 곳의 수
    pub occurrences: i64,
    /// 앞쪽 몇 개의 바뀌기 전/후 (최대 [`PREVIEW_SAMPLES`]개)
    pub samples: Vec<ReplaceSample>,
}

pub const PREVIEW_SAMPLES: usize = 50;
const AUTO_APPLY_KEY: &str = "dict_auto_apply";

/// 사전을 차례로 적용한다. 긴 말부터 바꿔 짧은 말이 긴 말의 일부를 먼저 먹지 않게 한다.
/// 바뀐 것이 없으면 None.
pub(crate) fn apply_dictionary(dict: &[DictEntry], text: &str) -> Option<String> {
    apply_counted(dict, text).map(|(t, _)| t)
}

/// 바뀐 글과, 항목 id별 바꾼 횟수.
fn apply_counted(dict: &[DictEntry], text: &str) -> Option<(String, Vec<(i64, i64)>)> {
    let mut out = text.to_string();
    let mut counts = Vec::new();
    for e in ordered(dict) {
        let n = out.matches(e.wrong.as_str()).count() as i64;
        if n > 0 {
            out = out.replace(e.wrong.as_str(), &e.right);
            counts.push((e.id, n));
        }
    }
    (out != text).then_some((out, counts))
}

fn ordered(dict: &[DictEntry]) -> Vec<&DictEntry> {
    let mut v: Vec<&DictEntry> = dict.iter().filter(|e| !e.wrong.is_empty()).collect();
    v.sort_by(|a, b| b.wrong.chars().count().cmp(&a.wrong.chars().count()).then(a.id.cmp(&b.id)));
    v
}

fn check_pair(wrong: &str, right: &str) -> Result<(String, String)> {
    let wrong = wrong.trim();
    let right = right.trim();
    if wrong.is_empty() {
        return Err(Error::Invalid("틀린 말이 비어 있습니다".into()));
    }
    if wrong == right {
        return Err(Error::Invalid("틀린 말과 바른 말이 같습니다".into()));
    }
    Ok((wrong.to_string(), right.to_string()))
}

/// 행 글을 바꾸는 UPDATE. 처음 고칠 때만 원문을 남기고, 원문과 같아지면 원문 칸을 비운다.
const SET_TEXT_SQL: &str = "UPDATE segments SET
       original_text = CASE WHEN ?2 = coalesce(original_text, text) THEN NULL
                            ELSE coalesce(original_text, text) END,
       text = ?2
     WHERE id = ?1";

impl Db {
    // ---------- 행 수정 ----------

    /// 행 글을 고친다. 처음 받아쓴 글은 `original_text` 에 남는다.
    pub fn edit_segment(&self, id: i64, text: &str) -> Result<Segment> {
        self.segment(id)?;
        self.conn.execute(SET_TEXT_SQL, params![id, text.trim()])?;
        self.segment(id)
    }

    /// 고친 글을 버리고 받아쓴 원문으로 되돌린다.
    pub fn revert_segment(&self, id: i64) -> Result<Segment> {
        self.segment(id)?;
        self.conn.execute(
            "UPDATE segments SET text = coalesce(original_text, text), original_text = NULL
             WHERE id = ?1 AND original_text IS NOT NULL",
            [id],
        )?;
        self.segment(id)
    }

    // ---------- 화자 ----------

    /// 행 하나의 화자를 직접 정한다. `speaker`: "me" | "other" | None(모름).
    pub fn set_segment_speaker(&self, id: i64, speaker: Option<&str>) -> Result<Segment> {
        if let Some(s) = speaker {
            if s != crate::speaker::ME && s != crate::speaker::OTHER {
                return Err(Error::Invalid(format!("화자는 me 또는 other: {s}")));
            }
        }
        self.segment(id)?;
        self.conn
            .execute("UPDATE segments SET speaker = ?2 WHERE id = ?1", params![id, speaker])?;
        self.segment(id)
    }

    /// 통화 하나의 나/상대방을 맞바꾼다(채널 가정이 틀렸을 때). 바뀐 행 수.
    pub fn swap_speakers(&self, recording_id: i64) -> Result<i64> {
        Ok(self.conn.execute(
            "UPDATE segments SET speaker = CASE speaker WHEN 'me' THEN 'other' ELSE 'me' END
             WHERE recording_id = ?1 AND speaker IN ('me', 'other')",
            [recording_id],
        )? as i64)
    }

    // ---------- 단어 사전 ----------

    pub fn dictionary(&self) -> Result<Vec<DictEntry>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, wrong_text, right_text FROM dictionary ORDER BY id")?;
        let rows = stmt.query_map([], |r| {
            Ok(DictEntry {
                id: r.get(0)?,
                wrong: r.get(1)?,
                right: r.get(2)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    fn dict_entry(&self, id: i64) -> Result<DictEntry> {
        self.conn
            .query_row(
                "SELECT id, wrong_text, right_text FROM dictionary WHERE id = ?1",
                [id],
                |r| {
                    Ok(DictEntry {
                        id: r.get(0)?,
                        wrong: r.get(1)?,
                        right: r.get(2)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| Error::Missing(format!("사전 항목 {id}")))
    }

    /// 항목을 더한다. 같은 틀린 말이 이미 있으면 바른 말만 바꾼다.
    pub fn add_dict_entry(&self, wrong: &str, right: &str) -> Result<DictEntry> {
        let (wrong, right) = check_pair(wrong, right)?;
        self.conn.execute(
            "INSERT INTO dictionary (wrong_text, right_text) VALUES (?1, ?2)
             ON CONFLICT(wrong_text) DO UPDATE SET right_text = excluded.right_text",
            params![wrong, right],
        )?;
        let id = self.conn.query_row(
            "SELECT id FROM dictionary WHERE wrong_text = ?1",
            [&wrong],
            |r| r.get(0),
        )?;
        self.dict_entry(id)
    }

    pub fn update_dict_entry(&self, id: i64, wrong: &str, right: &str) -> Result<DictEntry> {
        let (wrong, right) = check_pair(wrong, right)?;
        let changed = self.conn.execute(
            "UPDATE dictionary SET wrong_text = ?2, right_text = ?3 WHERE id = ?1",
            params![id, wrong, right],
        );
        match changed {
            Ok(0) => Err(Error::Missing(format!("사전 항목 {id}"))),
            Ok(_) => self.dict_entry(id),
            Err(rusqlite::Error::SqliteFailure(e, _))
                if e.code == rusqlite::ErrorCode::ConstraintViolation =>
            {
                Err(Error::Invalid(format!("'{wrong}' 항목이 이미 있습니다")))
            }
            Err(e) => Err(e.into()),
        }
    }

    pub fn delete_dict_entry(&self, id: i64) -> Result<()> {
        self.conn.execute("DELETE FROM dictionary WHERE id = ?1", [id])?;
        Ok(())
    }

    /// 새로 받아쓴 행에 사전을 자동으로 적용하는지. 기본은 켜짐.
    pub fn dict_auto_apply(&self) -> Result<bool> {
        Ok(self.meta(AUTO_APPLY_KEY)?.is_none_or(|v| v == "1"))
    }

    pub fn set_dict_auto_apply(&self, on: bool) -> Result<()> {
        self.set_meta(AUTO_APPLY_KEY, if on { "1" } else { "0" })
    }

    /// 사전 항목 중 하나라도 들어 있는 행. `recording_id` 가 있으면 그 통화만.
    fn dict_candidates(
        &self,
        dict: &[DictEntry],
        recording_id: Option<i64>,
    ) -> Result<Vec<(i64, String)>> {
        let entries = ordered(dict);
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        let mut args: Vec<Value> = entries.iter().map(|e| Value::Text(e.wrong.clone())).collect();
        let any = (1..=entries.len())
            .map(|i| format!("instr(text, ?{i}) > 0"))
            .collect::<Vec<_>>()
            .join(" OR ");
        let mut sql = format!("SELECT id, text FROM segments WHERE ({any})");
        if let Some(rid) = recording_id {
            args.push(Value::Integer(rid));
            sql.push_str(&format!(" AND recording_id = ?{}", args.len()));
        }
        sql.push_str(" ORDER BY id");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(args), |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 사전을 기존 행에 적용하면 무엇이 얼마나 바뀌는지.
    pub fn dict_preview(&self, recording_id: Option<i64>) -> Result<DictPreview> {
        let dict = self.dictionary()?;
        let mut per: BTreeMap<i64, (i64, i64)> = BTreeMap::new();
        let mut segments = 0;
        for (_, text) in self.dict_candidates(&dict, recording_id)? {
            if let Some((_, counts)) = apply_counted(&dict, &text) {
                segments += 1;
                for (id, n) in counts {
                    let e = per.entry(id).or_default();
                    e.0 += 1;
                    e.1 += n;
                }
            }
        }
        let items = dict
            .into_iter()
            .map(|e| {
                let (segments, occurrences) = per.get(&e.id).copied().unwrap_or_default();
                DictPreviewItem {
                    id: e.id,
                    wrong: e.wrong,
                    right: e.right,
                    segments,
                    occurrences,
                }
            })
            .collect();
        Ok(DictPreview { segments, items })
    }

    /// 사전을 기존 행에 적용한다. 바뀐 행 수를 돌려준다. 원문은 남는다.
    pub fn dict_apply(&mut self, recording_id: Option<i64>) -> Result<i64> {
        let dict = self.dictionary()?;
        let changes: Vec<(i64, String)> = self
            .dict_candidates(&dict, recording_id)?
            .into_iter()
            .filter_map(|(id, text)| apply_dictionary(&dict, &text).map(|t| (id, t)))
            .collect();
        self.set_texts(&changes)
    }

    fn set_texts(&mut self, changes: &[(i64, String)]) -> Result<i64> {
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(SET_TEXT_SQL)?;
            for (id, text) in changes {
                stmt.execute(params![id, text])?;
            }
        }
        tx.commit()?;
        Ok(changes.len() as i64)
    }

    // ---------- 찾아 바꾸기 ----------

    fn replace_candidates(
        &self,
        find: &str,
        recording_id: Option<i64>,
    ) -> Result<Vec<(i64, i64, i64, String)>> {
        if find.is_empty() {
            return Err(Error::Invalid("찾을 말이 비어 있습니다".into()));
        }
        let mut stmt = self.conn.prepare(
            "SELECT s.id, s.recording_id, s.start_ms, s.text FROM segments s
             JOIN recordings r ON r.id = s.recording_id
             WHERE instr(s.text, ?1) > 0 AND (?2 IS NULL OR s.recording_id = ?2)
             ORDER BY coalesce(r.recorded_at, r.created_at) DESC, s.recording_id, s.start_ms",
        )?;
        let rows = stmt.query_map(params![find, recording_id], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// 찾아 바꾸기 미리보기. 대소문자를 가린다. `recording_id` 가 None이면 전체.
    pub fn replace_preview(
        &self,
        find: &str,
        replace: &str,
        recording_id: Option<i64>,
    ) -> Result<ReplacePreview> {
        let rows = self.replace_candidates(find, recording_id)?;
        let mut preview = ReplacePreview {
            segments: rows.len() as i64,
            occurrences: 0,
            samples: Vec::new(),
        };
        for (segment_id, recording_id, start_ms, text) in rows {
            preview.occurrences += text.matches(find).count() as i64;
            if preview.samples.len() < PREVIEW_SAMPLES {
                preview.samples.push(ReplaceSample {
                    segment_id,
                    recording_id,
                    start_ms,
                    after: text.replace(find, replace),
                    before: text,
                });
            }
        }
        Ok(preview)
    }

    /// 찾아 바꾸기 적용. 바뀐 행 수를 돌려준다. 원문은 남는다.
    pub fn replace_apply(
        &mut self,
        find: &str,
        replace: &str,
        recording_id: Option<i64>,
    ) -> Result<i64> {
        if find == replace {
            return Ok(0);
        }
        let changes: Vec<(i64, String)> = self
            .replace_candidates(find, recording_id)?
            .into_iter()
            .map(|(id, _, _, text)| (id, text.replace(find, replace)))
            .collect();
        self.set_texts(&changes)
    }
}

#[cfg(test)]
mod tests {
    use crate::db::tests::sample;
    use crate::db::*;

    fn db_with(lines: &[&str]) -> (Db, i64) {
        let mut db = Db::open_in_memory().unwrap();
        let (id, _) = db.add_recording(&sample("h")).unwrap();
        let rows: Vec<(i64, i64, String)> = lines
            .iter()
            .enumerate()
            .map(|(i, t)| (i as i64 * 1000, i as i64 * 1000 + 1000, t.to_string()))
            .collect();
        db.append_segments(id, &rows, 0).unwrap();
        (db, id)
    }

    #[test]
    fn edit_keeps_original_and_search_follows_edit() {
        let (db, id) = db_with(&["회의실에서 만나요"]);
        let seg = db.segments(id).unwrap()[0].clone();
        let edited = db.edit_segment(seg.id, "대회의실에서 만나요").unwrap();
        assert_eq!(edited.text, "대회의실에서 만나요");
        assert_eq!(edited.original_text.as_deref(), Some("회의실에서 만나요"));
        // 두 번째 수정에도 처음 원문이 남는다.
        let edited = db.edit_segment(seg.id, "소회의실에서 만나요").unwrap();
        assert_eq!(edited.original_text.as_deref(), Some("회의실에서 만나요"));
        assert_eq!(db.search("소회의", 10).unwrap().len(), 1);
        assert_eq!(db.search("대회의", 10).unwrap().len(), 0);

        let reverted = db.revert_segment(seg.id).unwrap();
        assert_eq!(reverted.text, "회의실에서 만나요");
        assert_eq!(reverted.original_text, None);
        assert_eq!(db.search("소회의", 10).unwrap().len(), 0);

        // 원문과 같게 고치면 고친 것으로 치지 않는다.
        db.edit_segment(seg.id, "x").unwrap();
        let back = db.edit_segment(seg.id, "회의실에서 만나요").unwrap();
        assert_eq!(back.original_text, None);
        assert!(db.edit_segment(9999, "x").is_err());
    }

    #[test]
    fn dictionary_preview_apply_and_auto_apply() {
        let (mut db, id) = db_with(&["위스퍼 앱으로 위스퍼 써요", "그냥 문장", "카톡 보내 줘"]);
        let a = db.add_dict_entry("위스퍼", "Whisper").unwrap();
        db.add_dict_entry("카톡", "카카오톡").unwrap();
        assert!(db.add_dict_entry(" ", "x").is_err());
        assert!(db.add_dict_entry("같음", "같음").is_err());
        // 같은 틀린 말을 다시 넣으면 바른 말만 바뀐다.
        let a2 = db.add_dict_entry("위스퍼", "whisper").unwrap();
        assert_eq!(a2.id, a.id);
        assert_eq!(db.dictionary().unwrap().len(), 2);

        let p = db.dict_preview(None).unwrap();
        assert_eq!(p.segments, 2);
        assert_eq!((p.items[0].segments, p.items[0].occurrences), (1, 2));
        assert_eq!(db.dict_preview(Some(id + 1)).unwrap().segments, 0);

        assert_eq!(db.dict_apply(None).unwrap(), 2);
        let segs = db.segments(id).unwrap();
        assert_eq!(segs[0].text, "whisper 앱으로 whisper 써요");
        assert_eq!(segs[0].original_text.as_deref(), Some("위스퍼 앱으로 위스퍼 써요"));
        assert_eq!(segs[2].text, "카카오톡 보내 줘");
        // 이미 적용됐으니 더 바뀔 게 없다. ("카카오톡"에 "카톡"은 없다)
        assert_eq!(db.dict_preview(None).unwrap().segments, 0);

        // 새로 받아쓴 행에 자동 적용 (기본 켜짐)
        assert!(db.dict_auto_apply().unwrap());
        let new = db.append_segments(id, &[(9000, 9500, "위스퍼 좋다".into())], 0).unwrap();
        assert_eq!(new[0].text, "whisper 좋다");
        assert_eq!(new[0].original_text.as_deref(), Some("위스퍼 좋다"));
        db.set_dict_auto_apply(false).unwrap();
        let new = db.append_segments(id, &[(9500, 9900, "위스퍼 좋다".into())], 0).unwrap();
        assert_eq!(new[0].text, "위스퍼 좋다");
        assert_eq!(new[0].original_text, None);

        let e = db.update_dict_entry(a.id, "위스퍼", "Whisper").unwrap();
        assert_eq!(e.right, "Whisper");
        db.delete_dict_entry(a.id).unwrap();
        assert_eq!(db.dictionary().unwrap().len(), 1);
    }

    #[test]
    fn speakers_set_and_swap() {
        let (mut db, id) = db_with(&[]);
        let rows = [
            NewSegment { start_ms: 0, end_ms: 1, text: "a".into(), speaker: Some("me".into()), confidence: Some(0.9) },
            NewSegment { start_ms: 1, end_ms: 2, text: "b".into(), speaker: Some("other".into()), confidence: None },
            NewSegment { start_ms: 2, end_ms: 3, text: "c".into(), ..Default::default() },
        ];
        db.append_new_segments(id, &rows, 3).unwrap();
        let segs = db.segments(id).unwrap();
        assert_eq!(segs[0].confidence, Some(0.9));
        assert_eq!(db.swap_speakers(id).unwrap(), 2);
        let segs = db.segments(id).unwrap();
        let sp: Vec<Option<&str>> = segs.iter().map(|s| s.speaker.as_deref()).collect();
        assert_eq!(sp, vec![Some("other"), Some("me"), None]);
        let s = db.set_segment_speaker(segs[2].id, Some("me")).unwrap();
        assert_eq!(s.speaker.as_deref(), Some("me"));
        assert!(db.set_segment_speaker(segs[2].id, Some("them")).is_err());
        assert_eq!(db.set_segment_speaker(segs[2].id, None).unwrap().speaker, None);
    }

    #[test]
    fn longer_dictionary_words_win() {
        let dict = vec![
            DictEntry { id: 1, wrong: "삼성".into(), right: "X".into() },
            DictEntry { id: 2, wrong: "삼성전자".into(), right: "Samsung".into() },
        ];
        assert_eq!(
            super::apply_dictionary(&dict, "삼성전자와 삼성").as_deref(),
            Some("Samsung와 X")
        );
        assert_eq!(super::apply_dictionary(&dict, "없음"), None);
    }

    #[test]
    fn find_replace_one_recording_or_all() {
        let (mut db, a) = db_with(&["내일 오후 3시", "오후에 봐요"]);
        let (b, _) = db.add_recording(&sample("other")).unwrap();
        db.append_segments(b, &[(0, 1000, "오후 오후".into())], 0).unwrap();

        let p = db.replace_preview("오후", "저녁", None).unwrap();
        assert_eq!((p.segments, p.occurrences), (3, 4));
        let p = db.replace_preview("오후", "저녁", Some(a)).unwrap();
        assert_eq!((p.segments, p.occurrences), (2, 2));
        assert_eq!(p.samples[0].after, "내일 저녁 3시");
        assert!(db.replace_preview("", "x", None).is_err());

        assert_eq!(db.replace_apply("오후", "저녁", Some(a)).unwrap(), 2);
        assert_eq!(db.segments(b).unwrap()[0].text, "오후 오후");
        assert_eq!(db.segments(a).unwrap()[1].text, "저녁에 봐요");
        assert_eq!(db.segments(a).unwrap()[1].original_text.as_deref(), Some("오후에 봐요"));
        assert_eq!(db.replace_apply("오후", "저녁", None).unwrap(), 1);
        assert_eq!(db.segments(b).unwrap()[0].text, "저녁 저녁");
    }
}
