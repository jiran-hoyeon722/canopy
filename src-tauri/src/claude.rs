use crate::git::{is_executable, run_captured};
use serde::Serialize;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const CACHE_FOR: Duration = Duration::from_secs(60);
const SHELL_LIMIT: Duration = Duration::from_secs(3);
const PROBE_LIMIT: Duration = Duration::from_secs(5);
const PATH_MARKER: &str = "__CANOPY_PATH__=";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cli {
    pub found: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Skills {
    pub archify: bool,
    pub oc_diagram: bool,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeStatus {
    pub cli: Cli,
    /// "ok", "missing" or "unknown" (the check itself failed; not treated as logged out).
    pub login: &'static str,
    pub skills: Skills,
    pub ready: bool,
    pub checked_at: u64,
    /// From the same `claude auth status` run; served only by `claude_account`, kept in memory only.
    #[serde(skip)]
    pub account: Option<Account>,
}

/// Who `claude auth status` says is logged in. Shown in the app's own window; never written to disk or logged.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub logged_in: bool,
    pub auth_method: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub org_name: Option<String>,
    /// subscriptionType: pro, max, team, enterprise, …
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plan: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub login_expires_at: Option<String>,
    pub checked_at: u64,
}

// The claude binary and the PATH its processes get. An app opened from Finder has launchd's PATH, and on many Macs
// even a login shell misses ~/.local/bin and nvm (set up in .zshrc only), so the interactive login shell is asked.
pub struct ClaudeEnv {
    pub bin: Option<PathBuf>,
    pub path: OsString,
    shell: Option<OsString>,
}

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).unwrap_or_default()
}

fn shell_path(shell: &OsStr, flags: &str) -> Option<OsString> {
    use std::os::unix::process::CommandExt;
    let mut cmd = Command::new(shell);
    // Fixed script, no user text. Its own session: no controlling terminal for an interactive shell to grab (it would
    // stop on SIGTTIN under `pnpm tauri dev`), and pgid == pid so the timeout also kills what a slow rc file started.
    cmd.args([flags, &format!("printf '\\n{PATH_MARKER}%s\\n' \"$PATH\"")]).env("TERM", "dumb");
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let out = run_captured(&mut cmd, SHELL_LIMIT).ok().filter(|o| o.status.success())?;
    parse_marked_path(&String::from_utf8_lossy(&out.stdout))
}

// An rc file may print its own lines (a banner, nvm notices); only the marked line is the PATH.
fn parse_marked_path(out: &str) -> Option<OsString> {
    out.lines().rev().find_map(|l| l.strip_prefix(PATH_MARKER)).map(str::trim).filter(|p| !p.is_empty()).map(OsString::from)
}

