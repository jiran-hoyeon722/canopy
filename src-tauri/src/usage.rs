use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::{Duration, Instant};

pub const FILE: &str = "claude-usage.json";
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Window {
    /// 0..1 of the window's allowance.
    pub utilization: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct Windows {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub five_hour: Option<Window>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seven_day: Option<Window>,
}

/// The last `rate_limit_event` claude reported: the account's plan limits, nothing that names the account.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// Epoch ms when Canopy saw it.
    pub observed_at: u64,
    /// allowed, allowed_warning or rejected.
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rate_limit_type: Option<String>,
    /// Unix seconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<i64>,
    #[serde(default)]
    pub is_using_overage: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overage_status: Option<String>,
    #[serde(default)]
    pub windows: Windows,
}

fn window(v: &Value) -> Option<Window> {
    let utilization = v.get("utilization")?.as_f64()?;
    Some(Window { utilization, resets_at: v["resetsAt"].as_i64(), status: v["status"].as_str().map(str::to_string) })
}

/// The snapshot in one stream-json line, if it is a rate_limit_event.
pub fn from_event(v: &Value, now_ms: u64) -> Option<Snapshot> {
    if v["type"] != "rate_limit_event" {
        return None;
    }
    let info = &v["rate_limit_info"];
    let text = |k: &str| info[k].as_str().map(str::to_string);
    Some(Snapshot {
        observed_at: now_ms,
        status: text("status")?,
        rate_limit_type: text("rateLimitType"),
        resets_at: info["resetsAt"].as_i64(),
        is_using_overage: info["isUsingOverage"].as_bool().unwrap_or(false),
        overage_status: text("overageStatus"),
        windows: Windows { five_hour: window(&info["unifiedWindows"]["five_hour"]), seven_day: window(&info["unifiedWindows"]["seven_day"]) },
    })
}

pub fn load(path: &Path) -> Option<Snapshot> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

static STORE: Mutex<()> = Mutex::new(());

