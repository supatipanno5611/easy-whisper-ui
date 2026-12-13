//! 통화 녹음 파일명 해석: `통화 녹음 [이름]_YYMMDD_HHmmss.ext`

use chrono::{NaiveDate, NaiveDateTime};

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ParsedName {
    /// 상대방 이름 또는 전화번호
    pub contact: Option<String>,
    /// 통화 시각 (기기 현지 시각)
    pub recorded_at: Option<NaiveDateTime>,
}

const PREFIX: &str = "통화 녹음";

pub fn parse(file_name: &str) -> ParsedName {
    let stem = match file_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && ext.len() <= 5 => stem,
        _ => file_name,
    };
    // 이름에 '_'가 들어갈 수 있으므로 오른쪽에서부터 날짜·시각을 떼어낸다.
    let mut parts = stem.rsplitn(3, '_');
    let (Some(time), Some(date), Some(head)) = (parts.next(), parts.next(), parts.next()) else {
        return ParsedName::default();
    };
    let Some(recorded_at) = parse_datetime(date, time) else {
        return ParsedName::default();
    };
    let contact = head.trim();
    let contact = contact.strip_prefix(PREFIX).unwrap_or(contact).trim();
    ParsedName {
        contact: (!contact.is_empty()).then(|| contact.to_string()),
        recorded_at: Some(recorded_at),
    }
}

fn parse_datetime(date: &str, time: &str) -> Option<NaiveDateTime> {
    if date.len() != 6 || time.len() != 6 || !date.is_ascii() || !time.is_ascii() {
        return None;
    }
    let n = |s: &str| s.parse::<u32>().ok();
    let d = NaiveDate::from_ymd_opt(
        2000 + n(&date[0..2])? as i32,
        n(&date[2..4])?,
        n(&date[4..6])?,
    )?;
    d.and_hms_opt(n(&time[0..2])?, n(&time[2..4])?, n(&time[4..6])?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dt(y: i32, mo: u32, d: u32, h: u32, mi: u32, s: u32) -> NaiveDateTime {
        NaiveDate::from_ymd_opt(y, mo, d)
            .unwrap()
            .and_hms_opt(h, mi, s)
            .unwrap()
    }

    #[test]
    fn name_and_time() {
        let p = parse("통화 녹음 홍길동_241213_153000.m4a");
        assert_eq!(p.contact.as_deref(), Some("홍길동"));
        assert_eq!(p.recorded_at, Some(dt(2024, 12, 13, 15, 30, 0)));
    }

    #[test]
    fn phone_number_and_underscore_in_name() {
        let p = parse("통화 녹음 01012345678_250101_000001.amr");
        assert_eq!(p.contact.as_deref(), Some("01012345678"));
        let p = parse("통화 녹음 김_부장_250102_091500.m4a");
        assert_eq!(p.contact.as_deref(), Some("김_부장"));
        assert_eq!(p.recorded_at, Some(dt(2025, 1, 2, 9, 15, 0)));
    }

    #[test]
    fn unrelated_names_yield_nothing() {
        assert_eq!(parse("voice memo.mp3"), ParsedName::default());
        assert_eq!(parse("통화 녹음 홍길동_249913_153000.m4a"), ParsedName::default());
        assert_eq!(parse("a_b_c"), ParsedName::default());
    }
}