fn nvm_bins(home: &Path) -> Vec<PathBuf> {
    let mut versions: Vec<(Vec<u64>, PathBuf)> = std::fs::read_dir(home.join(".nvm/versions/node"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| {
            let name = e.file_name().to_string_lossy().trim_start_matches('v').to_string();
            (name.split('.').map(|n| n.parse().unwrap_or(0)).collect(), e.path().join("bin"))
        })
        .collect();
    versions.sort_by(|a, b| b.0.cmp(&a.0));
    versions.into_iter().map(|(_, p)| p).collect()
}

fn known_dirs(home: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![home.join(".local/bin"), home.join(".claude/local"), PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")];
    dirs.extend(nvm_bins(home));
    dirs.push(home.join(".volta/bin"));
    dirs.push(home.join(".local/share/mise/shims"));
    dirs
}

fn find_in(dirs: impl IntoIterator<Item = PathBuf>, name: &str) -> Option<PathBuf> {
    dirs.into_iter().map(|d| d.join(name)).find(|p| is_executable(p))
}

/// The usual install locations first (native installer, old local install, Homebrew, npm under nvm/volta/mise),
/// then whatever the user's shell PATH has.
fn find_claude(home: &Path, path: &OsStr) -> Option<PathBuf> {
    find_in(known_dirs(home), "claude").or_else(|| find_in(std::env::split_paths(path), "claude"))
}

// The shell's PATH, with the known install folders appended so a broken rc file still finds claude and node.
fn merged_path(home: &Path, shell: Option<OsString>, inherited: &OsStr) -> OsString {
    let mut all: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        if !p.as_os_str().is_empty() && !all.contains(&p) {
            all.push(p);
        }
    };
    if let Some(s) = &shell {
        std::env::split_paths(s).for_each(&mut add);
    }
    std::env::split_paths(inherited).for_each(&mut add);
    known_dirs(home).into_iter().filter(|d| d.is_dir()).for_each(&mut add);
    std::env::join_paths(all).unwrap_or_else(|_| inherited.to_os_string())
}

fn login_shell_path() -> Option<OsString> {
    std::env::var_os("SHELL").filter(|s| !s.is_empty()).and_then(|s| shell_path(&s, "-ilc").or_else(|| shell_path(&s, "-lc")))
}

fn env_from(home: &Path, shell: Option<OsString>, inherited: &OsStr) -> ClaudeEnv {
    let path = merged_path(home, shell.clone(), inherited);
    ClaudeEnv { bin: find_claude(home, &path), path, shell }
}

fn complete(env: &ClaudeEnv) -> bool {
    env.bin.as_ref().is_some_and(|b| is_executable(b)) && find_in(std::env::split_paths(&env.path), "node").is_some()
}

// A re-check first redoes the cheap part (the known folders, e.g. a node version installed since), and asks the
// shell again only while claude or node is still missing.
fn refreshed(home: &Path, shell: Option<OsString>, inherited: &OsStr, ask_shell: impl FnOnce() -> Option<OsString>) -> ClaudeEnv {
    let env = env_from(home, shell, inherited);
    if complete(&env) { env } else { env_from(home, ask_shell(), inherited) }
}

fn inherited_path() -> OsString {
    std::env::var_os("PATH").unwrap_or_default()
}

static ENV: Mutex<Option<Arc<ClaudeEnv>>> = Mutex::new(None);

// Running the interactive rc files is slow and has side effects, so it happens once; again only on a re-check while
// claude or node is still missing (the user may have just installed them).
fn claude_env(refresh: bool) -> Arc<ClaudeEnv> {
    let mut env = ENV.lock().unwrap();
    let next = match env.as_ref() {
        None => Some(env_from(&home(), login_shell_path(), &inherited_path())),
        Some(e) if refresh && !complete(e) => Some(refreshed(&home(), e.shell.clone(), &inherited_path(), login_shell_path)),
        Some(_) => None,
    };
    if let Some(n) = next {
        *env = Some(Arc::new(n));
    }
    env.clone().unwrap()
}

/// The resolved claude binary, for the diagram runner. None when Claude Code is not installed.
pub fn claude_bin() -> Option<PathBuf> {
    claude_env(false).bin.clone()
}

/// A claude process with the app's environment (the keychain read needs it, so it is never cleared), the shell's
/// PATH (hooks and Archify run `node`), and without the markers a parent Claude Code session leaves behind.
pub fn command(bin: &Path) -> Command {
    command_with(bin, &claude_env(false).path)
}

fn parse_version(out: &str) -> Option<String> {
    let first = out.trim().split_whitespace().next()?;
    let parts: Vec<&str> = first.split('.').collect();
    (parts.len() >= 3 && parts[..3].iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))).then(|| parts[..3].join("."))
}

fn parse_login(success: bool, out: &str) -> &'static str {
    let logged_in = serde_json::from_str::<serde_json::Value>(out.trim()).ok().and_then(|v| v.get("loggedIn").and_then(|b| b.as_bool()));
    match logged_in {
        Some(true) if success => "ok",
        Some(false) => "missing",
        _ => "unknown",
    }
}