/// Writes `snap` unless the file already holds a later one: a long job reports the limits it saw at its start, which a
/// probe made during the job has already superseded.
pub fn store(path: &Path, snap: &Snapshot) -> Result<(), String> {
    let _guard = STORE.lock().unwrap_or_else(|e| e.into_inner());
    if load(path).is_some_and(|old| old.observed_at > snap.observed_at) {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    static SEQ: AtomicUsize = AtomicUsize::new(0);
    let tmp = path.with_extension(format!("tmp-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::SeqCst)));
    std::fs::write(&tmp, serde_json::to_vec(snap).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| {
        std::fs::remove_file(&tmp).ok();
        e.to_string()
    })
}

// The cheapest call that makes claude report the limits: the smallest model, one turn, no tools, hooks, MCP servers,
// skills or saved session.
pub fn probe_args() -> Vec<&'static str> {
    vec![
        "-p", "OK",
        "--model", "haiku",
        "--max-turns", "1",
        "--output-format", "stream-json", "--verbose",
        "--tools", "",
        "--permission-mode", "dontAsk",
        "--strict-mcp-config",
        "--settings", r#"{"disableAllHooks":true}"#,
        "--disable-slash-commands",
        "--no-session-persistence",
    ]
}

static PROBING: AtomicBool = AtomicBool::new(false);

/// Runs `cmd` (a claude process in its own group) with `probe_args` in `cwd` and returns the limits it reports.
/// Only one at a time; the whole group is killed at `timeout`.
pub fn probe(cmd: Command, cwd: &Path, timeout: Duration, now_ms: impl Fn() -> u64) -> Result<Snapshot, String> {
    probe_once(&PROBING, cmd, cwd, timeout, now_ms)
}

fn probe_once(busy: &AtomicBool, mut cmd: Command, cwd: &Path, timeout: Duration, now_ms: impl Fn() -> u64) -> Result<Snapshot, String> {
    if busy.swap(true, Ordering::SeqCst) {
        return Err("이미 확인하는 중입니다".into());
    }
    let r = run_probe(&mut cmd, cwd, timeout, now_ms);
    busy.store(false, Ordering::SeqCst);
    r
}

fn run_probe(cmd: &mut Command, cwd: &Path, timeout: Duration, now_ms: impl Fn() -> u64) -> Result<Snapshot, String> {
    std::fs::create_dir_all(cwd).map_err(|e| format!("작업 폴더를 만들지 못했습니다: {e}"))?;
    cmd.args(probe_args()).current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| format!("claude를 실행하지 못했습니다: {e}"))?;
    let pgid = child.id() as libc::pid_t;
    let stdout = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let deadline = Instant::now() + timeout;
    let (mut snap, mut auth, mut timed_out) = (None, false, false);
    loop {
        match rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            Ok(line) => {
                let Ok(v) = serde_json::from_str::<Value>(&line) else { continue };
                if let Some(s) = from_event(&v, now_ms()) {
                    snap = Some(s);
                }
                if v["error"] == "authentication_failed" || v["api_error"] == "no_credential" {
                    auth = true;
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {
                timed_out = true;
                break;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    unsafe { libc::killpg(pgid, libc::SIGKILL) };
    child.wait().ok();
    match snap {
        Some(s) => Ok(s),
        None if auth => Err("Claude Code 로그인이 필요합니다".into()),
        None if timed_out => Err(format!("{}초 안에 응답이 없어 멈췄습니다", timeout.as_secs())),
        None => Err("claude가 사용량 정보를 알려 주지 않았습니다".into()),
    }
}

pub fn probe_dir(cache: &Path) -> PathBuf {
    cache.join("usage-probe")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::CommandExt;

    fn temp(tag: &str) -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!("canopy-usage-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    const EVENT: &str = r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796716800,"rateLimitType":"five_hour","overageStatus":"rejected","overageDisabledReason":"org_level_disabled","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.42,"resetsAt":1796716800,"status":"allowed"},"seven_day":{"utilization":0.55,"resetsAt":1797206400,"status":"allowed"}}},"session_id":"s"}"#;

    fn fake(dir: &Path, body: &str) -> Command {
        let bin = dir.join("claude");
        std::fs::write(&bin, format!("#!/bin/sh\n[ -n \"$ARGV\" ] && for a in \"$@\"; do printf '[%s]\\n' \"$a\"; done > \"$ARGV\"\npwd -P > \"$CWD_OUT\"\n{body}\n")).unwrap();
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut cmd = Command::new(bin);
        cmd.process_group(0).env("ARGV", dir.join("argv")).env("CWD_OUT", dir.join("cwd"));
        cmd
    }

    #[test]
    fn reads_the_limits_from_a_rate_limit_event() {
        let s = from_event(&serde_json::from_str(EVENT).unwrap(), 7).unwrap();
        assert_eq!(s.observed_at, 7);
        assert_eq!(s.status, "allowed");
        assert_eq!(s.rate_limit_type.as_deref(), Some("five_hour"));
        assert_eq!(s.resets_at, Some(1796716800));
        assert_eq!(s.overage_status.as_deref(), Some("rejected"));
        assert!(!s.is_using_overage);
        assert_eq!(s.windows.five_hour, Some(Window { utilization: 0.42, resets_at: Some(1796716800), status: Some("allowed".into()) }));
        assert_eq!(s.windows.seven_day.as_ref().map(|w| w.utilization), Some(0.55));
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["windows"]["fiveHour"]["utilization"], 0.42);
        assert_eq!(json["isUsingOverage"], false);
        assert!(json.get("overageDisabledReason").is_none());

        let bare = from_event(&serde_json::json!({"type": "rate_limit_event", "rate_limit_info": {"status": "rejected"}}), 1).unwrap();
        assert_eq!(bare.windows, Windows::default());
        assert_eq!(from_event(&serde_json::json!({"type": "result"}), 1), None);
        assert_eq!(from_event(&serde_json::json!({"type": "rate_limit_event", "rate_limit_info": {}}), 1), None);
    }

    #[test]
    fn stores_and_loads_the_snapshot() {
        let dir = temp("store");
        let path = dir.join("nested").join(FILE);
        assert_eq!(load(&path), None);
        let s = from_event(&serde_json::from_str(EVENT).unwrap(), 9).unwrap();
        store(&path, &s).unwrap();
        assert_eq!(load(&path), Some(s));
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(load(&path), None);
    }

    #[test]
    fn an_older_snapshot_does_not_replace_a_newer_one() {
        let dir = temp("store-order");
        let path = dir.join(FILE);
        let at = |ms: u64, u: f64| {
            let mut s = from_event(&serde_json::from_str(EVENT).unwrap(), ms).unwrap();
            s.windows.five_hour.as_mut().unwrap().utilization = u;
            s
        };
        store(&path, &at(200, 0.6)).unwrap();
        store(&path, &at(100, 0.4)).unwrap();
        assert_eq!(load(&path), Some(at(200, 0.6)));
        store(&path, &at(300, 0.7)).unwrap();
        assert_eq!(load(&path), Some(at(300, 0.7)));

        let writers: Vec<_> = (0..8u64)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || store(&path, &at(1000 + i, 0.1)).unwrap())
            })
            .collect();
        writers.into_iter().for_each(|t| t.join().unwrap());
        assert_eq!(load(&path).map(|s| s.observed_at), Some(1007));
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no temp files left behind");
    }

    #[test]
    fn the_probe_runs_the_cheap_call_in_an_empty_folder_and_returns_the_limits() {
        let busy = AtomicBool::new(false);
        let dir = temp("probe");
        let work = dir.join("work");
        let cmd = fake(&dir, &format!("echo '{{\"type\":\"system\",\"subtype\":\"init\"}}'\necho '{EVENT}'\necho '{{\"type\":\"result\",\"subtype\":\"success\"}}'"));
        let s = probe_once(&busy, cmd, &work, Duration::from_secs(5), || 11).unwrap();
        assert_eq!(s.windows.five_hour.unwrap().utilization, 0.42);
        assert_eq!(std::fs::read_to_string(dir.join("cwd")).unwrap().trim(), work.canonicalize().unwrap().to_str().unwrap());
        let argv = std::fs::read_to_string(dir.join("argv")).unwrap();
        for a in ["[haiku]", "[--max-turns]\n[1]", "[--tools]\n[]", "[dontAsk]", "[--strict-mcp-config]", "[--no-session-persistence]"] {
            assert!(argv.contains(a), "{a} missing from {argv}");
        }
    }

    #[test]
    fn the_probe_reports_a_logged_out_claude_and_silence() {
        let busy = AtomicBool::new(false);
        let dir = temp("probe-auth");
        let cmd = fake(&dir, r#"echo '{"type":"assistant","error":"authentication_failed","message":{"content":[]}}'; exit 1"#);
        assert_eq!(probe_once(&busy, cmd, &dir.join("w"), Duration::from_secs(5), || 0), Err("Claude Code 로그인이 필요합니다".into()));
        let cmd = fake(&dir, "echo nothing; exit 0");
        assert!(probe_once(&busy, cmd, &dir.join("w"), Duration::from_secs(5), || 0).unwrap_err().contains("알려 주지"));
    }

    #[test]
    fn the_probe_kills_the_whole_group_at_the_timeout() {
        let busy = AtomicBool::new(false);
        let dir = temp("probe-hang");
        let pid_file = dir.join("child.pid");
        let cmd = fake(&dir, &format!("sleep 30 & echo $! > '{}'\nsleep 30", pid_file.display()));
        let started = Instant::now();
        let err = probe_once(&busy, cmd, &dir.join("w"), Duration::from_secs(3), || 0).unwrap_err();
        assert!(err.contains("응답이 없어"), "{err}");
        assert!(started.elapsed() < Duration::from_secs(8));
        let pid: i32 = std::fs::read_to_string(&pid_file).unwrap().trim().parse().unwrap();
        let until = Instant::now() + Duration::from_secs(3);
        while unsafe { libc::kill(pid, 0) } == 0 && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_ne!(unsafe { libc::kill(pid, 0) }, 0, "the sleeping grandchild went with the group");
    }

    #[test]
    fn only_one_probe_runs_at_a_time() {
        static BUSY: AtomicBool = AtomicBool::new(false);
        let (a, b) = (temp("probe-once-a"), temp("probe-once-b"));
        let cmd = fake(&a, &format!("sleep 1\necho '{EVENT}'"));
        let work = a.join("w");
        let first = std::thread::spawn(move || probe_once(&BUSY, cmd, &work, Duration::from_secs(5), || 0));
        std::thread::sleep(Duration::from_millis(200));
        let second = probe_once(&BUSY, fake(&b, "exit 0"), &b.join("w"), Duration::from_secs(5), || 0);
        assert_eq!(second, Err("이미 확인하는 중입니다".into()));
        assert!(first.join().unwrap().is_ok());
        assert!(!BUSY.load(Ordering::SeqCst));
    }
}
