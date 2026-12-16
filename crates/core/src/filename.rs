//! 파일 이름에서 녹음 시각과 사람 이름을 읽는다.
//!
//! 규칙 하나 = 이름 + 정규식. 정규식은 이름 붙은 그룹으로 값을 꺼낸다:
//! `year`(4자리나 2자리), `month`, `day`, `hour`, `minute`, `second`, `name`.
//! `year`·`month`·`day`는 꼭 있어야 한다.
//!
//! 여러 규칙이 맞으면 파일 이름을 가장 빠짐없이 설명하는 규칙을 쓴다:
//! 1. 남는 글자(그룹에도 안 들어가고 정규식에 그대로 적히지도 않은 글자)가 적은 규칙
//! 2. 같으면 정규식에 그대로 적힌 글자가 많은(더 구체적인) 규칙
//! 3. 그래도 같으면 읽어 낸 그룹이 많은 규칙
//!
//! 규칙 목록의 순서는 고르는 데 쓰지 않는다.

use chrono::{NaiveDate, NaiveDateTime};
use regex::Regex;
use serde::{Deserialize, Serialize};

/// 설정에 저장하는 규칙. `id` 가 있으면 앱에 들어 있는 기본 규칙이다.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rule {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub regex: String,
}

const D2: &str = r"(?<year>\d{2})(?<month>\d{2})(?<day>\d{2})";
const D4: &str = r"(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})";
const T6: &str = r"(?<hour>\d{2})(?<minute>\d{2})(?<second>\d{2})";

/// 앱에 들어 있는 기본 규칙. 사용자가 지워도 되살릴 수 있다.
pub fn builtins() -> Vec<Rule> {
    let rule = |id: &str, name: &str, regex: String| Rule {
        id: Some(id.into()),
        name: name.into(),
        regex,
    };
    vec![
        rule("call", "통화 녹음", format!("^통화 녹음 (?<name>.+)_{D2}_{T6}$")),
        rule("samsung", "삼성 음성 녹음", format!("^음성 {D2}_{T6}$")),
        rule("android", "안드로이드 녹음 앱", format!("^.+_{D4}_{T6}$")),
        rule(
            "dots",
            "날짜와 시각만 (점)",
            r"^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2}) (?<hour>\d{2})\.(?<minute>\d{2})\.(?<second>\d{2})$".into(),
        ),
        rule("plain", "날짜와 시각만 (붙여 씀)", format!("^{D4}_{T6}$")),
    ]
}

/// 기본 규칙은 이름만 저장된 값을 쓰고, 정규식은 늘 앱에 든 것을 쓴다(앱이 고치면 따라가게).
/// 앱에서 빠진 기본 규칙은 버린다.
pub fn resolve(saved: &[Rule]) -> Vec<Rule> {
    let builtins = builtins();
    saved
        .iter()
        .filter_map(|r| match &r.id {
            None => Some(r.clone()),
            Some(id) => builtins.iter().find(|b| b.id.as_ref() == Some(id)).map(|b| Rule {
                name: r.name.clone(),
                ..b.clone()
            }),
        })
        .collect()
}

/// 정규식이 규칙으로 쓸 만한지. 안 되면 사용자에게 보일 까닭.
pub fn check(regex: &str) -> std::result::Result<(), String> {
    if Regex::new(regex).is_err() {
        return Err("정규식이 올바르지 않아요.".into());
    }
    if !["year", "month", "day"]
        .iter()
        .all(|k| regex.contains(&format!("(?<{k}>")) || regex.contains(&format!("(?P<{k}>")))
    {
        return Err("year, month, day 그룹이 모두 있어야 해요.".into());
    }
    Ok(())
}

/// 이름 붙은 그룹 밖에 글자 그대로 적힌 글자 수. `음성 ` 이나 `_` 처럼
/// 규칙이 "여기엔 이 글자가 온다"고 알고 있는 부분이다.
/// 탐색·역참조는 쓰지 않으므로(쓰면 정규식이 아예 안 만들어진다) 대략 풀어 세도 맞는다.
pub fn literal_count(regex: &str) -> usize {
    let chars: Vec<char> = regex.chars().collect();
    let (mut n, mut named) = (0, Vec::<bool>::new());
    let inside_named = |named: &Vec<bool>| named.iter().any(|&x| x);
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '\\' => {
                // \. \- 같은 건 글자 하나, \d \w \s 같은 건 아무 글자 쪽
                let class = chars.get(i + 1).is_some_and(|c| "dDwWsSbBpP".contains(*c));
                if !class && !inside_named(&named) {
                    n += 1;
                }
                i += 2;
                continue;
            }
            '[' => {
                // 글자 묶음은 아무 글자 쪽
                i += 1;
                while i < chars.len() && chars[i] != ']' {
                    i += if chars[i] == '\\' { 2 } else { 1 };
                }
            }
            '(' => {
                let rest: String = chars[i..].iter().take(4).collect();
                let is_named = rest.starts_with("(?<") || rest.starts_with("(?P<");
                named.push(is_named);
                if is_named {
                    while i < chars.len() && chars[i] != '>' {
                        i += 1;
                    }
                } else if rest.starts_with("(?") {
                    i += 1; // `(?:` 의 `?`, 다음 바퀴에 `:` 은 아래에서 글자로 셀 수 있어 건너뛴다
                    if chars.get(i + 1) == Some(&':') {
                        i += 1;
                    }
                }
            }
            ')' => {
                named.pop();
            }
            '{' => {
                // 반복 횟수
                while i < chars.len() && chars[i] != '}' {
                    i += 1;
                }
            }
            '^' | '$' | '.' | '|' | '+' | '*' | '?' => {}
            _ => {
                if !inside_named(&named) {
                    n += 1;
                }
            }
        }
        i += 1;
    }
    n
}

