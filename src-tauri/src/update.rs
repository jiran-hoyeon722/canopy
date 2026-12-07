use serde::Serialize;
use std::process::{Command, Stdio};

const LATEST_API: &str = "https://api.github.com/repos/jiran-hoyeon722/canopy/releases/latest";
const RELEASES_PREFIX: &str = "https://github.com/jiran-hoyeon722/canopy/releases/";
const RELEASES_PAGE: &str = "https://github.com/jiran-hoyeon722/canopy/releases/latest";
const CURL: &str = "/usr/bin/curl";

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub current: String,
    pub latest: String,
    pub newer: bool,
    pub url: String,
}

struct Version {
    core: (u64, u64, u64),
    pre: bool,
}

// "v1.2.3", "1.2.3-beta.1", "1.2.3+build". Build metadata is ignored; any pre-release sorts below its release.
fn parse_version(s: &str) -> Option<Version> {
    let s = s.strip_prefix('v').unwrap_or(s);
    let s = s.split('+').next()?;
    let (core, pre) = match s.split_once('-') {
        Some((c, p)) if !p.is_empty() => (c, true),
        Some(_) => return None,
        None => (s, false),
    };
    let mut parts = core.split('.').map(|p| if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) { p.parse::<u64>().ok() } else { None });
    let v = (parts.next()??, parts.next()??, parts.next()??);
    if parts.next().is_some() {
        return None;
    }
    Some(Version { core: v, pre })
}

pub fn is_newer(latest: &str, current: &str) -> Option<bool> {
    let (l, c) = (parse_version(latest)?, parse_version(current)?);
    Some(l.core > c.core || (l.core == c.core && c.pre && !l.pre))
}

// Only this repo's own release pages; anything else in the response falls back to the releases list.
fn release_url(html_url: Option<&str>) -> String {
    match html_url {
        Some(u) if u.starts_with(RELEASES_PREFIX) && u.len() < 300 && u.bytes().all(|b| b.is_ascii_graphic() && !b"\"'<>\\`".contains(&b)) => u.to_string(),
        _ => RELEASES_PAGE.to_string(),
    }
}

pub fn parse_release(json: &str, current: &str) -> Result<UpdateInfo, String> {
    let v: serde_json::Value = serde_json::from_str(json).map_err(|_| "릴리스 정보를 읽지 못했습니다".to_string())?;
    let tag = v.get("tag_name").and_then(|t| t.as_str()).ok_or("릴리스 정보에 버전이 없습니다")?;
    let latest = tag.strip_prefix('v').unwrap_or(tag);
    let newer = is_newer(latest, current).ok_or_else(|| format!("버전 형식을 알 수 없습니다: {}", tag.chars().take(40).collect::<String>()))?;
    Ok(UpdateInfo { current: current.to_string(), latest: latest.to_string(), newer, url: release_url(v.get("html_url").and_then(|u| u.as_str())) })
}

fn curl_error(code: Option<i32>, stderr: &str) -> String {
    match code {
        Some(6 | 7) => "네트워크에 연결하지 못했습니다".to_string(),
        Some(28) => "10초 안에 응답이 없습니다".to_string(),
        Some(22) if stderr.contains("404") => "아직 공개된 릴리스가 없습니다".to_string(),
        Some(22) if stderr.contains("403") || stderr.contains("429") => "GitHub 요청 한도에 걸렸습니다. 잠시 뒤에 다시 확인해 주세요".to_string(),
        _ => format!("업데이트를 확인하지 못했습니다{}", stderr.lines().next().map(|l| format!(": {}", l.trim())).unwrap_or_default()),
    }
}

