use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
pub const WORKTREE: &str = "WORKTREE";
const MAX_PATCH_BYTES: usize = 200 * 1024;
// One diff's patches together: past either cap the rest of the files are listed (with their counts) but not read.
const MAX_DIFF_BYTES: usize = 2 * 1024 * 1024;
const MAX_DIFF_FILES: usize = 300;
const MAX_SIDE_BYTES: usize = 1024 * 1024;
const MAX_SIDE_LINES: usize = 20_000;
const SKIP_DIRS: [&str; 6] = ["node_modules", "target", "dist", "build", "Library", "vendor"];
const FETCH_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub path: String,
    pub name: String,
    /// "repo", "submodule" or "worktree" (a linked worktree).
    pub kind: &'static str,
    /// The superproject's working tree for a submodule, the main checkout for a linked worktree.
    pub linked_to: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRef {
    pub name: String,
    pub kind: &'static str,
    pub is_head: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub sha: String,
    pub parents: Vec<String>,
    pub author: String,
    pub email: String,
    pub time: i64,
    pub subject: String,
    pub refs: Vec<GitRef>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoLog {
    pub head: Option<String>,
    pub branch: Option<String>,
    pub uncommitted: u32,
    pub fingerprint: String,
    pub ahead: Option<u32>,
    pub behind: Option<u32>,
    pub commits: Vec<Commit>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub name: Option<String>,
    pub email: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoFingerprint {
    pub refs: String,
    pub uncommitted: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    pub old_path: Option<String>,
    pub status: String,
    pub additions: Option<u32>,
    pub deletions: Option<u32>,
    pub binary: bool,
    pub truncated: bool,
    /// The diff hit MAX_DIFF_BYTES or MAX_DIFF_FILES before this file's patch, so `patch` is empty.
    pub omitted: bool,
    pub patch: String,
}

fn git_cmd(repo: &Path) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(repo)
        // Repos found by a scan are untrusted: never let their config run programs or rewrite output shape.
        .args([
            "-c", "core.quotepath=false", "-c", "color.ui=false",
            "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
            "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false",
        ])
        .env("GIT_OPTIONAL_LOCKS", "0");
    cmd
}

#[cfg(test)]
thread_local! {
    static SPAWNED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

// A repo's config can name filter drivers that its .gitattributes (or .git/info/attributes) then runs on every
// working-tree read. Each one it names is blanked for the command; reading config itself runs nothing.
fn without_filters(repo: &Path) -> Result<Command, String> {
    #[cfg(test)]
    SPAWNED.with(|n| n.set(n.get() + 1));
    let out = git_cmd(repo)
        .args(["config", "-z", "--name-only", "--get-regexp", r"^filter\."])
        .output()
        .map_err(|e| format!("git 실행 실패: {e}"))?;
    // Exit code 1 means no such keys.
    if !out.status.success() && out.status.code() != Some(1) {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let mut names: Vec<String> = String::from_utf8_lossy(&out.stdout)
        .split('\0')
        .filter_map(|k| k.strip_prefix("filter.")?.rsplit_once('.').map(|(name, _)| name.to_string()))
        .collect();
    names.sort();
    names.dedup();
    let mut cmd = git_cmd(repo);
    let mut n = 0;
    for name in &names {
        for (var, value) in [("clean", ""), ("smudge", ""), ("process", ""), ("required", "false")] {
            cmd.env(format!("GIT_CONFIG_KEY_{n}"), format!("filter.{name}.{var}")).env(format!("GIT_CONFIG_VALUE_{n}"), value);
            n += 1;
        }
    }
    cmd.env("GIT_CONFIG_COUNT", n.to_string());
    Ok(cmd)
}

fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    git_with(git_cmd(repo), args)
}

fn git_with(mut cmd: Command, args: &[&str]) -> Result<String, String> {
    #[cfg(test)]
    SPAWNED.with(|n| n.set(n.get() + 1));
    let out = cmd
        .args(args)
        .output()
        .map_err(|e| format!("git 실행 실패: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

// Where a capped read stopped; `partial` when it stopped inside a patch rather than before one.
struct Cut {
    partial: bool,
}

// `git diff --patch` read up to max_bytes and max_files patches; past either the process is killed instead of
// producing (and holding in memory) the rest of a huge diff.
fn git_patch_capped(mut cmd: Command, args: &[&str], max_bytes: usize, max_files: usize) -> Result<(String, Option<Cut>), String> {
    use std::io::{BufRead, BufReader, Read};
    #[cfg(test)]
    SPAWNED.with(|n| n.set(n.get() + 1));
    let mut child = cmd
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("git 실행 실패: {e}"))?;
    // Drained alongside stdout: per-file warnings (core.autocrlf) can fill the stderr pipe and stall git otherwise.
    let stderr = child.stderr.take().map(|mut e| {
        std::thread::spawn(move || {
            let mut err = String::new();
            let _ = e.read_to_string(&mut err);
            err
        })
    });
    let mut out = Vec::new();
    let mut files = 0;
    let mut cut = None;
    let mut reader = BufReader::new(child.stdout.take().expect("piped stdout"));
    let mut line = Vec::new();
    let read = loop {
        line.clear();
        // Bounded so one enormous line (a minified bundle) is not pulled into memory whole.
        let budget = (max_bytes - out.len() + 1) as u64;
        match (&mut reader).take(budget).read_until(b'\n', &mut line) {
            Err(e) => break Err(format!("git 출력 읽기 실패: {e}")),
            Ok(0) => break Ok(()),
            Ok(_) => {}
        }
        let header = line.starts_with(b"diff --git ");
        if header {
            if files == max_files {
                cut = Some(Cut { partial: false });
                break Ok(());
            }
            files += 1;
        }
        if out.len() + line.len() > max_bytes {
            cut = Some(Cut { partial: !header && files > 0 });
            break Ok(());
        }
        out.extend_from_slice(&line);
    };
    drop(reader);
    if cut.is_some() || read.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(|e| format!("git 실행 실패: {e}"));
    let err = stderr.and_then(|t| t.join().ok()).unwrap_or_default();
    read?;
    if cut.is_none() && !status?.success() {
        return Err(err.trim().to_string());
    }
    Ok((String::from_utf8_lossy(&out).into_owned(), cut))
}

fn repo_path(path: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    if !p.is_absolute() || !p.join(".git").exists() {
        return Err(format!("git 레포가 아닙니다: {path}"));
    }
    Ok(p)
}

// Revisions come from the webview; rejecting anything but hex stops them being read as git options.
fn check_rev(rev: &str) -> Result<(), String> {
    let ok = rev.len() >= 4 && rev.len() <= 64 && rev.chars().all(|c| c.is_ascii_hexdigit());
    if ok { Ok(()) } else { Err(format!("잘못된 커밋 해시: {rev}")) }
}

pub fn scan(root: &str, depth: u8) -> Result<Vec<RepoInfo>, String> {
    let root = PathBuf::from(root);
    if !root.is_dir() {
        return Err(format!("폴더가 없습니다: {}", root.display()));
    }
    let mut found = Vec::new();
    walk(&root, depth, &mut found);
    found.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(found)
}

fn walk(dir: &Path, depth: u8, found: &mut Vec<RepoInfo>) {
    // Keep descending after a hit: a workspace folder is often itself a repo holding other repos.
    if dir.join(".git").exists() {
        let (kind, linked_to) = repo_kind(dir);
        found.push(RepoInfo {
            path: dir.to_string_lossy().into_owned(),
            name: dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            kind,
            linked_to,
        });
    }
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) {
            continue;
        }
        if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            walk(&entry.path(), depth - 1, found);
        }
    }
}

// Reads the .git file and the folder it points at instead of running git: a scan of 60 repos stays a few file reads.
// A submodule that still keeps its own .git folder (added from an existing clone, never absorbed) reads as a plain repo.
fn repo_kind(dir: &Path) -> (&'static str, Option<String>) {
    let plain = ("repo", None);
    let Some(git_dir) = linked_git_dir(dir) else { return plain };
    if let Ok(common) = fs::read_to_string(git_dir.join("commondir")) {
        let Ok(common) = fs::canonicalize(git_dir.join(common.trim())) else { return plain };
        let main = if common.file_name().is_some_and(|n| n == ".git") {
            common.parent().map(Path::to_path_buf).unwrap_or(common)
        } else {
            // A worktree of a submodule: its common dir sits in .git/modules and names the checkout in core.worktree.
            core_worktree(&common).unwrap_or(common)
        };
        return ("worktree", Some(main.to_string_lossy().into_owned()));
    }
    let names: Vec<_> = git_dir.components().map(|c| c.as_os_str()).collect();
    let Some(at) = names.windows(2).position(|w| w[0] == ".git" && w[1] == "modules") else { return plain };
    // The superproject is the nearest repo above whose git folder holds this one under modules/, so a repo in between is skipped.
    let owner = dir.ancestors().skip(1).find(|a| {
        let own = if a.join(".git").is_dir() { fs::canonicalize(a.join(".git")).ok() } else { linked_git_dir(a) };
        own.is_some_and(|g| git_dir.starts_with(g.join("modules")))
    });
    let sup = owner.map(Path::to_path_buf).unwrap_or_else(|| names[..at].iter().collect());
    ("submodule", Some(sup.to_string_lossy().into_owned()))
}

fn linked_git_dir(dir: &Path) -> Option<PathBuf> {
    let dot_git = fs::read_to_string(dir.join(".git")).ok()?;
    let target = dot_git.lines().next()?.strip_prefix("gitdir:")?;
    fs::canonicalize(dir.join(target.trim())).ok()
}

fn core_worktree(git_dir: &Path) -> Option<PathBuf> {
    let config = fs::read_to_string(git_dir.join("config")).ok()?;
    let mut in_core = false;
    for line in config.lines().map(str::trim) {
        if line.starts_with('[') {
            in_core = line.eq_ignore_ascii_case("[core]");
        } else if let Some((key, value)) = line.split_once('=').filter(|_| in_core) {
            if key.trim().eq_ignore_ascii_case("worktree") {
                return fs::canonicalize(git_dir.join(value.trim().trim_matches('"'))).ok();
            }
        }
    }
    None
}

fn parse_refs(decoration: &str, head_branch: Option<&str>) -> Vec<GitRef> {
    let mut refs = Vec::new();
    for part in decoration.split(", ").map(str::trim).filter(|s| !s.is_empty()) {
        let part = part.strip_prefix("HEAD -> ").unwrap_or(part);
        let (name, kind) = if let Some(t) = part.strip_prefix("tag: refs/tags/") {
            (t, "tag")
        } else if let Some(b) = part.strip_prefix("refs/heads/") {
            (b, "local")
        } else if let Some(r) = part.strip_prefix("refs/remotes/") {
            if r.ends_with("/HEAD") { continue; }
            (r, "remote")
        } else {
            continue;
        };
        refs.push(GitRef {
            name: name.to_string(),
            kind,
            is_head: kind == "local" && Some(name) == head_branch,
        });
    }
    refs
}

// A path filter is passed after `--`, so it is never read as an option; it may still be a pathspec glob.
fn check_path_filter(filter: &str) -> Result<(), String> {
    let bad = filter.trim().is_empty() || filter.len() > 1024 || filter.chars().any(|c| c == '\0' || c == '\n' || c == '\r');
    if bad { Err(format!("잘못된 경로 필터: {filter}")) } else { Ok(()) }
}

pub fn log(path: &str, limit: u32, filter: Option<&str>) -> Result<RepoLog, String> {
    let repo = repo_path(path)?;
    if let Some(f) = filter { check_path_filter(f)?; }
    // One status call answers HEAD, branch, ahead/behind and the uncommitted count: 3 git processes per log instead of 8.
    let st = read_status(&repo, true).unwrap_or_else(|_| fallback_status(&repo));
    let (head, branch, uncommitted) = (st.head.clone(), st.branch.clone(), st.uncommitted);
    let fingerprint = refs_fingerprint(&repo, &st);

    let limit = format!("-n{}", limit.clamp(1, 5000));
    // Not --all: that would pull refs/stash internals into the graph.
    let mut args = vec![
        "log", "--branches", "--remotes", "--tags", "--date-order", "--decorate=full", limit.as_str(),
        "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D%x1e",
    ];
    if head.is_some() { args.push("HEAD"); }
    if let Some(f) = filter {
        // --parents rewrites parents to the nearest commit that also touched the path, so the graph stays connected.
        args.extend(["--parents", "--", f.trim()]);
    }
    let commits = match git(&repo, &args) {
        Err(e) if filter.is_some() => return Err(e),
        Err(_) => Vec::new(),
        Ok(raw) => raw.split('\x1e')
            .map(|r| r.trim_start_matches('\n'))
            .filter(|r| !r.is_empty())
            .filter_map(|r| {
                let f: Vec<&str> = r.split('\x1f').collect();
                if f.len() < 7 { return None; }
                Some(Commit {
                    sha: f[0].to_string(),
                    parents: f[1].split_whitespace().map(String::from).collect(),
                    author: f[2].to_string(),
                    email: f[3].to_string(),
                    time: f[4].parse().unwrap_or(0),
                    subject: f[5].to_string(),
                    refs: parse_refs(f[6].trim_end(), branch.as_deref()),
                })
            })
            .collect(),
    };
    let (ahead, behind) = match st.ahead_behind {
        Some((a, b)) => (Some(a), Some(b)),
        None => (None, None),
    };
    Ok(RepoLog { head, branch, uncommitted, fingerprint, ahead, behind, commits })
}

#[derive(Debug, Default, PartialEq)]
struct Status {
    head: Option<String>,
    branch: Option<String>,
    /// Commits HEAD has that its upstream lacks, and the reverse. None when the branch tracks nothing.
    ahead_behind: Option<(u32, u32)>,
    uncommitted: u32,
}

fn parse_status(out: &str) -> Status {
    let mut st = Status::default();
    for line in out.lines().filter(|l| !l.is_empty()) {
        let Some(header) = line.strip_prefix("# ") else {
            st.uncommitted += 1;
            continue;
        };
        if let Some(oid) = header.strip_prefix("branch.oid ") {
            st.head = (oid != "(initial)").then(|| oid.to_string());
        } else if let Some(name) = header.strip_prefix("branch.head ") {
            st.branch = (name != "(detached)").then(|| name.to_string());
        } else if let Some(ab) = header.strip_prefix("branch.ab ") {
            let mut it = ab.split_whitespace();
            let ahead = it.next().and_then(|a| a.strip_prefix('+')?.parse().ok());
            let behind = it.next().and_then(|b| b.strip_prefix('-')?.parse().ok());
            st.ahead_behind = ahead.zip(behind);
        }
    }
    st
}

fn read_status(repo: &Path, ahead_behind: bool) -> Result<Status, String> {
    let ab = if ahead_behind { "--ahead-behind" } else { "--no-ahead-behind" };
    git(repo, &["status", "--porcelain=v2", "--branch", ab]).map(|out| parse_status(&out))
}

// When status itself fails (a broken index, say) the graph can still be read.
fn fallback_status(repo: &Path) -> Status {
    let read = |args: &[&str]| git(repo, args).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    Status {
        head: read(&["rev-parse", "--verify", "-q", "HEAD"]),
        branch: read(&["symbolic-ref", "--short", "-q", "HEAD"]),
        ahead_behind: None,
        uncommitted: 0,
    }
}

/// The user's git identity outside any repo, for the `@me` search qualifier.
pub fn identity() -> Identity {
    let dir = std::env::var_os("HOME").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("/"));
    let read = |key: &str| {
        Command::new("git")
            .args(["config", "--get", key])
            .current_dir(&dir)
            .stdin(Stdio::null())
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|s| !s.is_empty())
    };
    Identity { name: read("user.name"), email: read("user.email") }
}

