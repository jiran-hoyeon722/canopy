use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

const EMPTY_TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
pub const WORKTREE: &str = "WORKTREE";
const MAX_PATCH_BYTES: usize = 200 * 1024;
const SKIP_DIRS: [&str; 6] = ["node_modules", "target", "dist", "build", "Library", "vendor"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RepoInfo {
    pub path: String,
    pub name: String,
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
    pub commits: Vec<Commit>,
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
    pub patch: String,
}

fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo)
        // Repos found by a scan are untrusted: never let their config run programs or rewrite output shape.
        .args([
            "-c", "core.quotepath=false", "-c", "color.ui=false",
            "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null",
            "-c", "diff.noprefix=false", "-c", "diff.mnemonicPrefix=false",
        ])
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(args)
        .output()
        .map_err(|e| format!("git 실행 실패: {e}"))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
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
        found.push(RepoInfo {
            path: dir.to_string_lossy().into_owned(),
            name: dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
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

pub fn log(path: &str, limit: u32) -> Result<RepoLog, String> {
    let repo = repo_path(path)?;
    let head = git(&repo, &["rev-parse", "--verify", "-q", "HEAD"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let branch = git(&repo, &["symbolic-ref", "--short", "-q", "HEAD"]).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let uncommitted = git(&repo, &["status", "--porcelain"]).map(|s| s.lines().count() as u32).unwrap_or(0);

    let limit = format!("-n{}", limit.clamp(1, 5000));
    // Not --all: that would pull refs/stash internals into the graph.
    let mut args = vec![
        "log", "--branches", "--remotes", "--tags", "--date-order", "--decorate=full", limit.as_str(),
        "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D%x1e",
    ];
    if head.is_some() { args.push("HEAD"); }
    let commits = match git(&repo, &args) {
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
    Ok(RepoLog { head, branch, uncommitted, commits })
}

pub fn diff(path: &str, sha: &str, compare_to: Option<&str>) -> Result<Vec<FileChange>, String> {
    let repo = repo_path(path)?;
    // Always base -> target: `sha` is the base, `compare_to` the target; WORKTREE alone means HEAD -> working tree.
    let range: Vec<String> = match (sha, compare_to) {
        (WORKTREE, None) => vec!["HEAD".into()],
        (WORKTREE, Some(WORKTREE)) => return Ok(Vec::new()),
        (WORKTREE, Some(b)) => { check_rev(b)?; vec!["-R".into(), b.into()] }
        (a, Some(WORKTREE)) => { check_rev(a)?; vec![a.into()] }
        (a, Some(b)) => { check_rev(a)?; check_rev(b)?; vec![a.into(), b.into()] }
        (a, None) => {
            check_rev(a)?;
            let parent = git(&repo, &["rev-parse", "--verify", "-q", &format!("{a}^1")])
                .map(|s| s.trim().to_string())
                .unwrap_or_else(|_| EMPTY_TREE.to_string());
            vec![parent, a.into()]
        }
    };
    let range: Vec<&str> = range.iter().map(String::as_str).collect();

    let run = |extra: &[&str]| {
        let mut args = vec!["diff", "-M", "--no-textconv", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/"];
        args.extend_from_slice(extra);
        args.extend_from_slice(&range);
        git(&repo, &args)
    };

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

    let patch = run(&["--patch"])?;
    let mut patches: HashMap<String, String> = HashMap::new();
    for chunk in patch.split("\ndiff --git ").map(|c| c.trim_start_matches("diff --git ")) {
        if chunk.is_empty() { continue; }
        let mut target = None;
        for l in chunk.lines().take(8) {
            // git appends a tab to ---/+++ paths that contain spaces.
            if let Some(p) = l.strip_prefix("+++ b/") { target = Some(p.trim_end_matches('\t').to_string()); break; }
            if let Some(p) = l.strip_prefix("rename to ") { target = Some(p.to_string()); break; }
            if let Some(p) = l.strip_prefix("--- a/") { target = Some(p.trim_end_matches('\t').to_string()); }
        }
        if let Some(t) = target {
            patches.insert(t, format!("diff --git {chunk}"));
        }
    }

    let mut files: Vec<FileChange> = status_by_path
        .into_iter()
        .map(|(path, (status, old_path))| {
            let (additions, deletions) = stat_by_path.get(&path).cloned().unwrap_or((None, None));
            let mut patch = patches.remove(&path).unwrap_or_default();
            let truncated = patch.len() > MAX_PATCH_BYTES;
            if truncated {
                let mut cut = MAX_PATCH_BYTES;
                while !patch.is_char_boundary(cut) { cut -= 1; }
                patch.truncate(cut);
            }
            FileChange { binary: additions.is_none() && deletions.is_none(), path, old_path, status, additions, deletions, truncated, patch }
        })
        .collect();
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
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
    use std::time::{SystemTime, UNIX_EPOCH};

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(out.status.success(), "git {:?}: {}", args, String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn fixture() -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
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
    fn reads_log_refs_and_diffs() {
        let repo = fixture();
        let path = repo.to_str().unwrap();

        let root = repo.parent().unwrap();
        sh(root, &["init", "-q"]);
        let found = scan(root.to_str().unwrap(), 2).unwrap();
        assert_eq!(found.len(), 2, "the root repo and the repo inside it");
        assert!(found.iter().any(|r| r.name == "sample"));

        let log = log(path, 50).unwrap();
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
}
