use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, DebouncedEventBatch, Debouncer};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::git;

const DEBOUNCE: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, PartialEq, Eq)]
struct RepoDirs {
    git_dir: PathBuf,
    common_dir: PathBuf,
}

/// Repo path -> its git dirs. Several repos can share a common dir (a main checkout and its linked worktrees).
type Repos = Arc<Mutex<HashMap<String, RepoDirs>>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// HEAD or a local branch moved (commit, checkout, reset): the graph must be re-read at once.
    Refs,
    /// A remote-tracking ref, a tag or packed-refs changed: what the app's own fetch writes, so the UI may hold these
    /// while that fetch runs without delaying the user's local work.
    Remote,
    /// Only the index changed (git add, IDE status refresh): just the uncommitted count may differ.
    Index,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Changes {
    pub refs: Vec<String>,
    pub remote: Vec<String>,
    pub status: Vec<String>,
}

pub struct RepoWatcher {
    debouncer: Mutex<Debouncer<RecommendedWatcher>>,
    repos: Repos,
    /// Directories handed to the OS watcher (recursive), each covering one or more repos.
    roots: Mutex<HashSet<PathBuf>>,
    generation: AtomicU64,
}

impl RepoWatcher {
    pub fn new(on_change: impl Fn(Changes) + Send + 'static) -> Result<Self, String> {
        let repos: Repos = Arc::default();
        let lookup = repos.clone();
        let debouncer = new_debouncer(DEBOUNCE, move |res: DebounceEventResult| {
            let repos = lookup.lock().unwrap();
            let mut refs = BTreeSet::new();
            let mut remote = BTreeSet::new();
            let mut status = BTreeSet::new();
            match res {
                Ok(DebouncedEventBatch::Events(events)) => {
                    for e in &events {
                        for (repo, kind) in owners(&repos, &e.path) {
                            match kind {
                                Kind::Refs => refs.insert(repo),
                                Kind::Remote => remote.insert(repo),
                                Kind::Index => status.insert(repo),
                            };
                        }
                    }
                }
                // The OS dropped events: we cannot tell which repo moved, so refresh them all.
                Ok(_) => refs.extend(repos.keys().cloned()),
                Err(_) => {}
            }
            drop(repos);
            // A full log reload already re-reads the remote refs and the uncommitted count.
            remote.retain(|r| !refs.contains(r));
            status.retain(|r| !refs.contains(r) && !remote.contains(r));
            if !refs.is_empty() || !remote.is_empty() || !status.is_empty() {
                on_change(Changes {
                    refs: refs.into_iter().collect(),
                    remote: remote.into_iter().collect(),
                    status: status.into_iter().collect(),
                });
            }
        })
        .map_err(|e| format!("파일 감시를 시작하지 못했습니다: {e}"))?;
        Ok(Self { debouncer: Mutex::new(debouncer), repos, roots: Mutex::default(), generation: AtomicU64::new(0) })
    }

    /// Replaces the watched set with `paths`; returns the repos that could not be watched,
    /// or None when a newer call has superseded this one.
    /// Blocking: it may run `git rev-parse` for repos it has not seen yet, so call it off the main thread.
    pub fn set(&self, paths: &[String]) -> Option<Vec<String>> {
        let call = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let known: HashMap<String, RepoDirs> = self.repos.lock().unwrap().clone();
        let mut wanted: HashMap<String, RepoDirs> = HashMap::new();
        let mut failed = Vec::new();
        // Only repos not watched yet pay for a rev-parse and canonicalize.
        for path in paths {
            if let Some(d) = known.get(path) {
                wanted.insert(path.clone(), d.clone());
                continue;
            }
            match git::git_dirs(path) {
                Ok(d) => { wanted.insert(path.clone(), RepoDirs { git_dir: d.git_dir, common_dir: d.common_dir }); }
                Err(_) => failed.push(path.clone()),
            }
        }

        let mut debouncer = self.debouncer.lock().unwrap();
        // A newer call already applied its set; this older result must not overwrite it.
        if self.generation.load(Ordering::SeqCst) != call {
            return None;
        }
        let mut roots = self.roots.lock().unwrap();
        let next_roots = watch_roots(wanted.values());
        for gone in roots.difference(&next_roots).cloned().collect::<Vec<_>>() {
            let _ = debouncer.watcher().unwatch(&gone);
            roots.remove(&gone);
        }
        for root in next_roots {
            if roots.contains(&root) { continue; }
            match debouncer.watcher().watch(&root, RecursiveMode::Recursive) {
                Ok(()) => { roots.insert(root); }
                Err(_) => {
                    let lost: Vec<String> = wanted.iter().filter(|(_, d)| covers(&root, d)).map(|(p, _)| p.clone()).collect();
                    for p in lost {
                        wanted.remove(&p);
                        failed.push(p);
                    }
                }
            }
        }
        *self.repos.lock().unwrap() = wanted;
        failed.sort();
        failed.dedup();
        Some(failed)
    }
}

fn covers(root: &Path, d: &RepoDirs) -> bool {
    d.git_dir.starts_with(root) || d.common_dir.starts_with(root)
}