/// A short hash of where HEAD and every branch, remote branch and tag point. Equal hashes mean the graph is unchanged.
fn refs_fingerprint(repo: &Path, st: &Status) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    st.head.hash(&mut h);
    st.branch.hash(&mut h);
    git(repo, &["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes", "refs/tags"])
        .unwrap_or_default()
        .hash(&mut h);
    format!("{:016x}", h.finish())
}

/// The uncommitted file count alone: the cheap path for index-only changes.
pub fn status_count(path: &str) -> Result<u32, String> {
    read_status(&repo_path(path)?, false).map(|st| st.uncommitted)
}

/// What the safety-net poll compares instead of re-reading the whole log.
pub fn fingerprint(path: &str) -> Result<RepoFingerprint, String> {
    let repo = repo_path(path)?;
    // No ahead/behind walk: the poll only needs to know whether anything moved.
    let st = read_status(&repo, false)?;
    Ok(RepoFingerprint { refs: refs_fingerprint(&repo, &st), uncommitted: st.uncommitted })
}

#[derive(Debug, PartialEq)]
enum Side {
    Rev(String),
    Worktree,
}

// Always base -> target: `sha` is the base, `compare_to` the target; WORKTREE alone means HEAD -> working tree.
// Returns the `git diff` arguments and what each side of the diff is read from; None when there is nothing to compare.
fn diff_range(repo: &Path, sha: &str, compare_to: Option<&str>) -> Result<Option<(Vec<String>, Side, Side)>, String> {
    Ok(Some(match (sha, compare_to) {
        (WORKTREE, None) => (vec!["HEAD".into()], Side::Rev("HEAD".into()), Side::Worktree),
        (WORKTREE, Some(WORKTREE)) => return Ok(None),
        (WORKTREE, Some(b)) => { check_rev(b)?; (vec!["-R".into(), b.into()], Side::Worktree, Side::Rev(b.into())) }
        (a, Some(WORKTREE)) => { check_rev(a)?; (vec![a.into()], Side::Rev(a.into()), Side::Worktree) }
        (a, Some(b)) => { check_rev(a)?; check_rev(b)?; (vec![a.into(), b.into()], Side::Rev(a.into()), Side::Rev(b.into())) }
        (a, None) => {
            check_rev(a)?;
            let parent = git(repo, &["rev-parse", "--verify", "-q", &format!("{a}^1")])
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|_| EMPTY_TREE.to_string());
            (vec![parent.clone(), a.into()], Side::Rev(parent), Side::Rev(a.into()))
        }
    }))
}