fn parse_account(out: &str) -> Option<Account> {
    let v = serde_json::from_str::<serde_json::Value>(out.trim()).ok()?;
    let logged_in = v.get("loggedIn")?.as_bool()?;
    let text = |k: &str| v.get(k).and_then(|x| x.as_str()).map(str::trim).filter(|x| !x.is_empty()).map(str::to_string);
    Some(Account {
        logged_in,
        auth_method: text("authMethod").unwrap_or_else(|| "none".into()),
        email: text("email"),
        org_name: text("orgName"),
        plan: text("subscriptionType"),
        login_expires_at: text("loginExpiresAt"),
        checked_at: now_ms(),
    })
}

fn run(cmd: &mut Command) -> Option<(bool, String)> {
    let out = run_captured(cmd, PROBE_LIMIT).ok()?;
    Some((out.status.success(), String::from_utf8_lossy(&out.stdout).into_owned()))
}

/// Where the user's skills live (`~/.claude/skills`, or under CLAUDE_CONFIG_DIR).
pub fn skills_dir() -> PathBuf {
    config_dir(&home()).join("skills")
}

pub fn home_dir() -> PathBuf {
    home()
}

fn config_dir(home: &Path) -> PathBuf {
    std::env::var_os("CLAUDE_CONFIG_DIR").filter(|d| !d.is_empty()).map(PathBuf::from).unwrap_or_else(|| home.join(".claude"))
}