// The system curl, not a webview fetch, so the CSP needs no new connect-src. `-q` (first) skips ~/.curlrc.
fn fetch_latest() -> Result<String, String> {
    let out = Command::new(CURL)
        .args(["-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "3", "--max-time", "10", "--max-filesize", "5000000"])
        .args(["-H", "Accept: application/vnd.github+json", LATEST_API])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("curl 실행 실패: {e}"))?;
    if !out.status.success() {
        return Err(curl_error(out.status.code(), &String::from_utf8_lossy(&out.stderr)));
    }
    String::from_utf8(out.stdout).map_err(|_| "릴리스 정보를 읽지 못했습니다".to_string())
}

pub fn check(current: &str) -> Result<UpdateInfo, String> {
    parse_release(&fetch_latest()?, current)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_versions() {
        assert_eq!(is_newer("0.5.3", "0.5.2"), Some(true));
        assert_eq!(is_newer("v0.6.0", "0.5.9"), Some(true));
        assert_eq!(is_newer("1.0.0", "0.99.99"), Some(true));
        assert_eq!(is_newer("0.10.0", "0.9.0"), Some(true));
        assert_eq!(is_newer("0.5.2", "0.5.2"), Some(false));
        assert_eq!(is_newer("0.5.1", "0.5.2"), Some(false));
        assert_eq!(is_newer("0.5.2", "0.5.2-beta.1"), Some(true));
        assert_eq!(is_newer("0.5.2-beta.2", "0.5.2"), Some(false));
        assert_eq!(is_newer("0.5.3-rc.1", "0.5.2"), Some(true));
        assert_eq!(is_newer("0.5.2+build.7", "0.5.2"), Some(false));
    }

    #[test]
    fn rejects_malformed_versions() {
        for bad in ["", "v", "1.2", "1.2.3.4", "1.x.3", "1.2.3-", "nightly", "1..3", "-1.2.3"] {
            assert_eq!(is_newer(bad, "0.5.2"), None, "{bad}");
        }
    }

    #[test]
    fn parses_a_release() {
        let json = r#"{"tag_name":"v0.6.0","html_url":"https://github.com/jiran-hoyeon722/canopy/releases/tag/v0.6.0","body":"notes"}"#;
        assert_eq!(
            parse_release(json, "0.5.2"),
            Ok(UpdateInfo { current: "0.5.2".into(), latest: "0.6.0".into(), newer: true, url: "https://github.com/jiran-hoyeon722/canopy/releases/tag/v0.6.0".into() })
        );
        assert!(!parse_release(r#"{"tag_name":"v0.5.2"}"#, "0.5.2").unwrap().newer);
    }

    #[test]
    fn keeps_the_link_on_this_repo() {
        for url in ["https://evil.example/x", "https://github.com/someone/else/releases/tag/v1.0.0", "http://github.com/jiran-hoyeon722/canopy/releases/tag/v1", "https://github.com/jiran-hoyeon722/canopy/releases/tag/v1 x"] {
            let json = format!(r#"{{"tag_name":"v9.0.0","html_url":{}}}"#, serde_json::to_string(url).unwrap());
            assert_eq!(parse_release(&json, "0.5.2").unwrap().url, RELEASES_PAGE, "{url}");
        }
        assert_eq!(parse_release(r#"{"tag_name":"v9.0.0"}"#, "0.5.2").unwrap().url, RELEASES_PAGE);
    }

    #[test]
    fn refuses_a_response_without_a_usable_tag() {
        assert!(parse_release("not json", "0.5.2").is_err());
        assert!(parse_release(r#"{"message":"Not Found"}"#, "0.5.2").is_err());
        assert!(parse_release(r#"{"tag_name":"latest"}"#, "0.5.2").is_err());
    }

    #[test]
    fn explains_curl_failures() {
        assert_eq!(curl_error(Some(6), ""), "네트워크에 연결하지 못했습니다");
        assert_eq!(curl_error(Some(28), ""), "10초 안에 응답이 없습니다");
        assert_eq!(curl_error(Some(22), "curl: (22) The requested URL returned error: 404"), "아직 공개된 릴리스가 없습니다");
    }
}