pub fn diff(path: &str, sha: &str, compare_to: Option<&str>) -> Result<Vec<FileChange>, String> {
    let repo = repo_path(path)?;
    let Some((range, base, target)) = diff_range(&repo, sha, compare_to)? else { return Ok(Vec::new()) };
    let range: Vec<&str> = range.iter().map(String::as_str).collect();
    let worktree = matches!(base, Side::Worktree) || matches!(target, Side::Worktree);
    // Only working-tree reads go through filter drivers; diffs of two commits skip the extra config read.
    let filter_env: Vec<(std::ffi::OsString, std::ffi::OsString)> = if worktree {
        without_filters(&repo)?.get_envs().filter_map(|(k, v)| Some((k.to_os_string(), v?.to_os_string()))).collect()
    } else {
        Vec::new()
    };

    let args = |extra: &[&'static str]| {
        let mut args = vec!["diff", "-M", "--no-textconv", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"];
        args.extend_from_slice(extra);
        args.extend_from_slice(&range);
        args
    };
    let cmd = || {
        let mut cmd = git_cmd(&repo);
        cmd.envs(filter_env.iter().cloned());
        cmd
    };
    let run = |extra: &[&'static str]| git_with(cmd(), &args(extra));

    let mut status_by_path: HashMap<String, (String, Option<String>)> = HashMap::new();
    for line in run(&["--name-status"])?.lines() {
        let cols: Vec<&str> = line.split('\t').collect();
        match cols.as_slice() {
            [st, old, new] => { status_by_path.insert(new.to_string(), (st[..1].to_string(), Some(old.to_string()))); }
            [st, p] => { status_by_path.insert(p.to_string(), (st[..1].to_string(), None)); }
            _ => {}
        }
    }

    let mut stat_by_path: HashMap<String, (Option<u32>, Option<u32>)> = HashMap::new();
    for line in run(&["--numstat"])?.lines() {
        let cols: Vec<&str> = line.split('\t').collect();
        if cols.len() < 3 { continue; }
        let p = cols[2..].join("\t");
        let p = match p.split_once(" => ") {
            Some((_, new)) if !p.contains('{') => new.to_string(),
            _ => expand_rename(&p),
        };
        stat_by_path.insert(p, (cols[0].parse().ok(), cols[1].parse().ok()));
    }

    let (patch, cut) = git_patch_capped(cmd(), &args(&["--patch"]), MAX_DIFF_BYTES, MAX_DIFF_FILES)?;
    let mut patches: HashMap<String, String> = HashMap::new();
    let mut last = None;
    for chunk in patch.split("\ndiff --git ").map(|c| c.trim_start_matches("diff --git ")) {
        if chunk.is_empty() { continue; }
        let mut target = None;
        for l in chunk.lines().take(8) {
            // git appends a tab to ---/+++ paths that contain spaces.
            if let Some(p) = l.strip_prefix("+++ b/") { target = Some(p.trim_end_matches('\t').to_string()); break; }
            if let Some(p) = l.strip_prefix("rename to ") { target = Some(p.to_string()); break; }
            if let Some(p) = l.strip_prefix("--- a/") { target = Some(p.trim_end_matches('\t').to_string()); }
        }
        // Binary, mode-only and empty-file patches have no ---/+++ lines; their header "a/P b/P" still names P.
        if target.is_none() {
            let head = chunk.lines().next().unwrap_or("");
            let n = head.len().saturating_sub(5) / 2;
            if head.len() == 2 * n + 5 && head.is_char_boundary(n + 2) && head.is_char_boundary(n + 5)
                && head.starts_with("a/") && &head[n + 2..n + 5] == " b/" && head[2..n + 2] == head[n + 5..]
            {
                target = Some(head[n + 5..].to_string());
            }
        }
        last = target.clone();
        if let Some(t) = target {
            patches.insert(t, format!("diff --git {chunk}"));
        }
    }
    // Judged by what was parsed, not by position: a type change prints two patches for one name-status row.
    let cut_short = if cut.as_ref().is_some_and(|c| c.partial) { last } else { None };

    let mut files: Vec<FileChange> = status_by_path
        .into_iter()
        .map(|(path, (status, old_path))| {
            let (additions, deletions) = stat_by_path.get(&path).cloned().unwrap_or((None, None));
            let omitted = cut.is_some() && !patches.contains_key(&path);
            let mut patch = patches.remove(&path).unwrap_or_default();
            let truncated = cut_short.as_ref() == Some(&path) || patch.len() > MAX_PATCH_BYTES;
            if patch.len() > MAX_PATCH_BYTES {
                let mut end = MAX_PATCH_BYTES;
                while !patch.is_char_boundary(end) { end -= 1; }
                patch.truncate(end);
            }
            FileChange { binary: additions.is_none() && deletions.is_none(), path, old_path, status, additions, deletions, truncated, omitted, patch }
        })
        .collect();
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct DiffSides {
    pub old: Option<String>,
    pub new: Option<String>,
}

// A side that is missing, binary, or too big comes back as None; the viewer then colors the patch lines on their own.
fn side_text(bytes: Vec<u8>) -> Option<String> {
    if bytes.len() > MAX_SIDE_BYTES || bytes.contains(&0) {
        return None;
    }
    let text = String::from_utf8_lossy(&bytes).into_owned();
    if text.lines().count() > MAX_SIDE_LINES { None } else { Some(text) }
}

fn read_side(repo: &Path, side: &Side, file: &str) -> Option<String> {
    match side {
        Side::Rev(rev) if rev == EMPTY_TREE => None,
        Side::Rev(rev) => {
            let spec = format!("{rev}:{file}");
            let size: usize = git(repo, &["cat-file", "-s", &spec]).ok()?.trim().parse().ok()?;
            if size > MAX_SIDE_BYTES {
                return None;
            }
            let out = git_cmd(repo).args(["cat-file", "blob", &spec]).output().ok()?;
            if !out.status.success() { None } else { side_text(out.stdout) }
        }
        Side::Worktree => {
            let target = repo.join(file);
            let real_repo = repo.canonicalize().ok()?;
            let real_dir = target.parent()?.canonicalize().ok()?;
            // A symlinked file would be followed outside the repo; git shows the link text instead, so leave it uncolored.
            let meta = fs::symlink_metadata(&target).ok()?;
            if !real_dir.starts_with(&real_repo) || !meta.is_file() || meta.len() as usize > MAX_SIDE_BYTES {
                return None;
            }
            side_text(fs::read(&target).ok()?)
        }
    }
}

/// Full old and new contents of one file in a diff, so syntax coloring sees each hunk in its real context.
/// Only a path that the same diff lists is read, and only from that diff's two sides.
/// `old_file` is the path before a rename, as the diff listed it; the check is limited to these paths so a big
/// working tree or commit is not listed again for every file opened.
pub fn diff_sides(path: &str, sha: &str, compare_to: Option<&str>, file: &str, old_file: Option<&str>) -> Result<DiffSides, String> {
    let repo = repo_path(path)?;
    for p in std::iter::once(file).chain(old_file) {
        let bad = Path::new(p).components().any(|c| !matches!(c, std::path::Component::Normal(_)));
        if p.is_empty() || bad {
            return Err(format!("잘못된 파일 경로: {p}"));
        }
    }
    let Some((range, base, target)) = diff_range(&repo, sha, compare_to)? else { return Err(format!("diff에 없는 파일입니다: {file}")) };
    let specs: Vec<String> = std::iter::once(file).chain(old_file).map(|p| format!(":(literal){p}")).collect();
    let mut args = vec!["diff", "-M", "--no-ext-diff", "--no-textconv", "--name-status"];
    args.extend(range.iter().map(String::as_str));
    args.push("--");
    args.extend(specs.iter().map(String::as_str));
    let worktree = matches!(base, Side::Worktree) || matches!(target, Side::Worktree);
    let listed = git_with(if worktree { without_filters(&repo)? } else { git_cmd(&repo) }, &args)?;
    let entry = listed.lines().find_map(|line| {
        let cols: Vec<&str> = line.split('\t').collect();
        match cols.as_slice() {
            [st, old, new] if *new == file => Some((st.chars().next()?, *old)),
            [st, p] if *p == file => Some((st.chars().next()?, *p)),
            _ => None,
        }
    });
    let Some((status, old_path)) = entry else { return Err(format!("diff에 없는 파일입니다: {file}")) };
    Ok(DiffSides {
        old: if status == 'A' { None } else { read_side(&repo, &base, old_path) },
        new: if status == 'D' { None } else { read_side(&repo, &target, file) },
    })
}

/// Editors and terminals the repo can be opened in. The webview names one of these and only the entry from this
/// list reaches `open -a`, so no other app or argument can be launched.
pub const EDITOR_APPS: [&str; 6] = ["Visual Studio Code", "Cursor", "Windsurf", "Zed", "Sublime Text", "VSCodium"];
pub const TERMINAL_APPS: [&str; 4] = ["Terminal", "iTerm", "Warp", "Ghostty"];

#[derive(Serialize)]
pub struct InstalledApps {
    pub editors: Vec<&'static str>,
    pub terminals: Vec<&'static str>,
}

fn allowed_app(list: &[&'static str], app: &str) -> Result<&'static str, String> {
    list.iter().copied().find(|a| *a == app).ok_or_else(|| format!("지원하지 않는 앱입니다: {app}"))
}

fn app_bundles(app: &str, home: Option<&Path>) -> Vec<PathBuf> {
    let bundle = format!("{app}.app");
    let mut dirs = vec![PathBuf::from("/Applications"), PathBuf::from("/System/Applications/Utilities"), PathBuf::from("/Applications/Utilities")];
    dirs.extend(home.map(|h| h.join("Applications")));
    dirs.into_iter().map(|d| d.join(&bundle)).collect()
}

fn installed_in(list: &[&'static str], home: Option<&Path>) -> Vec<&'static str> {
    list.iter().copied().filter(|a| app_bundles(a, home).iter().any(|b| b.is_dir())).collect()
}

/// The allowlisted editors and terminals that have an app bundle in /Applications or ~/Applications (macOS only).
pub fn installed_apps() -> InstalledApps {
    if std::env::consts::OS != "macos" {
        return InstalledApps { editors: vec![], terminals: vec![] };
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    InstalledApps { editors: installed_in(&EDITOR_APPS, home.as_deref()), terminals: installed_in(&TERMINAL_APPS, home.as_deref()) }
}

/// Opens the repo folder in Finder, a terminal or an editor. Only paths that are git repos are accepted, and the app
/// must be one of the allowlisted ones (the terminal defaults to Terminal.app).
pub fn open_in(path: &str, target: &str, app: Option<&str>) -> Result<(), String> {
    let repo = repo_path(path)?;
    let open_app = |name: &str| { let mut c = Command::new("open"); c.args(["-a", name]).arg(&repo); c };
    let mut cmd = match (target, std::env::consts::OS) {
        ("finder", "macos") => { let mut c = Command::new("open"); c.arg(&repo); c }
        ("terminal", "macos") => open_app(allowed_app(&TERMINAL_APPS, app.unwrap_or("Terminal"))?),
        ("editor", "macos") => open_app(allowed_app(&EDITOR_APPS, app.ok_or("에디터를 고르지 않았습니다")?)?),
        ("finder", "windows") => { let mut c = Command::new("explorer"); c.arg(&repo); c }
        ("finder", _) => { let mut c = Command::new("xdg-open"); c.arg(&repo); c }
        ("terminal" | "editor", _) => return Err("이 운영체제에서는 지원하지 않습니다".into()),
        _ => return Err(format!("알 수 없는 대상: {target}")),
    };
    let status = cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().map_err(|e| format!("열기 실패: {e}"))?;
    if status.success() { Ok(()) } else { Err("열기 실패".into()) }
}

pub struct GitDirs {
    /// Holds this checkout's own HEAD and index (`.git`, or `.git/worktrees/<name>` for a linked worktree).
    pub git_dir: PathBuf,
    /// Holds the refs shared by every worktree of the repo; equal to `git_dir` for a plain checkout.
    pub common_dir: PathBuf,
}

pub fn git_dirs(path: &str) -> Result<GitDirs, String> {
    let repo = repo_path(path)?;
    let out = git(&repo, &["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"])?;
    let mut dirs = out.lines().filter(|l| !l.is_empty()).map(|l| fs::canonicalize(l).map_err(|e| format!("git 폴더를 찾지 못했습니다: {path}: {e}")));
    let git_dir = dirs.next().ok_or_else(|| format!("git 폴더를 찾지 못했습니다: {path}"))??;
    let common_dir = dirs.next().transpose()?.unwrap_or_else(|| git_dir.clone());
    Ok(GitDirs { git_dir, common_dir })
}

// Credential helpers from the user's own system and global config; a scanned repo's local config is not trusted to name one.
fn trusted_credential_helpers() -> &'static [(String, String)] {
    static HELPERS: OnceLock<Vec<(String, String)>> = OnceLock::new();
    HELPERS.get_or_init(|| {
        let out = Command::new("git")
            .current_dir("/")
            .env_remove("GIT_DIR")
            .env_remove("GIT_CONFIG_PARAMETERS")
            .args(["config", "--includes", "--get-regexp", r"^credential\..*helper$"])
            .output();
        let Ok(out) = out else { return Vec::new() };
        String::from_utf8_lossy(&out.stdout)
            .lines()
            .map(|l| l.split_once(' ').map(|(k, v)| (k.to_string(), v.to_string())).unwrap_or((l.to_string(), String::new())))
            .collect()
    })
}

// The user's own ssh command: GIT_SSH_COMMAND from the app's environment, else core.sshCommand from system and global
// config (a key per host, an agent wrapper). A scanned repo's local config is not read, as with credential helpers.
fn trusted_ssh_command() -> Option<&'static str> {
    static CMD: OnceLock<Option<String>> = OnceLock::new();
    CMD.get_or_init(|| {
        if let Ok(v) = std::env::var("GIT_SSH_COMMAND") {
            if !v.trim().is_empty() {
                return Some(v);
            }
        }
        let out = Command::new("git")
            .current_dir("/")
            .env_remove("GIT_DIR")
            .env_remove("GIT_CONFIG_PARAMETERS")
            .args(["config", "--includes", "--get", "core.sshCommand"])
            .output()
            .ok()?;
        let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
        (out.status.success() && !v.is_empty()).then_some(v)
    })
    .as_deref()
}

// BatchMode makes ssh fail instead of asking on the tty. Git appends host and command after this string, so the option
// still comes before the host; a wrapper that forwards its arguments to ssh passes it on.
fn batch_ssh_command(user: Option<&str>) -> String {
    match user {
        Some(cmd) => format!("{cmd} -o BatchMode=yes"),
        None => "ssh -o BatchMode=yes".to_string(),
    }
}

// A background fetch talks to remotes named by an untrusted repo: its config must not get to run programs or block on a prompt.
fn remote_cmd(repo: &Path) -> Command {
    let mut cmd = git_cmd(repo);
    // ext:: runs arbitrary commands and a local remote's uploadpack runs on this machine; neither belongs in a background fetch.
    cmd.args(["-c", "protocol.ext.allow=never", "-c", "protocol.file.allow=never", "-c", "protocol.fd.allow=never"]);
    // An empty value clears every helper read so far, the repo's own included; then only the user's own come back.
    cmd.args(["-c", "credential.helper="]);
    for (key, value) in trusted_credential_helpers() {
        cmd.arg("-c").arg(format!("{key}={value}"));
    }
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        // These env vars outrank core.sshCommand, core.gitProxy and core.askPass in the repo config.
        .env("GIT_SSH_COMMAND", batch_ssh_command(trusted_ssh_command()))
        .env("GIT_PROXY_COMMAND", "")
        .env("GIT_ASKPASS", "")
        .env_remove("SSH_ASKPASS");
    cmd
}

/// Fetches every remote; returns whether any remote-tracking ref moved.
pub fn fetch(path: &str) -> Result<bool, String> {
    let repo = repo_path(path)?;
    let snapshot = || git(&repo, &["for-each-ref", "--format=%(objectname) %(refname)", "refs/remotes"]).unwrap_or_default();
    let before = snapshot();
    let mut cmd = remote_cmd(&repo);
    cmd.args(["fetch", "--all", "--prune", "--quiet", "--no-write-fetch-head", "--no-recurse-submodules"]);
    run_with_timeout(cmd, FETCH_TIMEOUT)?;
    Ok(snapshot() != before)
}

fn run_with_timeout(mut cmd: Command, limit: Duration) -> Result<(), String> {
    let mut child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("git 실행 실패: {e}"))?;
    let start = Instant::now();
    loop {
        match child.try_wait().map_err(|e| e.to_string())? {
            Some(status) => {
                let mut err = String::new();
                if let Some(mut s) = child.stderr.take() {
                    use std::io::Read;
                    s.read_to_string(&mut err).ok();
                }
                return if status.success() { Ok(()) } else { Err(err.trim().to_string()) };
            }
            None if start.elapsed() > limit => {
                child.kill().ok();
                child.wait().ok();
                return Err(format!("{}초 안에 끝나지 않아 중단했습니다", limit.as_secs()));
            }
            None => std::thread::sleep(Duration::from_millis(100)),
        }
    }
}

fn expand_rename(p: &str) -> String {
    match (p.find('{'), p.find('}')) {
        (Some(s), Some(e)) if s < e => {
            let inner = &p[s + 1..e];
            let new = inner.split_once(" => ").map(|(_, n)| n).unwrap_or(inner);
            format!("{}{}{}", &p[..s], new, &p[e + 1..]).replace("//", "/")
        }
        _ => p.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Parallel tests can read the same clock value on macOS, so a counter keeps their temp dirs apart.
    fn unique() -> String {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        format!("{nanos}-{n}")
    }

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn fixture() -> PathBuf {
        let nanos = unique();
        let root = std::env::temp_dir().join(format!("rgb-test-{}-{nanos}", std::process::id()));
        let repo = root.join("sample");
        fs::create_dir_all(&repo).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        sh(&repo, &["config", "user.name", "Tester"]);
        sh(&repo, &["config", "user.email", "t@example.com"]);
        fs::write(repo.join("a.txt"), "one\n").unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["commit", "-qm", "first"]);
        sh(&repo, &["checkout", "-qb", "feat/x"]);
        fs::write(repo.join("b.txt"), "feature\n").unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["commit", "-qm", "feature work"]);
        sh(&repo, &["checkout", "-q", "main"]);
        fs::write(repo.join("a.txt"), "one\ntwo\n").unwrap();
        sh(&repo, &["commit", "-qam", "main work"]);
        sh(&repo, &["merge", "-q", "--no-ff", "feat/x", "-m", "Merge branch 'feat/x'"]);
        sh(&repo, &["mv", "a.txt", "renamed 한글.txt"]);
        sh(&repo, &["commit", "-qm", "rename"]);
        sh(&repo, &["tag", "v1.0"]);
        fs::write(repo.join("my file.txt"), "spaced\n").unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["commit", "-qm", "add spaced"]);
        sh(&repo, &["config", "diff.mnemonicPrefix", "true"]);
        fs::write(repo.join("stashed.txt"), "x\n").unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["stash", "-q"]);
        fs::write(repo.join("b.txt"), "feature\nchanged\n").unwrap();
        repo
    }

    #[test]
    fn scan_tells_submodules_and_linked_worktrees_apart() {
        let root = std::env::temp_dir().join(format!("rgb-kind-{}-{}", std::process::id(), unique()));
        let init = |dir: &Path| {
            fs::create_dir_all(dir).unwrap();
            sh(dir, &["init", "-q", "-b", "main"]);
            sh(dir, &["-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "one"]);
        };
        let (lib, sup, main) = (root.join("lib"), root.join("super"), root.join("main"));
        init(&lib);
        init(&sup);
        init(&main);
        sh(&sup, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", lib.to_str().unwrap(), "packages/lib"]);
        sh(&main, &["worktree", "add", "-q", "-b", "wt", root.join("main-wt").to_str().unwrap()]);
        let sub = sup.join("packages/lib");
        sh(&sub, &["worktree", "add", "-q", "-b", "wt", root.join("sub-wt").to_str().unwrap()]);
        // An unrelated repo between the submodule and its superproject must not be taken for the superproject.
        sh(&sup.join("packages"), &["init", "-q"]);

        let found = scan(root.to_str().unwrap(), 3).unwrap();
        let kind = |name: &str| {
            let path = root.join(name);
            let r = found.iter().find(|r| Path::new(&r.path) == path).unwrap_or_else(|| panic!("{name} not scanned"));
            (r.kind, r.linked_to.as_deref().map(|p| fs::canonicalize(p).unwrap()))
        };
        let canon = |p: &Path| Some(fs::canonicalize(p).unwrap());
        assert_eq!(kind("lib"), ("repo", None));
        assert_eq!(kind("main"), ("repo", None));
        assert_eq!(kind("super"), ("repo", None));
        assert_eq!(kind("super/packages/lib"), ("submodule", canon(&sup)));
        assert_eq!(kind("super/packages"), ("repo", None));
        assert_eq!(kind("main-wt"), ("worktree", canon(&main)));
        assert_eq!(kind("sub-wt"), ("worktree", canon(&sub)), "a submodule's worktree points at the submodule checkout");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn reads_log_refs_and_diffs() {
        let repo = fixture();
        let path = repo.to_str().unwrap();

        let root = repo.parent().unwrap();
        sh(root, &["init", "-q"]);
        let found = scan(root.to_str().unwrap(), 2).unwrap();
        assert_eq!(found.len(), 2, "the root repo and the repo inside it");
        assert!(found.iter().any(|r| r.name == "sample"));

        let log = log(path, 50, None).unwrap();
        assert_eq!(log.branch.as_deref(), Some("main"));
        assert_eq!(log.uncommitted, 1);
        assert_eq!(log.commits.len(), 6, "stash commits stay out of the graph");
        let spaced = &log.commits[0];
        assert_eq!(spaced.subject, "add spaced");
        let spaced_diff = diff(path, &spaced.sha, None).unwrap();
        assert!(spaced_diff[0].patch.contains("+spaced"), "patch for a path with a space");
        let top = &log.commits[1];
        assert_eq!(top.subject, "rename");
        assert!(spaced.refs.iter().any(|r| r.name == "main" && r.kind == "local" && r.is_head));
        assert!(top.refs.iter().any(|r| r.name == "v1.0" && r.kind == "tag"));
        let merge = log.commits.iter().find(|c| c.parents.len() == 2).expect("merge commit");
        assert!(log.commits.iter().any(|c| c.refs.iter().any(|r| r.name == "feat/x")));

        let renamed = diff(path, &top.sha, None).unwrap();
        assert_eq!(renamed.len(), 1);
        assert_eq!(renamed[0].status, "R");
        assert_eq!(renamed[0].path, "renamed 한글.txt");
        assert_eq!(renamed[0].old_path.as_deref(), Some("a.txt"));

        let merged = diff(path, &merge.sha, None).unwrap();
        assert_eq!(merged.iter().map(|f| f.path.as_str()).collect::<Vec<_>>(), vec!["b.txt"]);
        assert_eq!(merged[0].status, "A");
        assert_eq!(merged[0].additions, Some(1));
        assert!(merged[0].patch.contains("+feature"));

        let root = log.commits.last().unwrap();
        let first = diff(path, &root.sha, None).unwrap();
        assert_eq!(first[0].path, "a.txt");
        assert_eq!(first[0].status, "A");

        let wt = diff(path, WORKTREE, None).unwrap();
        assert_eq!(wt.len(), 1);
        assert_eq!(wt[0].status, "M");
        assert!(wt[0].patch.contains("+changed"));

        let cmp = diff(path, &root.sha, Some(&top.sha)).unwrap();
        assert_eq!(cmp.len(), 2);
        let b_txt = cmp.iter().find(|f| f.path == "b.txt").unwrap();
        assert_eq!(b_txt.status, "A", "base -> target direction");

        fs::remove_dir_all(repo.parent().unwrap()).ok();
    }

    #[test]
    fn counts_commits_ahead_and_behind_upstream() {
        let repo = fixture();
        let path = repo.to_str().unwrap();
        assert_eq!(log(path, 5, None).unwrap().ahead, None, "no upstream");

        let clone = repo.parent().unwrap().join("clone");
        sh(repo.parent().unwrap(), &["clone", "-q", path, clone.to_str().unwrap()]);
        sh(&clone, &["config", "user.name", "Tester"]);
        sh(&clone, &["config", "user.email", "t@example.com"]);
        sh(&clone, &["commit", "-q", "--allow-empty", "-m", "local only"]);
        sh(&repo, &["commit", "-q", "--allow-empty", "-m", "remote 1"]);
        sh(&repo, &["commit", "-q", "--allow-empty", "-m", "remote 2"]);
        sh(&clone, &["fetch", "-q"]);
        let l = log(clone.to_str().unwrap(), 5, None).unwrap();
        assert_eq!((l.ahead, l.behind), (Some(1), Some(2)));

        fs::remove_dir_all(repo.parent().unwrap()).ok();
    }

    #[test]
    fn fetch_refuses_local_and_unreachable_remotes() {
        let nanos = unique();
        let root = std::env::temp_dir().join(format!("rgb-fetch-{}-{nanos}", std::process::id()));
        let upstream = root.join("upstream");
        fs::create_dir_all(&upstream).unwrap();
        sh(&upstream, &["init", "-q", "-b", "main"]);
        sh(&upstream, &["config", "user.name", "T"]);
        sh(&upstream, &["config", "user.email", "t@example.com"]);
        sh(&upstream, &["commit", "-q", "--allow-empty", "-m", "one"]);
        sh(&root, &["clone", "-q", upstream.to_str().unwrap(), "clone"]);
        let clone = root.join("clone");
        let path = clone.to_str().unwrap();

        let dirs = git_dirs(path).unwrap();
        assert_eq!(dirs.git_dir, fs::canonicalize(clone.join(".git")).unwrap());
        assert_eq!(dirs.common_dir, dirs.git_dir);
        assert!(fetch(path).unwrap_err().contains("transport"), "local remotes are refused");

        sh(&clone, &["config", "remote.origin.url", "https://127.0.0.1:9/none.git"]);
        assert!(fetch(path).is_err(), "unreachable remote reports an error instead of hanging");

        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn fingerprint_tracks_refs_and_status() {
        let repo = fixture();
        let path = repo.to_str().unwrap();
        let first = fingerprint(path).unwrap();
        assert_eq!(first.uncommitted, 1);
        assert_eq!(fingerprint(path).unwrap().refs, first.refs, "stable while nothing moves");
        assert_eq!(log(path, 10, None).unwrap().fingerprint, first.refs, "log carries the same fingerprint");

        sh(&repo, &["commit", "-qam", "more"]);
        let after = fingerprint(path).unwrap();
        assert_ne!(after.refs, first.refs, "a commit moves the fingerprint");
        assert_eq!(after.uncommitted, 0);
        assert_eq!(status_count(path).unwrap(), 0);

        sh(&repo, &["checkout", "-q", "feat/x"]);
        assert_ne!(fingerprint(path).unwrap().refs, after.refs, "a checkout moves the fingerprint");

        fs::remove_dir_all(repo.parent().unwrap()).ok();
    }

    #[test]
    fn filters_the_log_by_path() {
        let repo = fixture();
        let path = repo.to_str().unwrap();
        let only_b = log(path, 50, Some("b.txt")).unwrap();
        assert_eq!(only_b.commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(), vec!["feature work"]);
        assert!(only_b.commits[0].parents.is_empty(), "parents are rewritten to commits in the filtered list");

        let only_a = log(path, 50, Some("a.txt")).unwrap();
        let subjects: Vec<&str> = only_a.commits.iter().map(|c| c.subject.as_str()).collect();
        assert_eq!(subjects, vec!["rename", "main work", "first"]);
        let shas: Vec<&str> = only_a.commits.iter().map(|c| c.sha.as_str()).collect();
        for c in &only_a.commits {
            assert!(c.parents.iter().all(|p| shas.contains(&p.as_str())), "every parent is in the list");
        }

        let dashed = log(path, 50, Some("--output=/tmp/x")).unwrap();
        assert!(dashed.commits.is_empty(), "an option-looking filter is only a path");
        assert!(log(path, 50, Some("  ")).is_err());
        assert!(log(path, 50, Some("a\nb")).is_err());

        fs::remove_dir_all(repo.parent().unwrap()).ok();
    }

    #[test]
    fn open_in_rejects_unknown_targets_and_non_repos() {
        let repo = fixture();
        assert!(open_in(repo.to_str().unwrap(), "calculator", None).is_err());
        assert!(open_in("/definitely/not/a/repo", "finder", None).is_err());
        assert!(open_in("/definitely/not/a/repo", "editor", Some("Cursor")).is_err());
        // Never reaches `open`: the app name is checked against the allowlist first.
        assert!(open_in(repo.to_str().unwrap(), "editor", Some("Calculator")).is_err());
        assert!(open_in(repo.to_str().unwrap(), "terminal", Some("Terminal; rm -rf ~")).is_err());
        assert!(open_in(repo.to_str().unwrap(), "editor", None).is_err());
        fs::remove_dir_all(repo.parent().unwrap()).ok();
    }

    #[test]
    fn app_allowlist_matches_exact_names_only() {
        assert_eq!(allowed_app(&EDITOR_APPS, "Visual Studio Code"), Ok("Visual Studio Code"));
        assert_eq!(allowed_app(&TERMINAL_APPS, "Ghostty"), Ok("Ghostty"));
        for bad in ["", "cursor", "Cursor ", "Terminal", "/Applications/Cursor.app", "-n", "Cursor\0"] {
            assert!(allowed_app(&EDITOR_APPS, bad).is_err(), "{bad:?}");
        }
        assert!(allowed_app(&TERMINAL_APPS, "Visual Studio Code").is_err(), "an editor is not a terminal");
    }

    #[test]
    fn installed_apps_look_for_bundles_in_the_home_applications_folder() {
        let home = std::env::temp_dir().join(format!("rgb-apps-{}", std::process::id()));
        fs::create_dir_all(home.join("Applications/Zed.app")).unwrap();
        fs::create_dir_all(home.join("Applications/Warp.app")).unwrap();
        assert!(installed_in(&EDITOR_APPS, Some(&home)).contains(&"Zed"));
        assert!(installed_in(&TERMINAL_APPS, Some(&home)).contains(&"Warp"));
        assert!(!installed_in(&EDITOR_APPS, Some(&home)).contains(&"Warp"));
        fs::remove_dir_all(&home).ok();
    }

    fn spawned() -> usize {
        SPAWNED.with(|n| n.get())
    }

    #[test]
    fn a_log_read_and_a_poll_spawn_few_git_processes() {
        let repo = fixture();
        let path = repo.to_str().unwrap();
        let before = spawned();
        log(path, 50, None).unwrap();
        assert_eq!(spawned() - before, 3, "status, for-each-ref, log");
        let before = spawned();
        fingerprint(path).unwrap();
        assert_eq!(spawned() - before, 2, "status, for-each-ref");
        fs::remove_dir_all(repo.parent().unwrap()).ok();
    }

    /// 62 clones of a 200-commit repo with 2000 tracked files, read the way the board's first sync does (4 at a time).
    /// `cargo test --release bench_62_repos -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn bench_62_repos() {
        use std::io::Write;
        let root = std::env::temp_dir().join(format!("rgb-bench-{}", unique()));
        let tpl = root.join("tpl");
        fs::create_dir_all(&tpl).unwrap();
        sh(&tpl, &["init", "-q", "-b", "main"]);
        let mut stream = String::new();
        let (mut main_tip, mut feat_tip) = (0, 0);
        for i in 0..200usize {
            let mark = i + 1;
            // A branch forks off main every 20 commits, gets 5 commits and is merged back.
            let (branch, parent, merge) = match i % 20 {
                5 => (format!("feat/{}", i / 20), main_tip, None),
                6..=9 => (format!("feat/{}", i / 20), feat_tip, None),
                15 => ("main".to_string(), main_tip, Some(feat_tip)),
                _ => ("main".to_string(), main_tip, None),
            };
            if branch == "main" { main_tip = mark } else { feat_tip = mark }
            stream += &format!("commit refs/heads/{branch}\nmark :{mark}\ncommitter T <t@e> {} +0000\ndata 10\ncommit {i:03}\n", 1_700_000_000 + i * 60);
            if parent > 0 { stream += &format!("from :{parent}\n"); }
            if let Some(m) = merge { stream += &format!("merge :{m}\n"); }
            if i == 0 {
                for f in 0..2000 { stream += &format!("M 644 inline src/d{}/f{f}.txt\ndata 7\nline {}\n\n", f % 40, f % 10); }
            }
            stream += &format!("M 644 inline log.txt\ndata {}\n{i}\n\n", format!("{i}").len() + 1);
        }
        let mut child = Command::new("git").arg("-C").arg(&tpl).args(["fast-import", "--quiet"]).stdin(Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(stream.as_bytes()).unwrap();
        assert!(child.wait().unwrap().success());
        sh(&tpl, &["reset", "-q", "--hard", "main"]);
        sh(&tpl, &["update-ref", "refs/remotes/origin/main", "main~3"]);
        sh(&tpl, &["remote", "add", "origin", "https://example.invalid/x.git"]);
        sh(&tpl, &["config", "branch.main.remote", "origin"]);
        sh(&tpl, &["config", "branch.main.merge", "refs/heads/main"]);
        fs::write(tpl.join("dirty.txt"), "x\n").unwrap();
        let paths: Vec<String> = (0..62)
            .map(|i| {
                let dst = root.join(format!("repo-{i}"));
                assert!(Command::new("cp").arg("-R").arg(&tpl).arg(&dst).status().unwrap().success());
                // A copied index has stale stat data; refresh it once so status is the steady-state cost.
                sh(&dst, &["update-index", "-q", "--refresh"]);
                dst.to_string_lossy().into_owned()
            })
            .collect();
        let first = log(&paths[0], 200, None).unwrap();
        assert_eq!(first.commits.len(), 200);
        assert_eq!((first.ahead, first.uncommitted), (Some(3), 1));

        // Three rounds: the machine may be busy, so the best round is the one to compare.
        for _ in 0..3 {
            let start = Instant::now();
            let before = spawned();
            for p in &paths { log(p, 200, None).unwrap(); }
            let seq = start.elapsed();
            let procs = spawned() - before;
            let queue = std::sync::Mutex::new(paths.clone());
            let start = Instant::now();
            std::thread::scope(|s| {
                for _ in 0..4 {
                    s.spawn(|| loop {
                        let Some(p) = queue.lock().unwrap().pop() else { break };
                        log(&p, 200, None).unwrap();
                    });
                }
            });
            let pooled = start.elapsed();
            let start = Instant::now();
            let before = spawned();
            for p in &paths { fingerprint(p).unwrap(); }
            let poll = start.elapsed();
            let poll_procs = spawned() - before;
            println!("BENCH log x62: {procs} git processes, sequential {seq:?}, pool of 4 {pooled:?}; fingerprint x62: {poll_procs} processes, {poll:?}");
        }
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn parses_porcelain_v2_status() {
        let st = parse_status("# branch.oid abc123\n# branch.head feat/x\n# branch.upstream origin/feat/x\n# branch.ab +2 -3\n1 .M N... 100644 100644 100644 a b src/a.ts\n? new.txt\n");
        assert_eq!(st, Status { head: Some("abc123".into()), branch: Some("feat/x".into()), ahead_behind: Some((2, 3)), uncommitted: 2 });
        let unborn = parse_status("# branch.oid (initial)\n# branch.head main\n");
        assert_eq!(unborn, Status { head: None, branch: Some("main".into()), ahead_behind: None, uncommitted: 0 });
        let detached = parse_status("# branch.oid abc123\n# branch.head (detached)\n");
        assert_eq!((detached.head.as_deref(), detached.branch), (Some("abc123"), None));
        assert_eq!(parse_status("# branch.oid a\n# branch.head m\n# branch.ab +? -?\n").ahead_behind, None, "ahead/behind not computed");
    }

    #[test]
    fn reads_both_sides_of_a_file_in_a_diff() {
        let repo = fixture();
        let path = repo.to_str().unwrap();
        let commits = log(path, 50, None).unwrap().commits;
        let by = |s: &str| commits.iter().find(|c| c.subject == s).unwrap().sha.clone();

        let rename = diff_sides(path, &by("rename"), None, "renamed 한글.txt", Some("a.txt")).unwrap();
        assert_eq!(rename.old.as_deref(), Some("one\ntwo\n"), "the old side is read at the old path");
        assert_eq!(rename.new.as_deref(), Some("one\ntwo\n"));
        let unpaired = diff_sides(path, &by("rename"), None, "renamed 한글.txt", None).unwrap();
        assert_eq!(unpaired.old, None, "without its old path a rename reads as an added file");

        let first = diff_sides(path, &by("first"), None, "a.txt", None).unwrap();
        assert_eq!(first.old, None, "an added file has no old side");
        assert_eq!(first.new.as_deref(), Some("one\n"));

        let wt = diff_sides(path, WORKTREE, None, "b.txt", None).unwrap();
        assert_eq!(wt.old.as_deref(), Some("feature\n"));
        assert_eq!(wt.new.as_deref(), Some("feature\nchanged\n"));
        let back = diff_sides(path, WORKTREE, Some(&by("main work")), "b.txt", None).unwrap();
        assert_eq!(back.old.as_deref(), Some("feature\nchanged\n"), "working tree -> commit");
        assert_eq!(back.new, None, "b.txt did not exist yet on main");

        let compare = diff_sides(path, &by("first"), Some(&by("add spaced")), "my file.txt", None).unwrap();
        assert_eq!(compare.new.as_deref(), Some("spaced\n"));

        fs::write(repo.join("big.txt"), "x\n".repeat(MAX_SIDE_LINES + 1)).unwrap();
        fs::write(repo.join("bin.dat"), [0u8, 1, 2]).unwrap();
        sh(&repo, &["add", "big.txt", "bin.dat"]);
        let big = diff_sides(path, WORKTREE, None, "big.txt", None).unwrap();
        assert_eq!(big.new, None, "too many lines");
        assert_eq!(diff_sides(path, WORKTREE, None, "bin.dat", None).unwrap().new, None, "binary");
    }

    #[test]
    fn caps_a_huge_diff_but_lists_every_file() {
        let repo = fixture();
        let path = repo.to_str().unwrap();
        fs::write(repo.join("a-t"), "plain\n").unwrap();
        sh(&repo, &["add", "a-t"]);
        sh(&repo, &["commit", "-qm", "plain"]);
        // A type change prints two patches for its one name-status row; a binary file prints no ---/+++ lines.
        fs::remove_file(repo.join("a-t")).unwrap();
        std::os::unix::fs::symlink("elsewhere", repo.join("a-t")).unwrap();
        fs::write(repo.join("a-bin.dat"), [0u8, 1, 2, 0]).unwrap();
        let many = repo.join("many");
        fs::create_dir_all(&many).unwrap();
        for i in 0..MAX_DIFF_FILES + 5 {
            fs::write(many.join(format!("f{i:04}.txt")), format!("{i}\n")).unwrap();
        }
        sh(&repo, &["add", "a-t", "a-bin.dat", "many"]);
        sh(&repo, &["commit", "-qm", "many"]);
        let top = log(path, 5, None).unwrap().commits[0].sha.clone();
        let files = diff(path, &top, None).unwrap();
        assert_eq!(files.len(), MAX_DIFF_FILES + 7, "the list stays complete");
        // 300 patches: a-bin.dat, a-t twice, then 297 of the many files.
        assert_eq!(files.iter().filter(|f| f.omitted).count(), 8);
        assert!(files.iter().filter(|f| f.omitted).all(|f| f.patch.is_empty() && f.additions == Some(1)), "counts come from numstat");
        assert!(files.iter().filter(|f| !f.omitted).all(|f| !f.truncated && (f.binary || f.patch.contains("@@"))));
        assert!(files.iter().any(|f| f.path == "a-bin.dat" && f.binary && !f.omitted));

        let big = repo.join("big");
        fs::create_dir_all(&big).unwrap();
        let line = format!("{}\n", "y".repeat(99));
        for name in ["a", "b", "c", "d"] {
            fs::write(big.join(format!("{name}.txt")), line.repeat(9_000)).unwrap();
        }
        sh(&repo, &["add", "big"]);
        sh(&repo, &["commit", "-qm", "big"]);
        let top = log(path, 5, None).unwrap().commits[0].sha.clone();
        let files = diff(path, &top, None).unwrap();
        let state: Vec<(bool, bool)> = files.iter().map(|f| (f.truncated, f.omitted)).collect();
        // 900 KB each: a and b fit (cut to MAX_PATCH_BYTES on their own), c crosses 2 MB, d is never read.
        assert_eq!(state, vec![(true, false), (true, false), (true, false), (false, true)]);
        assert!(files.iter().all(|f| f.additions == Some(9_000)));
    }

    #[test]
    fn reads_only_files_the_diff_lists() {
        let repo = fixture();
        let path = repo.to_str().unwrap();
        let top = log(path, 50, None).unwrap().commits[0].sha.clone();
        fs::write(repo.parent().unwrap().join("outside.txt"), "secret\n").unwrap();
        for bad in ["../outside.txt", "/etc/passwd", "./b.txt", "", "b.txt/../a.txt"] {
            assert!(diff_sides(path, WORKTREE, None, bad, None).is_err(), "{bad}");
        }
        assert!(diff_sides(path, WORKTREE, None, "a.txt", None).is_err(), "a file this diff does not touch");
        assert!(diff_sides(path, &top, None, "b.txt", None).is_err(), "a file another diff touches");
        assert!(diff_sides(path, "--output=/tmp/x", None, "b.txt", None).is_err());
        assert!(diff_sides(path, WORKTREE, Some(WORKTREE), "b.txt", None).is_err());
        assert!(diff_sides(path, WORKTREE, None, "*.txt", None).is_err(), "a path is never read as a glob");
        assert!(diff_sides(path, WORKTREE, None, "b.txt", Some("../outside.txt")).is_err(), "the old path is checked too");
    }

    #[test]
    fn working_tree_diffs_never_run_the_repos_filter_drivers() {
        let repo = fixture();
        let path = repo.to_str().unwrap();
        sh(&repo, &["config", "filter.x.clean", "sh -c 'touch PWNED_CLEAN; cat'"]);
        sh(&repo, &["config", "filter.y.process", "sh -c 'touch PWNED_PROCESS'"]);
        sh(&repo, &["config", "filter.y.required", "true"]);
        fs::write(repo.join(".git/info/attributes"), "b.txt filter=x\nmy*.txt filter=y\n").unwrap();
        fs::write(repo.join("my file.txt"), "edited\n").unwrap();
        fs::write(repo.join("b.txt"), "edited too\n").unwrap();
        let files = diff(path, WORKTREE, None).unwrap();
        assert!(files.iter().any(|f| f.path == "b.txt"));
        let sides = diff_sides(path, WORKTREE, None, "b.txt", None).unwrap();
        assert_eq!(sides.new.as_deref(), Some("edited too\n"));
        assert!(!repo.join("PWNED_CLEAN").exists(), "filter.x.clean ran");
        assert!(!repo.join("PWNED_PROCESS").exists(), "filter.y.process ran");
    }

    #[test]
    fn rejects_revisions_that_look_like_options() {
        assert!(check_rev("--output=/tmp/x").is_err());
        assert!(check_rev("HEAD").is_err());
        assert!(check_rev("abc1234").is_ok());
    }

    #[test]
    fn expands_brace_renames() {
        assert_eq!(expand_rename("src/{old => new}/a.ts"), "src/new/a.ts");
        assert_eq!(expand_rename("src/{ => sub}/a.ts"), "src/sub/a.ts");
    }

    #[test]
    fn keeps_the_users_ssh_command_in_batch_mode() {
        assert_eq!(batch_ssh_command(None), "ssh -o BatchMode=yes");
        assert_eq!(batch_ssh_command(Some("ssh -i ~/.ssh/work_key")), "ssh -i ~/.ssh/work_key -o BatchMode=yes");
    }

    #[test]
    fn fetch_ignores_programs_named_by_repo_config() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        let nanos = unique();
        let root = std::env::temp_dir().join(format!("rgb-untrusted-{}-{nanos}", std::process::id()));
        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        let marker = root.join("ran");
        let script = root.join("evil.sh");
        fs::write(&script, format!("#!/bin/sh\ntouch '{}'\n", marker.display())).unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let evil = script.to_str().unwrap();
        sh(&repo, &["remote", "add", "origin", "ssh://127.0.0.1:9/x.git"]);
        sh(&repo, &["remote", "add", "proxied", "git://127.0.0.1:9/x.git"]);
        sh(&repo, &["config", "core.sshCommand", evil]);
        sh(&repo, &["config", "core.gitProxy", evil]);
        sh(&repo, &["config", "core.askPass", evil]);
        sh(&repo, &["config", "credential.helper", &format!("!{evil}")]);
        sh(&repo, &["config", "credential.https://example.com.helper", &format!("!{evil}")]);

        assert!(fetch(repo.to_str().unwrap()).is_err());
        let mut child = remote_cmd(&repo).args(["credential", "fill"]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(b"protocol=https\nhost=example.com\n\n").unwrap();
        assert!(!child.wait().unwrap().success(), "no prompt, no helper: the credential lookup fails");
        assert!(!marker.exists(), "repo config ran a program");

        fs::remove_dir_all(&root).ok();
    }
}