// Recursive watches: a dir already inside another watched dir needs no watch of its own.
fn watch_roots<'a>(dirs: impl Iterator<Item = &'a RepoDirs>) -> HashSet<PathBuf> {
    let all: BTreeSet<&PathBuf> = dirs.flat_map(|d| [&d.git_dir, &d.common_dir]).collect();
    all.iter().filter(|d| !all.iter().any(|o| o != *d && d.starts_with(o))).map(|d| (*d).clone()).collect()
}

/// Every repo a changed file belongs to. Each repo reads HEAD and index from its own git dir and refs from the common dir,
/// so a worktree's `worktrees/<name>/HEAD` reaches only that worktree, while a branch moved in the common dir reaches all of them.
/// A submodule's `.git/modules/<name>/HEAD` stays its own: for the parent repo it is not HEAD, index or a ref.
fn owners(repos: &HashMap<String, RepoDirs>, path: &Path) -> Vec<(String, Kind)> {
    repos
        .iter()
        .filter_map(|(repo, d)| {
            let own = path.strip_prefix(&d.git_dir).ok().and_then(classify);
            // HEAD and index in the common dir belong to the main checkout only.
            let shared = path.strip_prefix(&d.common_dir).ok().filter(|r| r.starts_with("refs") || *r == Path::new("packed-refs")).and_then(classify);
            own.or(shared).map(|k| (repo.clone(), k))
        })
        .collect()
}

pub fn classify(rel: &Path) -> Option<Kind> {
    let s = rel.to_string_lossy().replace('\\', "/");
    if s.ends_with(".lock") {
        return None;
    }
    match s.as_str() {
        "HEAD" => Some(Kind::Refs),
        "packed-refs" => Some(Kind::Remote),
        "index" => Some(Kind::Index),
        _ if s.starts_with("refs/remotes/") || s.starts_with("refs/tags/") => Some(Kind::Remote),
        _ if s.starts_with("refs/") => Some(Kind::Refs),
        _ => None,
    }
}

