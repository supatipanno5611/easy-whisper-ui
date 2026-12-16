// 새 버전 알림: GitHub에 최신 릴리스 번호만 물어보고, 더 새 버전이면 화면에 알린다.
// 내려받기·설치는 하지 않는다. 사람이 릴리스 페이지에서 설치 파일을 받는다.

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::{jobs, open_in_browser, text, App, CmdResult};

const LATEST_API: &str = "https://api.github.com/repos/supatipanno5611/easy-whisper-ui/releases/latest";
const RELEASES_PAGE: &str = "https://github.com/supatipanno5611/easy-whisper-ui/releases/latest";

#[derive(Serialize)]
pub struct Update {
    /// 새 버전 (앞의 v 없이)
    version: String,
    /// 지금 쓰는 버전
    current: &'static str,
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
}

/// "v0.1.3", "0.1.3" → [0, 1, 3]. 숫자가 아닌 조각이 있으면 None.
fn parse(version: &str) -> Option<Vec<u64>> {
    version.trim().trim_start_matches(['v', 'V']).split('.').map(|p| p.parse().ok()).collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    match (parse(latest), parse(current)) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    }
}

/// 설정에서 꺼 두었거나 이미 최신이면 None. 인터넷이 없으면 오류(화면은 조용히 넘어간다).
#[tauri::command]
pub async fn check_update(app: State<'_, App>) -> CmdResult<Option<Update>> {
    if !app.settings.lock().unwrap().check_updates {
        return Ok(None);
    }
    let current = env!("CARGO_PKG_VERSION");
    let body = jobs::http()?
        .get(LATEST_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(text)?
        .error_for_status()
        .map_err(text)?
        .bytes()
        .await
        .map_err(text)?;
    let release: Release = serde_json::from_slice(&body).map_err(text)?;
    let version = release.tag_name.trim().trim_start_matches(['v', 'V']).to_string();
    Ok(is_newer(&version, current).then_some(Update { version, current }))
}

/// 최신 릴리스 페이지를 기본 브라우저로 연다.
#[tauri::command]
pub fn open_releases() -> CmdResult<()> {
    open_in_browser(RELEASES_PAGE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions_by_number() {
        assert!(is_newer("v0.1.3", "0.1.2"));
        assert!(is_newer("0.2.0", "0.1.10"));
        assert!(is_newer("0.1.10", "0.1.9"));
        assert!(!is_newer("v0.1.2", "0.1.2"));
        assert!(!is_newer("0.1.1", "0.1.2"));
        assert!(!is_newer("v0.2.0-beta", "0.1.2"));
    }
}