// Archify runs `node bin/archify.mjs`, so without node on the PATH the skill counts as missing.
fn skills(config: &Path, path: &OsStr) -> Skills {
    let node = find_in(std::env::split_paths(path), "node").is_some();
    let has = |name: &str| node && config.join("skills").join(name).join("SKILL.md").is_file();
    Skills { archify: has("archify"), oc_diagram: has("oc-diagram") }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn probe(env: &ClaudeEnv, config: &Path) -> ClaudeStatus {
    let skills = skills(config, &env.path);
    let Some(bin) = env.bin.as_deref() else {
        return ClaudeStatus { cli: Cli { found: false, path: None, version: None }, login: "unknown", skills, ready: false, checked_at: now_ms(), account: None };
    };
    let version = run(command_with(bin, &env.path).arg("--version")).and_then(|(_, out)| parse_version(&out));
    let auth = run(command_with(bin, &env.path).args(["auth", "status"]));
    let login = auth.as_ref().map_or("unknown", |(ok, out)| parse_login(*ok, out));
    let account = auth.and_then(|(_, out)| parse_account(&out));
    let ready = login != "missing" && skills.archify;
    ClaudeStatus { cli: Cli { found: true, path: Some(bin.to_string_lossy().into_owned()), version }, login, skills, ready, checked_at: now_ms(), account }
}

fn command_with(bin: &Path, path: &OsStr) -> Command {
    use std::os::unix::process::CommandExt;
    let mut cmd = Command::new(bin);
    cmd.env("PATH", path).process_group(0);
    strip_session_markers(&mut cmd, std::env::vars_os().map(|(k, _)| k));
    cmd
}

// Set when Canopy itself was started from inside Claude Code (`pnpm tauri dev`); claude reads them as nesting.
fn strip_session_markers(cmd: &mut Command, keys: impl Iterator<Item = OsString>) {
    for key in keys {
        let k = key.to_string_lossy();
        if k == "CLAUDECODE" || k.starts_with("CLAUDE_CODE_") {
            cmd.env_remove(&key);
        }
    }
}

static CACHE: Mutex<Option<(Instant, ClaudeStatus)>> = Mutex::new(None);

/// Installed, logged in, skills present. Cached for a minute; `force` re-checks (the user is back from installing
/// or logging in elsewhere). Holding the lock while probing makes overlapping calls share one check.
pub fn status(force: bool) -> ClaudeStatus {
    let mut cache = CACHE.lock().unwrap();
    if let Some((at, s)) = cache.as_ref() {
        if !force && at.elapsed() < CACHE_FOR {
            return s.clone();
        }
    }
    let env = claude_env(force);
    let s = probe(&env, &config_dir(&home()));
    *cache = Some((Instant::now(), s.clone()));
    s
}

/// The account behind the cached status: one `claude auth status` run answers both. None when claude is missing or
/// its answer could not be read.
pub fn account(force: bool) -> Option<Account> {
    status(force).account
}

/// A run just failed on authentication: the cached status says logged out until the next real check.
pub fn mark_logged_out() {
    if let Some((_, s)) = CACHE.lock().unwrap().as_mut() {
        s.login = "missing";
        s.ready = false;
        if let Some(a) = s.account.as_mut() {
            a.logged_in = false;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn temp(tag: &str) -> PathBuf {
        static N: AtomicUsize = AtomicUsize::new(0);
        let p = std::env::temp_dir().join(format!("canopy-claude-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    fn script(path: &Path, body: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, format!("#!/bin/sh\n{body}\n")).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn fake_claude(path: &Path, auth: &str) {
        script(path, &format!("case \"$1\" in --version) echo '2.1.339 (Claude Code)';; auth) {auth};; *) exit 2;; esac"));
    }

    fn env_for(bin: Option<PathBuf>, path: &[&Path]) -> ClaudeEnv {
        ClaudeEnv { bin, path: std::env::join_paths(path).unwrap(), shell: None }
    }

    #[test]
    fn prefers_the_native_install_over_the_path() {
        let home = temp("home");
        let other = temp("other");
        script(&home.join(".local/bin/claude"), "exit 0");
        script(&other.join("claude"), "exit 0");
        assert_eq!(find_claude(&home, other.as_os_str()), Some(home.join(".local/bin/claude")));
    }

    #[test]
    fn picks_the_newest_nvm_node_and_skips_non_executables() {
        let home = temp("nvm");
        for v in ["v9.0.0", "v24.14.1", "v18.2.0"] {
            script(&home.join(format!(".nvm/versions/node/{v}/bin/claude")), "exit 0");
        }
        let plain = home.join(".local/bin/claude");
        std::fs::create_dir_all(plain.parent().unwrap()).unwrap();
        std::fs::write(&plain, "not executable").unwrap();
        assert_eq!(find_claude(&home, OsStr::new("")), Some(home.join(".nvm/versions/node/v24.14.1/bin/claude")));
    }

    #[test]
    fn falls_back_to_the_shell_path_and_reports_none_when_absent() {
        let home = temp("bare");
        let dir = temp("custom");
        assert_eq!(find_claude(&home, dir.as_os_str()), None);
        script(&dir.join("claude"), "exit 0");
        assert_eq!(find_claude(&home, dir.as_os_str()), Some(dir.join("claude")));
    }

    #[test]
    fn reads_the_marked_path_past_rc_file_noise() {
        assert_eq!(parse_marked_path("Welcome!\nnvm: using v24\n\n__CANOPY_PATH__=/a/bin:/b/bin\n"), Some(OsString::from("/a/bin:/b/bin")));
        assert_eq!(parse_marked_path("no marker here\n"), None);
        assert_eq!(parse_marked_path("__CANOPY_PATH__=\n"), None);
    }

    #[test]
    fn asks_the_real_shell_for_its_path() {
        let path = shell_path(OsStr::new("/bin/sh"), "-c").expect("sh prints its PATH");
        assert!(!path.is_empty());
    }

    #[test]
    fn merged_path_keeps_shell_order_and_adds_known_dirs_once() {
        let home = temp("merge");
        std::fs::create_dir_all(home.join(".local/bin")).unwrap();
        let shell = std::env::join_paths(["/x/bin", "/usr/bin"]).unwrap();
        let merged = merged_path(&home, Some(shell), OsStr::new("/usr/bin:/bin"));
        let dirs: Vec<PathBuf> = std::env::split_paths(&merged).collect();
        assert_eq!(&dirs[..3], &[PathBuf::from("/x/bin"), PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
        assert_eq!(dirs.iter().filter(|d| **d == home.join(".local/bin")).count(), 1);
    }

    #[test]
    fn a_recheck_picks_up_node_installed_after_claude_was_found() {
        let home = temp("late-node");
        script(&home.join(".local/bin/claude"), "exit 0");
        let first = env_from(&home, None, OsStr::new("/nowhere"));
        assert!(first.bin.is_some() && !complete(&first));

        script(&home.join(".nvm/versions/node/v25.0.0/bin/node"), "exit 0");
        let again = refreshed(&home, first.shell.clone(), OsStr::new("/nowhere"), || panic!("the known folders were enough"));
        assert!(complete(&again));

        let bare = temp("late-node-shell");
        let shell_dir = temp("late-node-shell-bin");
        script(&shell_dir.join("claude"), "exit 0");
        script(&shell_dir.join("node"), "exit 0");
        let asked = refreshed(&bare, None, OsStr::new("/nowhere"), || Some(shell_dir.clone().into_os_string()));
        assert!(complete(&asked));
        assert_eq!(asked.shell, Some(shell_dir.into_os_string()));
    }

    #[test]
    fn parses_the_version_line() {
        assert_eq!(parse_version("2.1.339 (Claude Code)\n"), Some("2.1.339".into()));
        assert_eq!(parse_version("1.0.0-beta.2"), None);
        assert_eq!(parse_version("Claude Code"), None);
        assert_eq!(parse_version(""), None);
    }

    #[test]
    fn maps_auth_status_to_login() {
        assert_eq!(parse_login(true, r#"{"loggedIn": true, "authMethod": "claude.ai"}"#), "ok");
        assert_eq!(parse_login(false, r#"{"loggedIn": false, "authMethod": "none"}"#), "missing");
        assert_eq!(parse_login(false, "Not logged in. Run claude auth login to authenticate."), "unknown");
        assert_eq!(parse_login(false, r#"{"loggedIn": true}"#), "unknown");
        assert_eq!(parse_login(true, ""), "unknown");
    }

    #[test]
    fn maps_auth_status_to_the_account() {
        let a = parse_account(r#"{"loggedIn": true, "authMethod": "claude.ai", "email": "dev@example.com", "orgId": "o", "orgName": "Example Org", "subscriptionType": "team", "loginExpiresAt": "2027-01-06T04:28:00.690Z"}"#).unwrap();
        assert!(a.logged_in);
        assert_eq!(a.auth_method, "claude.ai");
        assert_eq!(a.email.as_deref(), Some("dev@example.com"));
        assert_eq!(a.org_name.as_deref(), Some("Example Org"));
        assert_eq!(a.plan.as_deref(), Some("team"));
        assert_eq!(a.login_expires_at.as_deref(), Some("2027-01-06T04:28:00.690Z"));
        let json = serde_json::to_value(&a).unwrap();
        assert_eq!(json["orgName"], "Example Org");
        assert!(json.get("orgId").is_none(), "only the fields the page shows are passed on");

        let out = parse_account(r#"{"loggedIn": false, "authMethod": "none", "loginExpiresAt": null, "email": ""}"#).unwrap();
        assert!(!out.logged_in && out.email.is_none() && out.login_expires_at.is_none());
        let json = serde_json::to_value(&out).unwrap();
        assert!(json.get("email").is_none() && json.get("plan").is_none());
        assert_eq!(parse_account("Not logged in."), None);
        assert_eq!(parse_account(r#"{"authMethod": "none"}"#), None);
    }

    #[test]
    fn the_status_check_reads_the_account_once_and_never_serializes_it() {
        let root = temp("account");
        let bin = root.join("bin/claude");
        let count = root.join("auth-runs");
        fake_claude(&bin, &format!(r#"echo x >> '{}'; echo '{{"loggedIn": true, "email": "dev@example.com", "subscriptionType": "max"}}'"#, count.display()));
        let s = probe(&env_for(Some(bin), &[&root.join("bin")]), &root);
        assert_eq!(s.account.as_ref().and_then(|a| a.plan.as_deref()), Some("max"));
        assert_eq!(std::fs::read_to_string(&count).unwrap().lines().count(), 1);
        assert!(!serde_json::to_string(&s).unwrap().contains("example.com"), "claude_status never carries the account");
    }

    #[test]
    fn status_is_ready_with_cli_login_and_archify() {
        let root = temp("ready");
        let bin = root.join("bin/claude");
        fake_claude(&bin, r#"echo '{"loggedIn": true, "email": "x"}'"#);
        script(&root.join("bin/node"), "exit 0");
        script(&root.join("config/skills/archify/SKILL.md"), "");
        let s = probe(&env_for(Some(bin.clone()), &[&root.join("bin")]), &root.join("config"));
        assert_eq!(s.cli, Cli { found: true, path: Some(bin.to_string_lossy().into()), version: Some("2.1.339".into()) });
        assert_eq!(s.login, "ok");
        assert_eq!(s.skills, Skills { archify: true, oc_diagram: false });
        assert!(s.ready);
        let json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["skills"]["ocDiagram"], false);
        assert!(json["checkedAt"].as_u64().unwrap() > 0);
    }

    #[test]
    fn status_locks_when_logged_out_or_skill_or_node_missing() {
        let root = temp("locked");
        let bin = root.join("bin/claude");
        fake_claude(&bin, r#"echo '{"loggedIn": false}'; exit 1"#);
        script(&root.join("config/skills/archify/SKILL.md"), "");
        script(&root.join("config/skills/oc-diagram/SKILL.md"), "");
        let env = env_for(Some(bin.clone()), &[&root.join("bin")]);
        let s = probe(&env, &root.join("config"));
        assert_eq!(s.login, "missing");
        assert_eq!(s.skills, Skills { archify: false, oc_diagram: false }, "no node on the PATH");
        assert!(!s.ready);

        script(&root.join("bin/node"), "exit 0");
        fake_claude(&bin, r#"echo '{"loggedIn": true}'"#);
        assert_eq!(probe(&env, &root.join("config")).skills, Skills { archify: true, oc_diagram: true });
        assert!(!probe(&env, &root.join("nowhere")).ready);
    }

    #[test]
    fn unreadable_auth_status_is_unknown_and_does_not_lock() {
        let root = temp("unknown");
        let bin = root.join("bin/claude");
        fake_claude(&bin, "echo 'something else'; exit 3");
        script(&root.join("bin/node"), "exit 0");
        script(&root.join("config/skills/archify/SKILL.md"), "");
        let s = probe(&env_for(Some(bin), &[&root.join("bin")]), &root.join("config"));
        assert_eq!(s.login, "unknown");
        assert!(s.ready);
    }

    #[test]
    fn missing_cli_is_not_ready() {
        let root = temp("none");
        let s = probe(&env_for(None, &[&root]), &root);
        assert_eq!(s.cli, Cli { found: false, path: None, version: None });
        assert!(!s.ready);
        let json = serde_json::to_value(&s).unwrap();
        assert!(json["cli"].get("path").is_none());
    }

    #[test]
    fn child_processes_get_the_shell_path_without_a_parent_sessions_markers() {
        let root = temp("env");
        let bin = root.join("claude");
        script(&bin, "echo \"$PATH\"");
        let (_, out) = run(&mut command_with(&bin, OsStr::new("/only/this"))).unwrap();
        assert_eq!(out.trim(), "/only/this");

        let mut cmd = Command::new("true");
        strip_session_markers(&mut cmd, ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "HOME", "CLAUDE_CONFIG_DIR"].into_iter().map(OsString::from));
        let removed: Vec<_> = cmd.get_envs().filter(|(_, v)| v.is_none()).map(|(k, _)| k.to_string_lossy().into_owned()).collect();
        assert_eq!(removed, ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]);
    }
}