/// 파일 하나를 읽은 결과.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ParsedName {
    /// 사람 이름 또는 전화번호
    pub contact: Option<String>,
    /// 녹음 시각 (기기 현지 시각)
    pub recorded_at: Option<NaiveDateTime>,
    /// 읽는 데 쓴 규칙의 이름. 맞는 규칙이 없으면 None.
    pub rule: Option<String>,
    /// 읽는 데 쓴 규칙이 기본 규칙인지
    pub builtin: bool,
    /// 함께 맞았지만 고르지 않은 규칙들의 이름
    pub others: Vec<String>,
}

struct Compiled {
    rule: Rule,
    re: Regex,
    literals: usize,
}

/// 쓸 수 있게 만든 규칙 목록. 틀린 정규식은 빼고 만든다.
pub struct RuleSet {
    rules: Vec<Compiled>,
}

/// 규칙 하나가 맞았을 때의 값과 점수
struct Hit<'a> {
    rule: &'a Rule,
    contact: Option<String>,
    recorded_at: NaiveDateTime,
    left: usize,
    literals: usize,
    groups: usize,
}

impl RuleSet {
    pub fn new(rules: &[Rule]) -> Self {
        let rules = rules
            .iter()
            .filter(|r| check(&r.regex).is_ok())
            .filter_map(|r| {
                Some(Compiled {
                    re: Regex::new(&r.regex).ok()?,
                    literals: literal_count(&r.regex),
                    rule: r.clone(),
                })
            })
            .collect();
        Self { rules }
    }

    /// 기본 규칙만으로.
    pub fn defaults() -> Self {
        Self::new(&builtins())
    }

    pub fn parse(&self, file_name: &str) -> ParsedName {
        let stem = stem(file_name);
        let mut hits: Vec<Hit> = self.rules.iter().filter_map(|c| try_rule(c, stem)).collect();
        hits.sort_by(|a, b| {
            a.left
                .cmp(&b.left)
                .then(b.literals.cmp(&a.literals))
                .then(b.groups.cmp(&a.groups))
        });
        let mut hits = hits.into_iter();
        let Some(best) = hits.next() else {
            return ParsedName::default();
        };
        ParsedName {
            contact: best.contact,
            recorded_at: Some(best.recorded_at),
            rule: Some(best.rule.name.clone()),
            builtin: best.rule.id.is_some(),
            others: hits.map(|h| h.rule.name.clone()).collect(),
        }
    }
}

/// 기본 규칙만으로 읽는다.
pub fn parse(file_name: &str) -> ParsedName {
    RuleSet::defaults().parse(file_name)
}

/// 확장자를 뗀 이름. 점 뒤가 5글자 이하일 때만 확장자로 본다.
fn stem(file_name: &str) -> &str {
    match file_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && ext.chars().count() <= 5 => stem,
        _ => file_name,
    }
}