#[cfg(test)]
fn is_relevant(rel: &Path) -> bool {
    matches!(classify(rel), Some(Kind::Refs | Kind::Remote))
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
    use std::fs;
    use std::process::Command;
    use std::sync::mpsc;

    #[test]
    fn filters_git_internals() {
        for p in ["HEAD", "packed-refs", "refs/heads/main", "refs/remotes/origin/feat/x", "refs/tags/v1"] {
            assert!(is_relevant(Path::new(p)), "{p}");
        }
        for p in ["index", "objects/ab/cdef", "logs/HEAD", "FETCH_HEAD", "refs/heads/main.lock", "index.lock", "config", "COMMIT_EDITMSG"] {
            assert!(!is_relevant(Path::new(p)), "{p}");
        }
        assert_eq!(classify(Path::new("index")), Some(Kind::Index));
        for p in ["HEAD", "refs/heads/main", "refs/heads/feat/x", "refs/stash"] {
            assert_eq!(classify(Path::new(p)), Some(Kind::Refs), "{p} is local work, never held back during a fetch");
        }
        for p in ["refs/remotes/origin/main", "refs/tags/v1", "packed-refs"] {
            assert_eq!(classify(Path::new(p)), Some(Kind::Remote), "{p} is what a fetch writes");
        }
        assert_eq!(classify(Path::new("index.lock")), None);
    }

    fn sh(dir: &Path, args: &[&str]) {
        let ok = Command::new("git").arg("-C").arg(dir).args(args).status().unwrap().success();
        assert!(ok, "git {args:?}");
    }

    /// One git command can land in several debounce batches (index first, refs later, or late FSEvents),
    /// so merge batches until `done` holds, then keep merging for a quiet window before asserting.
    fn collect(rx: &mpsc::Receiver<Changes>, done: impl Fn(&Changes) -> bool) -> Changes {
        let mut refs = BTreeSet::new();
        let mut status = BTreeSet::new();
        // Remote-kind events are not what these tests look at; they are dropped from the merged result.
        let merge = |c: Changes, refs: &mut BTreeSet<String>, status: &mut BTreeSet<String>| {
            refs.extend(c.refs);
            status.extend(c.status);
        };
        let snapshot = |refs: &BTreeSet<String>, status: &BTreeSet<String>| Changes {
            refs: refs.iter().cloned().collect(),
            remote: vec![],
            status: status.iter().cloned().collect(),
        };
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !done(&snapshot(&refs, &status)) {
            let left = deadline.saturating_duration_since(std::time::Instant::now());
            let c = rx.recv_timeout(left).unwrap_or_else(|_| panic!("change event, got so far {:?}", snapshot(&refs, &status)));
            merge(c, &mut refs, &mut status);
        }
        while let Ok(c) = rx.recv_timeout(Duration::from_millis(500)) {
            merge(c, &mut refs, &mut status);
        }
        snapshot(&refs, &status)
    }

    #[test]
    fn reports_commits_and_branch_switches() {
        let nanos = unique();
        let repo = std::env::temp_dir().join(format!("rgb-watch-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&repo).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        sh(&repo, &["config", "user.name", "T"]);
        sh(&repo, &["config", "user.email", "t@example.com"]);
        sh(&repo, &["commit", "-q", "--allow-empty", "-m", "first"]);

        let (tx, rx) = mpsc::channel();
        let watcher = RepoWatcher::new(move |c: Changes| { tx.send(c).ok(); }).unwrap();
        let path = repo.to_string_lossy().into_owned();
        assert_eq!(watcher.set(&[path.clone()]), Some(vec![]));
        std::thread::sleep(Duration::from_millis(300));
        while rx.try_recv().is_ok() {}

        let has_refs = |c: &Changes| !c.refs.is_empty();
        sh(&repo, &["commit", "-q", "--allow-empty", "-m", "second"]);
        assert_eq!(collect(&rx, has_refs).refs, vec![path.clone()]);
        sh(&repo, &["checkout", "-q", "-b", "feat"]);
        assert_eq!(collect(&rx, has_refs).refs, vec![path.clone()]);
        fs::write(repo.join("a.txt"), "x\n").unwrap();
        sh(&repo, &["add", "a.txt"]);
        assert_eq!(collect(&rx, |c| !c.status.is_empty()), Changes { refs: vec![], remote: vec![], status: vec![path.clone()] }, "staging only refreshes the status");

        assert_eq!(watcher.set(&[]), Some(vec![]));
        fs::remove_dir_all(&repo).ok();
    }

    #[test]
    fn linked_worktree_and_main_checkout_both_get_events() {
        let nanos = unique();
        let root = std::env::temp_dir().join(format!("rgb-wt-{}-{nanos}", std::process::id()));
        let main = root.join("main");
        let wt = root.join("wt");
        fs::create_dir_all(&main).unwrap();
        sh(&main, &["init", "-q", "-b", "main"]);
        sh(&main, &["config", "user.name", "T"]);
        sh(&main, &["config", "user.email", "t@example.com"]);
        sh(&main, &["commit", "-q", "--allow-empty", "-m", "first"]);
        sh(&main, &["worktree", "add", "-q", "-b", "side", wt.to_str().unwrap()]);

        let (tx, rx) = mpsc::channel();
        let watcher = RepoWatcher::new(move |c: Changes| { tx.send(c).ok(); }).unwrap();
        let (mp, wp) = (main.to_string_lossy().into_owned(), wt.to_string_lossy().into_owned());
        assert_eq!(watcher.set(&[mp.clone(), wp.clone()]), Some(vec![]), "neither repo falls back to polling");
        std::thread::sleep(Duration::from_millis(300));
        while rx.try_recv().is_ok() {}
        let both = vec![wp.clone(), mp.clone()].into_iter().collect::<BTreeSet<_>>().into_iter().collect::<Vec<_>>();

        sh(&wt, &["checkout", "-q", "-b", "side2"]);
        assert_eq!(collect(&rx, |c| c.refs.len() >= 2).refs, both, "a branch created in the worktree is a shared ref, so both repos see it");
        sh(&wt, &["checkout", "-q", "side"]);
        assert_eq!(collect(&rx, |c| !c.refs.is_empty()).refs, vec![wp.clone()], "a worktree HEAD switch reaches only the worktree");
        sh(&main, &["commit", "-q", "--allow-empty", "-m", "second"]);
        let c = collect(&rx, |c| c.refs.contains(&mp) && c.refs.contains(&wp));
        assert!(c.refs.contains(&mp) && c.refs.contains(&wp), "a commit on main moves a shared ref: {c:?}");

        assert_eq!(watcher.set(&[]), Some(vec![]));
        fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn routes_paths_to_their_repos() {
        let common = PathBuf::from("/r/main/.git");
        let mut repos = HashMap::new();
        repos.insert("main".to_string(), RepoDirs { git_dir: common.clone(), common_dir: common.clone() });
        repos.insert("wt".to_string(), RepoDirs { git_dir: common.join("worktrees/wt"), common_dir: common.clone() });
        repos.insert("sub".to_string(), RepoDirs { git_dir: common.join("modules/sub"), common_dir: common.join("modules/sub") });
        let who = |p: &str| {
            let mut v: Vec<String> = owners(&repos, Path::new(p)).into_iter().map(|(r, _)| r).collect();
            v.sort();
            v
        };
        assert_eq!(who("/r/main/.git/HEAD"), vec!["main"]);
        assert_eq!(who("/r/main/.git/worktrees/wt/HEAD"), vec!["wt"]);
        assert_eq!(who("/r/main/.git/refs/heads/x"), vec!["main", "wt"]);
        assert_eq!(who("/r/main/.git/packed-refs"), vec!["main", "wt"]);
        assert_eq!(who("/r/main/.git/index"), vec!["main"], "the main index is not the worktree's");
        assert_eq!(who("/r/main/.git/modules/sub/HEAD"), vec!["sub"]);
        assert!(who("/r/main/.git/objects/ab/cd").is_empty());
        let roots = watch_roots(repos.values());
        assert_eq!(roots, [common].into_iter().collect::<HashSet<_>>(), "one recursive watch covers all three");
    }
}