fn try_rule<'a>(c: &'a Compiled, stem: &str) -> Option<Hit<'a>> {
    let caps = c.re.captures(stem)?;
    let get = |k: &str| caps.name(k).map(|m| m.as_str());
    let num = |k: &str| get(k).and_then(|s| s.parse::<u32>().ok());
    let year = get("year")?;
    let year = match year.len() {
        2 => 2000 + year.parse::<i32>().ok()?,
        4 => year.parse::<i32>().ok()?,
        _ => return None,
    };
    let date = NaiveDate::from_ymd_opt(year, num("month")?, num("day")?)?;
    let recorded_at = date.and_hms_opt(
        num("hour").unwrap_or(0),
        num("minute").unwrap_or(0),
        num("second").unwrap_or(0),
    )?;
    let mut in_groups = 0;
    let mut groups = 0;
    for name in c.re.capture_names().flatten() {
        if let Some(m) = caps.name(name) {
            in_groups += m.as_str().chars().count();
            groups += 1;
        }
    }
    let contact = get("name").map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    Some(Hit {
        rule: &c.rule,
        contact,
        recorded_at,
        left: stem.chars().count().saturating_sub(in_groups + c.literals),
        literals: c.literals,
        groups,
    })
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

    fn user(name: &str, regex: &str) -> Rule {
        Rule {
            id: None,
            name: name.into(),
            regex: regex.into(),
        }
    }

    #[test]
    fn call_recording() {
        let p = parse("통화 녹음 홍길동_241213_153000.m4a");
        assert_eq!(p.contact.as_deref(), Some("홍길동"));
        assert_eq!(p.recorded_at, Some(dt(2024, 12, 13, 15, 30, 0)));
        assert_eq!(p.rule.as_deref(), Some("통화 녹음"));
        assert!(p.builtin);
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
    fn other_builtin_formats() {
        let p = parse("음성 250103_091522.m4a");
        assert_eq!((p.rule.as_deref(), p.contact), (Some("삼성 음성 녹음"), None));
        assert_eq!(p.recorded_at, Some(dt(2025, 1, 3, 9, 15, 22)));
        assert_eq!(parse("Recording_20250105_183012.mp3").rule.as_deref(), Some("안드로이드 녹음 앱"));
        assert_eq!(parse("2025-01-07 10.15.33.m4a").recorded_at, Some(dt(2025, 1, 7, 10, 15, 33)));
    }

    #[test]
    fn unrelated_or_impossible_names_yield_nothing() {
        assert_eq!(parse("voice memo.mp3"), ParsedName::default());
        assert_eq!(parse("통화 녹음 홍길동_249913_153000.m4a"), ParsedName::default());
        assert_eq!(parse("a_b_c"), ParsedName::default());
    }

    #[test]
    fn counts_literal_characters_outside_named_groups() {
        assert_eq!(literal_count(r"^음성 (?<year>\d{2})_(?<x>ab)$"), 4); // "음성 " + "_"
        assert_eq!(literal_count(r"^.+_(?<year>\d{4})\.(?<m>\d{2})$"), 2); // "_" + "\."
        assert_eq!(literal_count(r"^(?:ab|cd)[x-z]+\d$"), 4);
    }

    #[test]
    fn picks_the_rule_that_leaves_nothing_unexplained() {
        let mut rules = builtins();
        rules.push(user(
            "보이스 레코더",
            r"^Recording_(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})_(?<hour>\d{2})(?<minute>\d{2})(?<second>\d{2})$",
        ));
        let p = RuleSet::new(&rules).parse("Recording_20250105_183012.mp3");
        assert_eq!(p.rule.as_deref(), Some("보이스 레코더"));
        assert_eq!(p.others, vec!["안드로이드 녹음 앱".to_string()]);
        assert!(!p.builtin);
    }

    #[test]
    fn ties_go_to_the_more_specific_rule() {
        let mut rules = vec![user(
            "이름과 날짜",
            r"^(?<name>.+) (?<year>\d{2})(?<month>\d{2})(?<day>\d{2})_(?<hour>\d{2})(?<minute>\d{2})(?<second>\d{2})$",
        )];
        rules.extend(builtins());
        let p = RuleSet::new(&rules).parse("음성 250103_091522.m4a");
        assert_eq!(p.rule.as_deref(), Some("삼성 음성 녹음"));
        assert_eq!(p.contact, None);
    }

    #[test]
    fn hour_and_minute_without_seconds() {
        let rules = [user(
            "회의 녹음",
            r"^(?<name>.+) 미팅 (?<year>\d{4})(?<month>\d{2})(?<day>\d{2})-(?<hour>\d{2})(?<minute>\d{2})$",
        )];
        let p = RuleSet::new(&rules).parse("김부장님 미팅 20250108-1400.m4a");
        assert_eq!(p.contact.as_deref(), Some("김부장님"));
        assert_eq!(p.recorded_at, Some(dt(2025, 1, 8, 14, 0, 0)));
    }

    #[test]
    fn rejects_bad_rules() {
        assert!(check(r"^(abc$").is_err());
        assert!(check(r"^(?<year>\d{4})$").is_err());
        assert!(check(r"^(?<=a)(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$").is_err()); // 탐색은 안 됨
        assert!(check(r"^(?<year>\d{4})(?<month>\d{2})(?<day>\d{2})$").is_ok());
        // 틀린 규칙은 빼고 만든다
        assert_eq!(RuleSet::new(&[user("틀림", "^(")]).parse("x_20250101_000000"), ParsedName::default());
    }

    #[test]
    fn saved_builtins_keep_their_name_but_take_the_apps_regex() {
        let saved = vec![
            Rule { id: Some("samsung".into()), name: "내 갤럭시".into(), regex: "옛것".into() },
            Rule { id: Some("gone".into()), name: "없어진 규칙".into(), regex: "x".into() },
            user("내 규칙", "y"),
        ];
        let resolved = resolve(&saved);
        assert_eq!(resolved.len(), 2);
        assert_eq!(resolved[0].name, "내 갤럭시");
        assert!(resolved[0].regex.starts_with("^음성 "));
        assert_eq!(resolved[1].name, "내 규칙");
    }
}
