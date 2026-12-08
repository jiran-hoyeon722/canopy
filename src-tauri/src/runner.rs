use crate::diagrams::{self, DiagramMeta};
use crate::usage;
use serde::Serialize;
use std::collections::{HashSet, VecDeque};
use std::ffi::OsString;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, mpsc};
use std::time::{Duration, Instant};

pub const TIMEOUT: Duration = Duration::from_secs(15 * 60);
pub const GRACE: Duration = Duration::from_secs(3);
const MAX_TURNS: &str = "120";
const MAX_REQUEST_CHARS: usize = 2000;
const MAX_LOG_CHARS: usize = 200;
const STDERR_TAIL: usize = 4096;
const LINGER: Duration = Duration::from_secs(2);

/// What the create panel's chips send: auto, or the Archify type it maps to.
pub const KINDS: [&str; 8] = ["auto", "workflow", "sequence", "architecture", "dataflow", "lifecycle", "erd", "tree"];
const ARCHIFY_TYPES: [&str; 11] = ["architecture", "workflow", "sequence", "dataflow", "lifecycle", "erd", "tree", "class", "timeline", "waterfall", "explainer"];

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Prepare,
    Read,
    Draw,
    Verify,
}

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Limit,
    Auth,
    Timeout,
    Cancelled,
    Error,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum DiagramEvent {
    /// How many jobs are ahead of this one (the running one included).
    Queued { position: usize },
    Stage { stage: Stage },
    Log { line: String },
    Done { meta: DiagramMeta },
    Failed { reason: Reason, message: String },
}

/// The global "diagram-job" event: the same event with the job it belongs to.
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct JobEvent<'a> {
    pub job_id: &'a str,
    #[serde(flatten)]
    pub event: &'a DiagramEvent,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JobInfo {
    pub job_id: String,
    pub repo_path: String,
    pub request: String,
    /// "running" or "queued".
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stage: Option<Stage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<u64>,
}

pub struct Request {
    pub repo_path: String,
    pub request: String,
    pub kind: String,
    pub base_ref: String,
}

/// A claude process ready for arguments, with what the prompt needs to know about this Mac.
pub struct Launch {
    pub cmd: Command,
    pub skills: PathBuf,
    pub home: PathBuf,
    pub oc_diagram: bool,
}

type Sink = Box<dyn Fn(&DiagramEvent) + Send + Sync>;

pub struct Config {
    /// Parent of each job's `<jobId>/out`. Must hold no spaces: it goes into permission rules and shell commands.
    pub staging: PathBuf,
    pub store: PathBuf,
    pub timeout: Duration,
    pub grace: Duration,
    pub launch: Box<dyn Fn() -> Result<Launch, (Reason, String)> + Send + Sync>,
    /// The full sha `base_ref` points at in the repo.
    pub resolve: Box<dyn Fn(&str, &str) -> Result<String, String> + Send + Sync>,
    pub broadcast: Box<dyn Fn(&str, &DiagramEvent) + Send + Sync>,
    pub on_auth_failure: Box<dyn Fn() + Send + Sync>,
    /// The account's limits as the run last reported them, before the job's done/failed event goes out.
    pub on_usage: Box<dyn Fn(&usage::Snapshot) + Send + Sync>,
}

struct Job {
    id: String,
    req: Request,
    sink: Sink,
    /// The last position this job was told about.
    position: usize,
}

struct Running {
    id: String,
    repo_path: String,
    request: String,
    stage: Stage,
    started_at: u64,
    cancel: Arc<AtomicBool>,
    pgid: Option<i32>,
}

#[derive(Default)]
struct State {
    queue: VecDeque<Job>,
    running: Option<Running>,
    shutdown: bool,
}

struct Inner {
    cfg: Config,
    state: Mutex<State>,
    wake: Condvar,
}

/// One claude run at a time; the rest wait in order.
pub struct Runner {
    inner: Arc<Inner>,
}

fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    if std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut buf)).is_err() {
        let seed = diagrams::now_ms() ^ (std::process::id() as u64) << 32;
        for (i, b) in buf.iter_mut().enumerate() {
            *b = (seed.rotate_left(i as u32 * 7) & 0xff) as u8;
        }
    }
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

// A v4 uuid, so it can double as claude's --session-id.
fn new_job_id() -> String {
    let h = random_hex(16);
    format!("{}-{}-4{}-{:x}{}-{}", &h[0..8], &h[8..12], &h[13..16], 8 | (u8::from_str_radix(&h[16..17], 16).unwrap() & 3), &h[17..20], &h[20..32])
}

fn clean_request(text: &str) -> Result<String, String> {
    let t: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>().trim().to_string();
    if t.is_empty() {
        return Err("무엇을 그릴지 적어 주세요".into());
    }
    Ok(t.chars().take(MAX_REQUEST_CHARS).collect())
}

fn kill_group(pgid: i32, signal: i32) {
    unsafe { libc::killpg(pgid as libc::pid_t, signal) };
}

impl Runner {
    pub fn new(cfg: Config) -> Runner {
        // Leftovers of a run the app did not live to clean up.
        std::fs::remove_dir_all(&cfg.staging).ok();
        let inner = Arc::new(Inner { cfg, state: Mutex::new(State::default()), wake: Condvar::new() });
        let worker = inner.clone();
        std::thread::spawn(move || worker.work());
        Runner { inner }
    }

    pub fn create(&self, req: Request, sink: Sink) -> Result<String, String> {
        let repo = Path::new(&req.repo_path);
        if !repo.is_absolute() || !repo.join(".git").exists() {
            return Err(format!("git 레포가 아닙니다: {}", req.repo_path));
        }
        let kind = if req.kind.is_empty() { "auto".to_string() } else { req.kind.clone() };
        if !KINDS.contains(&kind.as_str()) {
            return Err(format!("알 수 없는 다이어그램 종류: {kind}"));
        }
        if req.base_ref.is_empty() || req.base_ref.starts_with('-') || req.base_ref.chars().any(|c| c.is_control() || c == ' ') {
            return Err(format!("잘못된 기준 브랜치: {}", req.base_ref));
        }
        let req = Request { request: clean_request(&req.request)?, kind, ..req };
        let id = new_job_id();
        let mut st = self.inner.state.lock().unwrap();
        if st.shutdown {
            return Err("앱이 종료 중입니다".into());
        }
        let position = st.queue.len() + usize::from(st.running.is_some());
        st.queue.push_back(Job { id: id.clone(), req, sink, position });
        if position > 0 {
            let job = st.queue.back().unwrap();
            self.inner.emit(job, &DiagramEvent::Queued { position });
        }
        drop(st);
        self.inner.wake.notify_all();
        Ok(id)
    }

    pub fn cancel(&self, job_id: &str) -> Result<(), String> {
        let mut st = self.inner.state.lock().unwrap();
        if let Some(r) = st.running.as_ref().filter(|r| r.id == job_id) {
            r.cancel.store(true, Ordering::SeqCst);
            return Ok(());
        }
        let Some(i) = st.queue.iter().position(|j| j.id == job_id) else {
            return Err("진행 중인 작업이 아닙니다".into());
        };
        let job = st.queue.remove(i).unwrap();
        self.inner.emit(&job, &DiagramEvent::Failed { reason: Reason::Cancelled, message: "취소했습니다".into() });
        self.inner.renumber(&mut st);
        Ok(())
    }

    pub fn jobs(&self) -> Vec<JobInfo> {
        let st = self.inner.state.lock().unwrap();
        let running = st.running.iter().map(|r| JobInfo {
            job_id: r.id.clone(),
            repo_path: r.repo_path.clone(),
            request: r.request.clone(),
            state: "running",
            stage: Some(r.stage),
            position: None,
            started_at: Some(r.started_at),
        });
        let ahead = usize::from(st.running.is_some());
        let queued = st.queue.iter().enumerate().map(|(i, j)| JobInfo {
            job_id: j.id.clone(),
            repo_path: j.req.repo_path.clone(),
            request: j.req.request.clone(),
            state: "queued",
            stage: None,
            position: Some(ahead + i),
            started_at: None,
        });
        running.chain(queued).collect()
    }

    /// On app exit: nothing new starts and the running claude (with everything it started) is killed now.
    pub fn shutdown(&self) {
        let mut st = self.inner.state.lock().unwrap();
        st.shutdown = true;
        st.queue.clear();
        if let Some(r) = st.running.as_ref() {
            r.cancel.store(true, Ordering::SeqCst);
            if let Some(pgid) = r.pgid {
                kill_group(pgid, libc::SIGKILL);
            }
        }
        drop(st);
        self.inner.wake.notify_all();
    }
}

impl Inner {
    fn emit(&self, job: &Job, ev: &DiagramEvent) {
        (job.sink)(ev);
        (self.cfg.broadcast)(&job.id, ev);
    }

    fn renumber(&self, st: &mut State) {
        let ahead = usize::from(st.running.is_some());
        for (i, job) in st.queue.iter_mut().enumerate() {
            if job.position != ahead + i {
                job.position = ahead + i;
                (job.sink)(&DiagramEvent::Queued { position: job.position });
                (self.cfg.broadcast)(&job.id, &DiagramEvent::Queued { position: job.position });
            }
        }
    }

    fn work(&self) {
        loop {
            let (job, cancel) = {
                let mut st = self.wake.wait_while(self.state.lock().unwrap(), |s| !s.shutdown && s.queue.is_empty()).unwrap();
                if st.shutdown {
                    return;
                }
                let job = st.queue.pop_front().unwrap();
                let cancel = Arc::new(AtomicBool::new(false));
                st.running = Some(Running {
                    id: job.id.clone(),
                    repo_path: job.req.repo_path.clone(),
                    request: job.req.request.clone(),
                    stage: Stage::Prepare,
                    started_at: diagrams::now_ms(),
                    cancel: cancel.clone(),
                    pgid: None,
                });
                self.renumber(&mut st);
                (job, cancel)
            };
            self.emit(&job, &DiagramEvent::Stage { stage: Stage::Prepare });
            let dir = self.cfg.staging.join(&job.id);
            let end = match self.run(&job, &dir, &cancel) {
                Ok(meta) => DiagramEvent::Done { meta },
                Err((reason, message)) => DiagramEvent::Failed { reason, message },
            };
            std::fs::remove_dir_all(&dir).ok();
            if matches!(end, DiagramEvent::Failed { reason: Reason::Auth, .. }) {
                (self.cfg.on_auth_failure)();
            }
            self.state.lock().unwrap().running = None;
            self.emit(&job, &end);
        }
    }

    fn set_stage(&self, stage: Stage) {
        if let Some(r) = self.state.lock().unwrap().running.as_mut() {
            r.stage = stage;
        }
    }

    // Registered under the lock so `shutdown` either sees the group or has already told the job to stop.
    fn set_pgid(&self, pgid: Option<i32>) -> bool {
        let mut st = self.state.lock().unwrap();
        if let Some(r) = st.running.as_mut() {
            r.pgid = pgid;
        }
        st.shutdown
    }

    fn run(&self, job: &Job, dir: &Path, cancel: &AtomicBool) -> Result<DiagramMeta, (Reason, String)> {
        let err = |m: String| (Reason::Error, m);
        let started = Instant::now();
        let req = &job.req;
        let base_sha = (self.cfg.resolve)(&req.repo_path, &req.base_ref).map_err(|_| err(format!("기준 코드 {}를 이 저장소에서 찾지 못했습니다", req.base_ref)))?;
        let launch = (self.cfg.launch)()?;
        let out = dir.join("out");
        std::fs::create_dir_all(out.join("work")).map_err(|e| err(format!("작업 폴더를 만들지 못했습니다: {e}")))?;
        let repo = PathBuf::from(&req.repo_path);
        let tool = if launch.oc_diagram && is_oc_repo(&repo, &launch.home) { "oc-diagram" } else { "archify" };
        let plan = Plan { job_id: &job.id, repo: &repo, base_ref: &req.base_ref, base_sha: &base_sha, kind: &req.kind, request: &req.request, tool, out: &out, skills: &launch.skills };

        if self.state.lock().unwrap().shutdown {
            return Err((Reason::Cancelled, "앱을 종료해 멈췄습니다".into()));
        }
        let mut cmd = launch.cmd;
        cmd.args(args(&plan)).current_dir(&repo).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().map_err(|e| err(format!("claude를 실행하지 못했습니다: {e}")))?;
        let pgid = child.id() as i32;
        if self.set_pgid(Some(pgid)) {
            cancel.store(true, Ordering::SeqCst);
            kill_group(pgid, libc::SIGKILL);
        }

        let (tx, rx) = mpsc::channel::<Msg>();
        let stdout = child.stdout.take().unwrap();
        let lines = tx.clone();
        std::thread::spawn(move || {
            let mut r = BufReader::new(stdout);
            let mut buf = Vec::new();
            while matches!(r.read_until(b'\n', &mut buf), Ok(n) if n > 0) {
                lines.send(Msg::Line(String::from_utf8_lossy(&buf).into_owned())).ok();
                buf.clear();
            }
            lines.send(Msg::Eof).ok();
        });
        let stderr_tail: Arc<Mutex<Vec<u8>>> = Arc::default();
        if let Some(mut e) = child.stderr.take() {
            let tail = stderr_tail.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 4096];
                while let Ok(n @ 1..) = e.read(&mut buf) {
                    let mut t = tail.lock().unwrap();
                    t.extend_from_slice(&buf[..n]);
                    let cut = t.len().saturating_sub(STDERR_TAIL);
                    t.drain(..cut);
                }
            });
        }
        let pid = child.id();
        std::thread::spawn(move || {
            // Waits without reaping: until the reap below, the group id cannot be reused, so killpg is safe.
            loop {
                let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
                let r = unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOWAIT) };
                if r == 0 || std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
                    break;
                }
            }
            tx.send(Msg::Exited).ok();
        });

        let mut tracker = Tracker::new(&repo, &out, &launch.skills);
        let deadline = started + self.cfg.timeout;
        let (mut eof, mut timed_out, mut cancelled) = (false, false, false);
        let mut exited: Option<Instant> = None;
        let mut term_at: Option<Instant> = None;
        let mut killed = false;
        // A grandchild that left the group could hold stdout open forever; claude itself is done, so stop waiting.
        while !(eof && exited.is_some()) && exited.is_none_or(|at| at.elapsed() < LINGER) {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(Msg::Line(l)) => {
                    for ev in tracker.feed(&l) {
                        if let DiagramEvent::Stage { stage } = ev {
                            self.set_stage(stage);
                        }
                        self.emit(job, &ev);
                    }
                }
                Ok(Msg::Eof) => eof = true,
                Ok(Msg::Exited) => {
                    exited = Some(Instant::now());
                    // Whatever claude started and left behind (node, a browser) goes with it.
                    kill_group(pgid, libc::SIGKILL);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
            match term_at {
                None if exited.is_none() && (cancel.load(Ordering::SeqCst) || Instant::now() >= deadline) => {
                    cancelled = cancel.load(Ordering::SeqCst);
                    timed_out = !cancelled;
                    kill_group(pgid, libc::SIGTERM);
                    term_at = Some(Instant::now());
                }
                Some(at) if !killed && at.elapsed() >= self.cfg.grace => {
                    kill_group(pgid, libc::SIGKILL);
                    killed = true;
                }
                _ => {}
            }
        }
        self.set_pgid(None);
        if let Some(u) = tracker.usage.take() {
            (self.cfg.on_usage)(&u);
        }
        let status = child.wait().ok();
        let stderr = String::from_utf8_lossy(&stderr_tail.lock().unwrap()).into_owned();

        if cancelled {
            return Err((Reason::Cancelled, "취소했습니다".into()));
        }
        if timed_out {
            return Err((Reason::Timeout, format!("{}분 안에 끝나지 않아 멈췄습니다", self.cfg.timeout.as_millis().div_ceil(60_000).max(1))));
        }
        tracker.verdict(status.is_some_and(|s| s.success()), &stderr)?;
        let spent = tracker.result.as_ref().map(|r| r.spent).unwrap_or_default();
        let meta = finish(&out, req, &base_sha, tool, started.elapsed(), spent).map_err(err)?;
        diagrams::save(&self.cfg.store, &req.repo_path, &out, meta).map_err(err)
    }
}

enum Msg {
    Line(String),
    Eof,
    Exited,
}

struct Plan<'a> {
    job_id: &'a str,
    repo: &'a Path,
    base_ref: &'a str,
    base_sha: &'a str,
    kind: &'a str,
    request: &'a str,
    tool: &'static str,
    out: &'a Path,
    skills: &'a Path,
}

/// The four oc repos the oc-diagram skill knows, by where its SKILL.md says they are checked out.
pub fn is_oc_repo(repo: &Path, home: &Path) -> bool {
    let Ok(rest) = repo.strip_prefix(home.join("Documents/Workspaces")) else { return false };
    let parts: Vec<String> = rest.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    match parts.first().map(String::as_str) {
        Some("client" | "desktop") => parts.len() == 1,
        Some(name) => name.starts_with("oc-survey-front") || name.starts_with("oc-ui-kit"),
        None => false,
    }
}

// `//` marks an absolute path in a permission rule.
fn abs_rule(tool: &str, p: &Path, tail: &str) -> String {
    format!("{tool}(/{}{tail})", p.display())
}

fn system_prompt(p: &Plan) -> String {
    let out = p.out.display();
    let repo = p.repo.display();
    let archify = p.skills.join("archify/bin/archify.mjs");
    let kind = if p.kind == "auto" {
        "choose the Archify type that best answers the request".to_string()
    } else {
        format!("use the Archify `{}` type unless the request clearly cannot be drawn as one", p.kind)
    };
    format!(
        "You are running headless inside the Canopy app. No human will answer; never ask questions or wait for confirmation.\n\
         Repository: {repo}. Pinned commit: {sha} (= {base_ref}). Do not run git fetch. Never modify the repository: \
         no edits, no checkout, no commits, no stash. Read sources with `git show {sha}:<path>` so citations match the pinned commit.\n\
         Diagram type: {kind}. Diagram text is Korean.\n\
         Archify working directory is {out}/work. Run Archify as \
         `cd {out}/work && node {archify} finalize <type> <folder>/candidate.json {out}/diagram.html --repo-root '{repo}' --quality showcase --json` \
         (add --out-dir <folder>/review-<n> on reruns). Write files only under {out}; never write inside the repository.\n\
         For line ranges use `git show {sha}:<path> | nl -ba | head -n <end> | tail -n +<start>`.\n\
         Do not open a browser, do not run `open`, skip screenshot or visual review steps, and make no artifact or publishing offers.\n\
         When finalize passes, write {out}/result.json as {{\"title\": \"<short Korean title>\", \"kind\": \"<archify type>\", \"tool\": \"{tool}\"}}.\n\
         If you cannot finish, write {out}/result.json as {{\"error\": \"<short Korean reason>\"}}.",
        sha = p.base_sha,
        base_ref = p.base_ref,
        archify = archify.display(),
        tool = p.tool,
    )
}

// Every value is its own argv element: the request never passes through a shell.
fn args(p: &Plan) -> Vec<OsString> {
    let archify = p.skills.join("archify/bin/archify.mjs");
    let allowed = vec![
        abs_rule("Read", p.skills, "/**"),
        abs_rule("Edit", p.out, "/**"),
        "Skill(archify)".into(),
        "Skill(oc-diagram)".into(),
        format!("Bash(node {} *)", archify.display()),
        "Bash(git rev-parse *)".into(),
        "Bash(git ls-tree *)".into(),
        "Bash(git cat-file *)".into(),
        "Bash(nl *)".into(),
        format!("Bash(mkdir -p {}/*)", p.out.display()),
    ];
    let denied = vec![
        "WebFetch".to_string(),
        "WebSearch".into(),
        "Bash(git fetch *)".into(),
        "Bash(git pull *)".into(),
        "Bash(git push *)".into(),
        "Bash(git checkout *)".into(),
        "Bash(git switch *)".into(),
        "Bash(git reset *)".into(),
        "Bash(git commit *)".into(),
        "Bash(git stash *)".into(),
        // git show/log/grep and sed are left to Claude Code's own read-only check, which vets their flags; these
        // catch the writing and command-running flags wherever they sit in case a rule ever allows them again.
        "Bash(git show *--output*)".into(),
        "Bash(git log *--output*)".into(),
        "Bash(git diff *--output*)".into(),
        "Bash(git grep *-O*)".into(),
        "Bash(git grep *--open-files-in-pager*)".into(),
        "Bash(open *)".into(),
        "Bash(rm *)".into(),
        "Bash(curl *)".into(),
        abs_rule("Edit", p.repo, "/**"),
    ];
    let mut a: Vec<OsString> = vec!["-p".into(), format!("/{} {}", p.tool, p.request).into()];
    for s in [
        "--output-format", "stream-json", "--verbose",
        "--permission-mode", "dontAsk",
        "--setting-sources", "user,project,local",
        "--settings", r#"{"disableAllHooks":true}"#,
        "--strict-mcp-config",
        "--tools", "Read,Grep,Glob,Bash,Edit,Write,Skill,Task",
    ] {
        a.push(s.into());
    }
    a.push("--allowedTools".into());
    a.extend(allowed.into_iter().map(OsString::from));
    a.push("--disallowedTools".into());
    a.extend(denied.into_iter().map(OsString::from));
    a.extend(["--add-dir".into(), p.out.as_os_str().to_owned()]);
    a.extend(["--session-id".into(), p.job_id.into()]);
    a.extend(["--max-turns".into(), MAX_TURNS.into()]);
    a.extend(["--append-system-prompt".into(), system_prompt(p).into()]);
    a
}

fn short(s: &str) -> String {
    let one: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let one = one.trim();
    if one.chars().count() > MAX_LOG_CHARS { format!("{}…", one.chars().take(MAX_LOG_CHARS).collect::<String>()) } else { one.to_string() }
}

#[derive(Default)]
struct Outcome {
    subtype: String,
    is_error: bool,
    text: String,
    api_error: String,
    api_status: Option<u64>,
    spent: Spent,
}

/// What a run used, from its result event.
#[derive(Default, Clone, Copy, Debug, PartialEq)]
struct Spent {
    cost_usd: Option<f64>,
    num_turns: Option<u32>,
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
}

fn spent(result: &serde_json::Value) -> Spent {
    let u = &result["usage"];
    let input = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens"].iter().filter_map(|k| u[*k].as_u64()).reduce(|a, b| a + b);
    Spent {
        cost_usd: result["total_cost_usd"].as_f64().filter(|c| c.is_finite() && *c >= 0.0),
        num_turns: result["num_turns"].as_u64().map(|n| n.min(u32::MAX as u64) as u32),
        input_tokens: input,
        output_tokens: u["output_tokens"].as_u64(),
    }
}

// Turns claude's stream-json into the four stages and short log lines, and remembers what a failure looked like.
struct Tracker {
    repos: Vec<String>,
    out: String,
    skills: String,
    stage: Stage,
    drew: bool,
    finalize_ids: HashSet<String>,
    finalize_runs: u32,
    warned: bool,
    auth: bool,
    limit: Option<String>,
    result: Option<Outcome>,
    usage: Option<usage::Snapshot>,
}

const AUTH_ERRORS: [&str; 2] = ["authentication_failed", "oauth_org_not_allowed"];
const LIMIT_ERRORS: [&str; 2] = ["rate_limit", "billing_error"];

fn is_auth_text(t: &str) -> bool {
    let t = t.trim_start();
    t.starts_with("Not logged in") || t.starts_with("Failed to authenticate")
}

fn is_limit_text(t: &str) -> bool {
    t.contains("Usage limit reached") || (t.contains("You've hit your") && t.contains("limit"))
}

fn local_hhmm(unix: i64) -> Option<String> {
    let t = unix as libc::time_t;
    let mut tm: libc::tm = unsafe { std::mem::zeroed() };
    (!unsafe { libc::localtime_r(&t, &mut tm) }.is_null()).then(|| format!("{}월 {}일 {:02}:{:02}", tm.tm_mon + 1, tm.tm_mday, tm.tm_hour, tm.tm_min))
}

fn limit_message(resets_at: Option<i64>) -> String {
    match resets_at.and_then(local_hhmm) {
        Some(at) => format!("Claude 사용량 한도에 도달했습니다. {at}에 풀립니다"),
        None => "Claude 사용량 한도에 도달했습니다".into(),
    }
}

impl Tracker {
    fn new(repo: &Path, out: &Path, skills: &Path) -> Tracker {
        let mut repos = vec![repo.to_string_lossy().into_owned()];
        if let Ok(c) = repo.canonicalize() {
            let c = c.to_string_lossy().into_owned();
            if !repos.contains(&c) {
                repos.push(c);
            }
        }
        Tracker {
            repos,
            out: out.to_string_lossy().into_owned(),
            skills: skills.to_string_lossy().into_owned(),
            stage: Stage::Prepare,
            drew: false,
            finalize_ids: HashSet::new(),
            finalize_runs: 0,
            warned: false,
            auth: false,
            limit: None,
            result: None,
            usage: None,
        }
    }

    fn in_repo(&self, path: &str) -> Option<String> {
        if !path.starts_with('/') {
            return Some(path.trim_start_matches("./").to_string());
        }
        self.repos.iter().find_map(|r| path.strip_prefix(r.as_str()).and_then(|rest| rest.strip_prefix('/')).map(str::to_string))
    }

    fn advance(&mut self, to: Stage, evs: &mut Vec<DiagramEvent>) {
        if to > self.stage {
            self.stage = to;
            evs.push(DiagramEvent::Stage { stage: to });
        }
    }

    fn feed(&mut self, line: &str) -> Vec<DiagramEvent> {
        let mut evs = Vec::new();
        let Ok(v) = serde_json::from_str::<serde_json::Value>(line.trim()) else { return evs };
        match v["type"].as_str() {
            Some("assistant") => {
                let error = v["error"].as_str().unwrap_or("");
                let api_message = v["is_api_error_message"].as_bool() == Some(true);
                if AUTH_ERRORS.contains(&error) {
                    self.auth = true;
                }
                if LIMIT_ERRORS.contains(&error) && self.limit.is_none() {
                    self.limit = Some(limit_message(None));
                }
                for block in v["message"]["content"].as_array().into_iter().flatten() {
                    match block["type"].as_str() {
                        Some("tool_use") => self.tool_use(block, &mut evs),
                        Some("text") if api_message => {
                            let t = block["text"].as_str().unwrap_or("");
                            if is_auth_text(t) {
                                self.auth = true;
                            } else if is_limit_text(t) && self.limit.is_none() {
                                self.limit = Some(limit_message(None));
                            }
                        }
                        _ => {}
                    }
                }
            }
            Some("user") => {
                for block in v["message"]["content"].as_array().into_iter().flatten() {
                    let id = block["tool_use_id"].as_str().unwrap_or("");
                    if block["type"] == "tool_result" && block["is_error"] == true && self.finalize_ids.contains(id) {
                        evs.push(DiagramEvent::Log { line: "검증 실패, 고치는 중".into() });
                    }
                }
            }
            Some("rate_limit_event") => {
                if let Some(u) = usage::from_event(&v, diagrams::now_ms()) {
                    self.usage = Some(u);
                }
                let info = &v["rate_limit_info"];
                match info["status"].as_str() {
                    Some("rejected") => self.limit = Some(limit_message(info["resetsAt"].as_i64())),
                    Some("allowed_warning") if !self.warned => {
                        self.warned = true;
                        evs.push(DiagramEvent::Log { line: "사용량 한도 임박".into() });
                    }
                    _ => {}
                }
            }
            Some("result") => {
                self.result = Some(Outcome {
                    subtype: v["subtype"].as_str().unwrap_or("").into(),
                    is_error: v["is_error"].as_bool().unwrap_or(false),
                    text: v["result"].as_str().unwrap_or("").into(),
                    api_error: v["api_error"].as_str().unwrap_or("").into(),
                    api_status: v["api_error_status"].as_u64(),
                    spent: spent(&v),
                });
            }
            _ => {}
        }
        evs
    }

    fn tool_use(&mut self, block: &serde_json::Value, evs: &mut Vec<DiagramEvent>) {
        let input = &block["input"];
        let s = |k: &str| input[k].as_str().unwrap_or("").to_string();
        match block["name"].as_str().unwrap_or("") {
            "Read" => {
                let path = s("file_path");
                if path.starts_with(&self.skills) {
                    return;
                }
                if let Some(rel) = self.in_repo(&path) {
                    self.advance(Stage::Read, evs);
                    evs.push(DiagramEvent::Log { line: short(&format!("읽음 {rel}")) });
                }
            }
            name @ ("Grep" | "Glob") => {
                let path = s("path");
                if !path.is_empty() && self.in_repo(&path).is_none() {
                    return;
                }
                self.advance(Stage::Read, evs);
                let verb = if name == "Grep" { "검색" } else { "찾기" };
                evs.push(DiagramEvent::Log { line: short(&format!("{verb} {}", s("pattern"))) });
            }
            "Task" | "Agent" => {
                self.advance(Stage::Read, evs);
                evs.push(DiagramEvent::Log { line: "코드 탐색을 나눠 맡김".into() });
            }
            "Write" | "Edit" => {
                let path = s("file_path");
                let Some(rest) = path.strip_prefix(&self.out) else { return };
                if rest.ends_with(".json") && !rest.ends_with("/result.json") {
                    self.advance(Stage::Draw, evs);
                    if !self.drew {
                        self.drew = true;
                        evs.push(DiagramEvent::Log { line: "다이어그램 작성".into() });
                    }
                }
            }
            "Bash" => self.bash(&s("command"), block["id"].as_str().unwrap_or(""), evs),
            _ => {}
        }
    }

    fn bash(&mut self, command: &str, id: &str, evs: &mut Vec<DiagramEvent>) {
        if command.contains("archify.mjs") && ["finalize", "validate", "browser-check", " check "].iter().any(|w| command.contains(w)) {
            self.advance(Stage::Verify, evs);
            if command.contains("finalize") {
                self.finalize_runs += 1;
                self.finalize_ids.insert(id.to_string());
                let line = if self.finalize_runs == 1 { "검증 중".to_string() } else { format!("수정 후 다시 검증 ({}회)", self.finalize_runs) };
                evs.push(DiagramEvent::Log { line });
            }
            return;
        }
        if !["git show", "git grep", "git ls-tree", "git log", "nl -ba"].iter().any(|w| command.contains(w)) {
            return;
        }
        self.advance(Stage::Read, evs);
        for chunk in command.split("git show ").skip(1) {
            let token = chunk.split(|c: char| c.is_whitespace() || c == '|' || c == ';' || c == '&').next().unwrap_or("");
            let token = token.trim_matches(|c| c == '\'' || c == '"');
            if let Some((_, path)) = token.split_once(':') {
                let path = path.trim_matches(|c| c == '\'' || c == '"');
                // A path built from a shell variable (`src/$f.ts` in a loop) is not a file name worth showing.
                if !path.is_empty() && !path.starts_with('-') && !path.contains('$') {
                    evs.push(DiagramEvent::Log { line: short(&format!("읽음 {path}")) });
                }
            }
        }
    }

    // Judged from the result event rather than the exit code; stderr only fills in a message.
    fn verdict(&self, exit_ok: bool, stderr: &str) -> Result<(), (Reason, String)> {
        let r = self.result.as_ref();
        let text = r.map(|r| r.text.as_str()).unwrap_or("");
        if r.is_some_and(|r| r.subtype == "success" && !r.is_error) {
            return Ok(());
        }
        let auth = self.auth || r.is_some_and(|r| r.api_error == "no_credential" || r.api_status == Some(401) || (r.is_error && is_auth_text(&r.text)));
        if auth {
            return Err((Reason::Auth, "Claude Code 로그인이 필요합니다".into()));
        }
        if let Some(m) = &self.limit {
            return Err((Reason::Limit, m.clone()));
        }
        if r.is_some_and(|r| r.api_status == Some(429) || (r.is_error && is_limit_text(&r.text))) {
            return Err((Reason::Limit, limit_message(None)));
        }
        match r {
            Some(r) if r.subtype == "error_max_turns" => Err((Reason::Error, "작업 단계가 너무 길어져 멈췄습니다".into())),
            Some(r) if r.subtype == "error_max_budget_usd" => Err((Reason::Error, "비용 한도를 넘어 멈췄습니다".into())),
            Some(_) if !text.trim().is_empty() => Err((Reason::Error, short(text))),
            _ => {
                let last = stderr.lines().rev().find(|l| !l.trim().is_empty()).map(short);
                let why = if exit_ok { "결과 없이 끝났습니다".to_string() } else { "비정상 종료했습니다".to_string() };
                Err((Reason::Error, last.map_or_else(|| format!("claude가 {why}"), |l| format!("claude가 {why}: {l}"))))
            }
        }
    }
}

fn html_title(html: &Path) -> Option<String> {
    let mut head = vec![0u8; 64 * 1024];
    let n = std::fs::File::open(html).and_then(|mut f| f.read(&mut head)).ok()?;
    let text = String::from_utf8_lossy(&head[..n]);
    let start = text.find("<title>")? + "<title>".len();
    let end = start + text[start..].find("</title>")?;
    let t = text[start..end].trim();
    let t = t.strip_suffix("다이어그램").map(str::trim_end).unwrap_or(t);
    (!t.is_empty()).then(|| t.to_string())
}

// "auto" is not a type the library can label, so take it from Archify's `.archify/<type>-<slug>-<ts>` folder.
fn guessed_kind(out: &Path, asked: &str) -> String {
    if asked != "auto" {
        return asked.to_string();
    }
    std::fs::read_dir(out.join("work/.archify"))
        .into_iter()
        .flatten()
        .flatten()
        .find_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            ARCHIFY_TYPES.iter().find(|t| name.starts_with(&format!("{t}-"))).map(|t| t.to_string())
        })
        .unwrap_or_else(|| "architecture".into())
}

fn finish(out: &Path, req: &Request, base_sha: &str, tool: &str, took: Duration, spent: Spent) -> Result<DiagramMeta, String> {
    let result: serde_json::Value = std::fs::File::open(out.join("result.json"))
        .ok()
        .and_then(|f| {
            let mut s = String::new();
            f.take(64 * 1024).read_to_string(&mut s).ok()?;
            serde_json::from_str(&s).ok()
        })
        .unwrap_or_default();
    if let Some(e) = result["error"].as_str().filter(|e| !e.trim().is_empty()) {
        return Err(short(e));
    }
    let html = out.join("diagram.html");
    if !html.is_file() {
        return Err("다이어그램 파일이 만들어지지 않았습니다".into());
    }
    let title = result["title"].as_str().map(str::trim).filter(|t| !t.is_empty()).map(str::to_string).or_else(|| html_title(&html)).unwrap_or_else(|| req.request.clone());
    let kind = result["kind"].as_str().filter(|k| ARCHIFY_TYPES.contains(k)).map(str::to_string).unwrap_or_else(|| guessed_kind(out, &req.kind));
    let tool = result["tool"].as_str().filter(|t| diagrams::TOOLS.contains(t)).unwrap_or(tool);
    Ok(DiagramMeta {
        id: String::new(),
        repo_path: String::new(),
        title,
        kind,
        request: req.request.clone(),
        base_ref: req.base_ref.clone(),
        base_sha: base_sha.to_string(),
        tool: tool.to_string(),
        created_at: diagrams::now_ms(),
        duration_ms: took.as_millis() as u64,
        cost_usd: spent.cost_usd,
        num_turns: spent.num_turns,
        input_tokens: spent.input_tokens,
        output_tokens: spent.output_tokens,
        file: String::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::process::CommandExt;

    struct TempDir(PathBuf);

    impl std::ops::Deref for TempDir {
        type Target = Path;
        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            std::fs::remove_dir_all(&self.0).ok();
        }
    }

    fn temp(tag: &str) -> TempDir {
        let dir = std::env::temp_dir().canonicalize().unwrap().join(format!("canopy-runner-{tag}-{}-{}", std::process::id(), random_hex(4)));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    // Stands in for claude: prints a recorded stream (with @OUT@/@REPO@ filled in), then does what FAKE_* asks.
    const FAKE: &str = r#"#!/bin/sh
out=""; prev=""
for a in "$@"; do
  [ "$prev" = "--add-dir" ] && out="$a"
  prev="$a"
done
[ -n "$FAKE_ARGV" ] && for a in "$@"; do printf '%s\n' "$a"; done > "$FAKE_ARGV"
if [ -n "$FAKE_ORPHAN" ]; then sleep 30 & echo $! > "$FAKE_ORPHAN"; fi
[ -n "$FAKE_SLEEP" ] && sleep "$FAKE_SLEEP"
sed "s#@OUT@#$out#g; s#@REPO@#$(pwd -P)#g" "$FAKE_STREAM"
[ -n "$FAKE_ARCHIFY" ] && mkdir -p "$out/work/.archify/$FAKE_ARCHIFY"
if [ -n "$FAKE_WRITE" ]; then
  printf '<!DOCTYPE html><html><head><title>로그인 흐름 다이어그램</title></head><body></body></html>' > "$out/diagram.html"
  printf '%s' "$FAKE_WRITE" > "$out/result.json"
fi
[ -n "$FAKE_HANG" ] && sleep 30
exit "${FAKE_EXIT:-0}"
"#;

    const INIT: &str = r#"{"type":"system","subtype":"init","cwd":"@REPO@","session_id":"s","tools":["Read","Bash"],"permissionMode":"dontAsk","skills":["archify","oc-diagram"]}"#;
    const OK_RESULT: &str = r#"{"duration_api_ms":565,"stop_reason":"end_turn","session_id":"s","total_cost_usd":0.0037,"permission_denials":[],"terminal_reason":"completed","is_error":false,"num_turns":1,"subtype":"success","api_error_status":null,"result":"OK","type":"result","duration_ms":733}"#;
    const NOAUTH: [&str; 2] = [
        r#"{"type":"assistant","message":{"id":"ce63712a","model":"<synthetic>","role":"assistant","stop_reason":"stop_sequence","type":"message","content":[{"type":"text","text":"Not logged in · Please run /login"}]},"parent_tool_use_id":null,"session_id":"s","error":"authentication_failed","is_api_error_message":true,"api_error":"no_credential"}"#,
        r#"{"duration_api_ms":0,"stop_reason":"stop_sequence","session_id":"s","total_cost_usd":0,"permission_denials":[],"terminal_reason":"api_error","is_error":true,"num_turns":1,"subtype":"success","api_error_status":null,"api_error":"no_credential","result":"Not logged in · Please run /login","type":"result","duration_ms":38}"#,
    ];
    const LIMIT: [&str; 3] = [
        r#"{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","resetsAt":1796716800,"rateLimitType":"five_hour","overageStatus":"rejected","isUsingOverage":false}}"#,
        r#"{"type":"assistant","message":{"model":"<synthetic>","role":"assistant","type":"message","content":[{"type":"text","text":"You've hit your session limit · resets 3:45pm"}]},"error":"rate_limit","is_api_error_message":true}"#,
        r#"{"type":"result","subtype":"success","is_error":true,"terminal_reason":"api_error","api_error_status":429,"result":"You've hit your session limit · resets 3:45pm","duration_ms":40}"#,
    ];

    fn tool_use(id: &str, name: &str, input: &str) -> String {
        format!(r#"{{"type":"assistant","message":{{"role":"assistant","type":"message","content":[{{"type":"tool_use","id":"{id}","name":"{name}","input":{input}}}]}},"parent_tool_use_id":null}}"#)
    }

    fn working_stream() -> Vec<String> {
        vec![
            INIT.to_string(),
            tool_use("t1", "Skill", r#"{"skill":"archify"}"#),
            tool_use("t2", "Read", r#"{"file_path":"@REPO@/src/login.ts"}"#),
            tool_use("t3", "Bash", r#"{"command":"git show abc1234:src/api.ts | nl -ba | sed -n '1,40p'"}"#),
            tool_use("t4", "Write", r#"{"file_path":"@OUT@/work/.archify/sequence-login/candidate.json","content":"{}"}"#),
            tool_use("t5", "Bash", r#"{"command":"cd @OUT@/work && node /x/archify.mjs finalize sequence a/candidate.json @OUT@/diagram.html --json"}"#),
            r#"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"t5","content":"gate failed","is_error":true}]}}"#.into(),
            tool_use("t6", "Bash", r#"{"command":"cd @OUT@/work && node /x/archify.mjs finalize sequence a/candidate.json @OUT@/diagram.html --out-dir a/review-1 --json"}"#),
            tool_use("t7", "Write", r#"{"file_path":"@OUT@/result.json","content":"{}"}"#),
            OK_RESULT.into(),
        ]
    }

    struct Rig {
        root: TempDir,
        repo: PathBuf,
        fake: PathBuf,
        runner: Runner,
        sinks: Mutex<Vec<(String, Arc<Mutex<Vec<DiagramEvent>>>)>>,
        broadcast: Arc<Mutex<Vec<(String, DiagramEvent)>>>,
        auth_failures: Arc<Mutex<u32>>,
        usage: Arc<Mutex<Vec<usage::Snapshot>>>,
        env: Arc<Mutex<Vec<(String, String)>>>,
    }

    fn rig(timeout: Duration) -> Rig {
        let root = temp("rig");
        let repo = root.join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let fake = root.join("bin/claude");
        std::fs::create_dir_all(fake.parent().unwrap()).unwrap();
        std::fs::write(&fake, FAKE).unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let env: Arc<Mutex<Vec<(String, String)>>> = Arc::default();
        let broadcast: Arc<Mutex<Vec<(String, DiagramEvent)>>> = Arc::default();
        let auth_failures: Arc<Mutex<u32>> = Arc::default();
        let (bin, envs, home) = (fake.clone(), env.clone(), root.join("home"));
        let usage: Arc<Mutex<Vec<usage::Snapshot>>> = Arc::default();
        let (b, a, u) = (broadcast.clone(), auth_failures.clone(), usage.clone());
        let cfg = Config {
            staging: root.join("staging"),
            store: root.join("store"),
            timeout,
            grace: Duration::from_millis(200),
            launch: Box::new(move || {
                let mut cmd = Command::new(&bin);
                cmd.process_group(0).envs(envs.lock().unwrap().iter().cloned());
                Ok(Launch { cmd, skills: home.join(".claude/skills"), home: home.clone(), oc_diagram: true })
            }),
            resolve: Box::new(|_, r| if r == "origin/gone" { Err("no".into()) } else { Ok("a".repeat(40)) }),
            broadcast: Box::new(move |id, e| b.lock().unwrap().push((id.to_string(), e.clone()))),
            on_auth_failure: Box::new(move || *a.lock().unwrap() += 1),
            on_usage: Box::new(move |s| u.lock().unwrap().push(s.clone())),
        };
        Rig { repo, fake, runner: Runner::new(cfg), sinks: Mutex::default(), broadcast, auth_failures, usage, env, root }
    }

    impl Rig {
        fn stream(&self, lines: &[String]) {
            let p = self.root.join(format!("stream-{}.jsonl", random_hex(4)));
            std::fs::write(&p, lines.join("\n") + "\n").unwrap();
            self.set("FAKE_STREAM", p.to_str().unwrap());
        }

        fn set(&self, k: &str, v: &str) {
            let mut env = self.env.lock().unwrap();
            env.retain(|(key, _)| key != k);
            env.push((k.into(), v.into()));
        }

        fn create(&self, request: &str) -> String {
            self.create_with(request, "origin/develop")
        }

        fn create_with(&self, request: &str, base_ref: &str) -> String {
            let mine: Arc<Mutex<Vec<DiagramEvent>>> = Arc::default();
            let sink = mine.clone();
            let req = Request { repo_path: self.repo.to_string_lossy().into(), request: request.into(), kind: "auto".into(), base_ref: base_ref.into() };
            let id = self.runner.create(req, Box::new(move |e| sink.lock().unwrap().push(e.clone()))).unwrap();
            self.sinks.lock().unwrap().push((id.clone(), mine));
            id
        }

        // From the global event, which carries the job id; the job's own channel must have seen the same.
        fn of(&self, id: &str) -> Vec<DiagramEvent> {
            let all: Vec<DiagramEvent> = self.broadcast.lock().unwrap().iter().filter(|(j, _)| j == id).map(|(_, e)| e.clone()).collect();
            if let Some((_, own)) = self.sinks.lock().unwrap().iter().find(|(j, _)| j == id) {
                let own = own.lock().unwrap();
                assert_eq!(&all[..own.len().min(all.len())], &own[..own.len().min(all.len())]);
            }
            all
        }

        fn end(&self, id: &str) -> DiagramEvent {
            let until = Instant::now() + Duration::from_secs(10);
            loop {
                if let Some(e) = self.of(id).into_iter().find(|e| matches!(e, DiagramEvent::Done { .. } | DiagramEvent::Failed { .. })) {
                    return e;
                }
                assert!(Instant::now() < until, "job {id} did not finish: {:?}", self.of(id));
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }

    fn failed(e: &DiagramEvent) -> (Reason, String) {
        match e {
            DiagramEvent::Failed { reason, message } => (*reason, message.clone()),
            other => panic!("expected a failure, got {other:?}"),
        }
    }

    fn gone(pid_file: &Path) -> bool {
        let pid: i32 = std::fs::read_to_string(pid_file).unwrap().trim().parse().unwrap();
        let until = Instant::now() + Duration::from_secs(3);
        while Instant::now() < until {
            if unsafe { libc::kill(pid, 0) } != 0 {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    fn staging_empty(r: &Rig) -> bool {
        std::fs::read_dir(r.root.join("staging")).map(|d| d.count() == 0).unwrap_or(true)
    }

    #[test]
    fn a_finished_run_reports_stages_and_files_read_then_saves_the_diagram() {
        let r = rig(Duration::from_secs(10));
        r.stream(&working_stream());
        r.set("FAKE_WRITE", r#"{"title":"로그인 요청 흐름","kind":"sequence","tool":"archify"}"#);
        let argv = r.root.join("argv.txt");
        r.set("FAKE_ARGV", argv.to_str().unwrap());
        let id = r.create("로그인 흐름 그려줘");
        let DiagramEvent::Done { meta } = r.end(&id) else { panic!("{:?}", r.of(&id)) };
        assert_eq!(meta.title, "로그인 요청 흐름");
        assert_eq!(meta.kind, "sequence");
        assert_eq!(meta.base_sha, "a".repeat(40));
        assert_eq!(meta.base_ref, "origin/develop");
        assert_eq!(meta.request, "로그인 흐름 그려줘");
        assert!(Path::new(&meta.file).is_file());
        assert_eq!(diagrams::list(&r.root.join("store"), Some(&meta.repo_path)), vec![meta.clone()]);

        let evs = r.of(&id);
        let stages: Vec<Stage> = evs.iter().filter_map(|e| if let DiagramEvent::Stage { stage } = e { Some(*stage) } else { None }).collect();
        assert_eq!(stages, [Stage::Prepare, Stage::Read, Stage::Draw, Stage::Verify]);
        let logs: Vec<String> = evs.iter().filter_map(|e| if let DiagramEvent::Log { line } = e { Some(line.clone()) } else { None }).collect();
        assert_eq!(logs, ["읽음 src/login.ts", "읽음 src/api.ts", "다이어그램 작성", "검증 중", "검증 실패, 고치는 중", "수정 후 다시 검증 (2회)"]);
        assert!(!evs.iter().any(|e| matches!(e, DiagramEvent::Queued { .. })), "nothing was ahead");
        let own = r.sinks.lock().unwrap().iter().find(|(j, _)| *j == id).map(|(_, e)| e.lock().unwrap().clone()).unwrap();
        assert_eq!(own, evs);
        assert!(staging_empty(&r));
        assert!(r.runner.jobs().is_empty());

        let args: Vec<String> = std::fs::read_to_string(&argv).unwrap().lines().map(str::to_string).collect();
        assert_eq!(&args[..2], ["-p", "/archify 로그인 흐름 그려줘"]);
        let after = |flag: &str| args[args.iter().position(|a| a == flag).unwrap() + 1].clone();
        assert_eq!(after("--permission-mode"), "dontAsk");
        assert_eq!(after("--output-format"), "stream-json");
        assert_eq!(after("--settings"), r#"{"disableAllHooks":true}"#);
        assert_eq!(after("--session-id"), id);
        let out = after("--add-dir");
        assert!(out.starts_with(r.root.join("staging").to_str().unwrap()) && out.ends_with("/out"));
        assert!(args.contains(&format!("Edit(/{out}/**)")));
        assert!(args.contains(&format!("Edit(/{}/**)", r.repo.display())));
        let allowed = &args[args.iter().position(|a| a == "--allowedTools").unwrap()..args.iter().position(|a| a == "--disallowedTools").unwrap()];
        assert!(!allowed.iter().any(|a| a.contains(&r.repo.display().to_string())), "nothing in the repo is writable");
        assert!(after("--append-system-prompt").starts_with("You are running headless"));
        assert!(args.contains(&"--strict-mcp-config".to_string()));
        for loose in ["Bash(git show *)", "Bash(git log *)", "Bash(git grep *)", "Bash(sed -n *)"] {
            assert!(!allowed.iter().any(|a| a == loose), "{loose} would skip Claude Code's flag check");
        }
        let denied = &args[args.iter().position(|a| a == "--disallowedTools").unwrap()..];
        for rule in ["Bash(git show *--output*)", "Bash(git log *--output*)", "Bash(git grep *-O*)", "Bash(git grep *--open-files-in-pager*)"] {
            assert!(denied.iter().any(|a| a == rule), "missing deny {rule}");
        }
    }

    #[test]
    fn a_successful_run_is_kept_despite_a_rejected_rate_limit_window() {
        let r = rig(Duration::from_secs(10));
        r.stream(&[INIT.to_string(), LIMIT[0].to_string(), OK_RESULT.to_string()]);
        r.set("FAKE_WRITE", r#"{"title":"t","kind":"tree","tool":"archify"}"#);
        let id = r.create("구조");
        assert!(matches!(r.end(&id), DiagramEvent::Done { .. }), "{:?}", r.of(&id));
    }

    #[test]
    fn a_run_records_what_it_spent_and_the_latest_limits_before_it_reports() {
        let r = rig(Duration::from_secs(10));
        let first = r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","rateLimitType":"five_hour","unifiedWindows":{"five_hour":{"utilization":0.40,"resetsAt":1796716800,"status":"allowed"}}}}"#;
        let last = r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning","resetsAt":1796716800,"rateLimitType":"five_hour","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.83,"resetsAt":1796716800,"status":"allowed_warning"},"seven_day":{"utilization":0.55,"resetsAt":1797206400,"status":"allowed"}}}}"#;
        let result = r#"{"type":"result","subtype":"success","is_error":false,"num_turns":38,"result":"OK","duration_ms":250000,"total_cost_usd":0.8412,"usage":{"input_tokens":20,"cache_creation_input_tokens":18000,"cache_read_input_tokens":120000,"output_tokens":9100}}"#;
        r.stream(&[INIT.to_string(), first.into(), last.into(), result.into()]);
        r.set("FAKE_WRITE", r#"{"title":"t","kind":"tree","tool":"archify"}"#);
        let id = r.create("구조");
        let DiagramEvent::Done { meta } = r.end(&id) else { panic!("{:?}", r.of(&id)) };
        assert_eq!(meta.cost_usd, Some(0.8412));
        assert_eq!(meta.num_turns, Some(38));
        assert_eq!(meta.input_tokens, Some(138_020));
        assert_eq!(meta.output_tokens, Some(9100));
        assert_eq!(diagrams::get(&r.root.join("store"), &meta.id).unwrap().cost_usd, Some(0.8412));
        let seen = r.usage.lock().unwrap().clone();
        assert_eq!(seen.len(), 1, "one store per run, the last event");
        assert_eq!(seen[0].status, "allowed_warning");
        assert_eq!(seen[0].windows.five_hour.as_ref().unwrap().utilization, 0.83);
        assert_eq!(r.of(&id).iter().filter(|e| matches!(e, DiagramEvent::Log { line } if line == "사용량 한도 임박")).count(), 1);

        // A result without usage numbers leaves them out rather than writing zeros.
        r.stream(&[INIT.to_string(), r#"{"type":"result","subtype":"success","is_error":false,"result":"OK"}"#.into()]);
        let DiagramEvent::Done { meta } = r.end(&r.create("구조")) else { panic!() };
        assert_eq!((meta.cost_usd, meta.num_turns, meta.input_tokens, meta.output_tokens), (None, None, None, None));
        assert_eq!(r.usage.lock().unwrap().len(), 1, "no event, nothing stored");
    }

    #[test]
    fn an_auto_kind_is_saved_as_a_real_archify_type() {
        let r = rig(Duration::from_secs(10));
        r.stream(&[INIT.to_string(), OK_RESULT.to_string()]);
        r.set("FAKE_WRITE", r#"{"title":"t","tool":"archify"}"#);
        r.set("FAKE_ARCHIFY", "sequence-login-20261201-101010");
        let DiagramEvent::Done { meta } = r.end(&r.create("x")) else { panic!() };
        assert_eq!(meta.kind, "sequence");
        r.set("FAKE_ARCHIFY", "");
        let DiagramEvent::Done { meta } = r.end(&r.create("x")) else { panic!() };
        assert_eq!(meta.kind, "architecture");
    }

    #[test]
    fn a_logged_out_claude_fails_as_auth_and_invalidates_the_status() {
        let r = rig(Duration::from_secs(10));
        r.stream(&NOAUTH.map(String::from));
        r.set("FAKE_EXIT", "1");
        let id = r.create("구조");
        let (reason, message) = failed(&r.end(&id));
        assert_eq!(reason, Reason::Auth);
        assert!(message.contains("로그인"));
        assert_eq!(*r.auth_failures.lock().unwrap(), 1);
        assert!(staging_empty(&r));
    }

    #[test]
    fn a_usage_limit_fails_as_limit_with_the_reset_time() {
        let r = rig(Duration::from_secs(10));
        r.stream(&LIMIT.map(String::from));
        r.set("FAKE_EXIT", "1");
        let id = r.create("구조");
        let (reason, message) = failed(&r.end(&id));
        assert_eq!(reason, Reason::Limit);
        assert_eq!(r.usage.lock().unwrap().last().map(|u| u.status.clone()), Some("rejected".into()));
        assert!(message.contains("에 풀립니다"), "{message}");
        assert_eq!(*r.auth_failures.lock().unwrap(), 0);
    }

    #[test]
    fn other_failures_are_errors_with_a_reason() {
        let r = rig(Duration::from_secs(10));
        r.stream(&[INIT.to_string(), OK_RESULT.to_string()]);
        r.set("FAKE_WRITE", r#"{"error":"저장소에서 로그인 코드를 찾지 못했습니다"}"#);
        let id = r.create("로그인");
        assert_eq!(failed(&r.end(&id)), (Reason::Error, "저장소에서 로그인 코드를 찾지 못했습니다".into()));

        r.set("FAKE_WRITE", "");
        let id = r.create("로그인");
        assert_eq!(failed(&r.end(&id)).0, Reason::Error, "success without a diagram file");

        r.stream(&[r#"{"type":"result","subtype":"error_max_turns","is_error":true}"#.to_string()]);
        let id = r.create("로그인");
        assert_eq!(failed(&r.end(&id)), (Reason::Error, "작업 단계가 너무 길어져 멈췄습니다".into()));

        let id = r.create_with("로그인", "origin/gone");
        assert!(failed(&r.end(&id)).1.contains("origin/gone"));
        assert!(staging_empty(&r));
    }

    #[test]
    fn a_run_past_the_limit_is_killed_with_everything_it_started() {
        let r = rig(Duration::from_millis(1500));
        r.stream(&[INIT.to_string()]);
        r.set("FAKE_HANG", "1");
        let orphan = r.root.join("orphan.pid");
        r.set("FAKE_ORPHAN", orphan.to_str().unwrap());
        let started = Instant::now();
        let id = r.create("구조");
        let (reason, message) = failed(&r.end(&id));
        assert_eq!(reason, Reason::Timeout);
        assert!(message.contains("1분"), "{message}");
        assert!(started.elapsed() < Duration::from_secs(5));
        assert!(gone(&orphan), "the background child was killed too");
        assert!(staging_empty(&r));
    }

    #[test]
    fn cancel_stops_the_running_job_or_drops_a_queued_one() {
        let r = rig(Duration::from_secs(30));
        r.stream(&[INIT.to_string()]);
        r.set("FAKE_HANG", "1");
        let orphan = r.root.join("orphan.pid");
        r.set("FAKE_ORPHAN", orphan.to_str().unwrap());
        let first = r.create("하나");
        let second = r.create("둘");
        assert_eq!(r.of(&second), [DiagramEvent::Queued { position: 1 }]);
        while !orphan.exists() {
            std::thread::sleep(Duration::from_millis(10));
        }
        let jobs = r.runner.jobs();
        assert_eq!(jobs.iter().map(|j| (j.job_id.as_str(), j.state)).collect::<Vec<_>>(), [(first.as_str(), "running"), (second.as_str(), "queued")]);
        assert_eq!(jobs[1].position, Some(1));
        let json = serde_json::to_value(&jobs[0]).unwrap();
        assert_eq!(json["stage"], "prepare");
        assert!(json["startedAt"].as_u64().is_some() && json["repoPath"].is_string() && json.get("position").is_none());

        r.runner.cancel(&second).unwrap();
        assert_eq!(failed(&r.end(&second)).0, Reason::Cancelled);
        r.runner.cancel(&first).unwrap();
        assert_eq!(failed(&r.end(&first)).0, Reason::Cancelled);
        assert!(gone(&orphan));
        assert!(r.runner.cancel(&first).is_err());
        assert!(r.runner.jobs().is_empty());
    }

    #[test]
    fn jobs_run_one_at_a_time_in_order() {
        let r = rig(Duration::from_secs(10));
        r.stream(&[INIT.to_string(), OK_RESULT.to_string()]);
        r.set("FAKE_WRITE", r#"{"title":"t","kind":"tree","tool":"archify"}"#);
        r.set("FAKE_SLEEP", "0.2");
        let ids: Vec<String> = (0..3).map(|i| r.create(&format!("요청 {i}"))).collect();
        for id in &ids {
            r.end(id);
        }
        let order: Vec<(String, bool)> = r
            .broadcast
            .lock()
            .unwrap()
            .iter()
            .filter_map(|(j, e)| match e {
                DiagramEvent::Stage { stage: Stage::Prepare } => Some((j.clone(), true)),
                DiagramEvent::Done { .. } => Some((j.clone(), false)),
                _ => None,
            })
            .collect();
        let expected: Vec<(String, bool)> = ids.iter().flat_map(|id| [(id.clone(), true), (id.clone(), false)]).collect();
        assert_eq!(order, expected, "each starts only after the one before it is done");
        let queued = |id: &str| r.of(id).into_iter().filter_map(|e| if let DiagramEvent::Queued { position } = e { Some(position) } else { None }).collect::<Vec<_>>();
        assert_eq!(queued(&ids[1]), [1]);
        assert_eq!(queued(&ids[2]), [2, 1]);
        let mut titles: Vec<String> = diagrams::list(&r.root.join("store"), None).into_iter().map(|m| m.request).collect();
        titles.sort();
        assert_eq!(titles, ["요청 0", "요청 1", "요청 2"]);
    }

    #[test]
    fn a_clean_exit_still_takes_its_leftover_children_along() {
        let r = rig(Duration::from_secs(10));
        r.stream(&[INIT.to_string(), OK_RESULT.to_string()]);
        r.set("FAKE_WRITE", r#"{"title":"t","kind":"tree","tool":"archify"}"#);
        let orphan = r.root.join("orphan.pid");
        r.set("FAKE_ORPHAN", orphan.to_str().unwrap());
        let id = r.create("구조");
        assert!(matches!(r.end(&id), DiagramEvent::Done { .. }));
        assert!(gone(&orphan));
    }

    #[test]
    fn shutdown_kills_the_running_claude_and_refuses_new_jobs() {
        let r = rig(Duration::from_secs(30));
        r.stream(&[INIT.to_string()]);
        r.set("FAKE_HANG", "1");
        let orphan = r.root.join("orphan.pid");
        r.set("FAKE_ORPHAN", orphan.to_str().unwrap());
        r.create("하나");
        while !orphan.exists() {
            std::thread::sleep(Duration::from_millis(10));
        }
        r.runner.shutdown();
        assert!(gone(&orphan));
        assert!(r.runner.create(Request { repo_path: r.repo.to_string_lossy().into(), request: "x".into(), kind: "auto".into(), base_ref: "main".into() }, Box::new(|_| {})).is_err());
    }

    #[test]
    fn create_rejects_bad_input_before_queueing() {
        let r = rig(Duration::from_secs(10));
        let req = |repo: &str, request: &str, kind: &str, base: &str| Request { repo_path: repo.into(), request: request.into(), kind: kind.into(), base_ref: base.into() };
        let repo = r.repo.to_string_lossy().into_owned();
        for bad in [req("relative", "x", "auto", "main"), req(r.root.to_str().unwrap(), "x", "auto", "main"), req(&repo, " \n ", "auto", "main"), req(&repo, "x", "pie", "main"), req(&repo, "x", "auto", "--output=/x"), req(&repo, "x", "auto", "")] {
            assert!(r.runner.create(bad, Box::new(|_| {})).is_err());
        }
        assert!(r.runner.jobs().is_empty());
        let _ = &r.fake;
    }

    #[test]
    fn picks_oc_diagram_only_for_the_four_oc_repos() {
        let home = Path::new("/Users/me");
        let ws = |p: &str| home.join("Documents/Workspaces").join(p);
        for yes in ["client", "desktop", "oc-survey-front", "oc-survey-front-wt/date-poll", "oc-ui-kit-date-poll", "oc-ui-kit"] {
            assert!(is_oc_repo(&ws(yes), home), "{yes}");
        }
        for no in ["client/sub", "repo-graph-board", "my-client", "desktop-app"] {
            assert!(!is_oc_repo(&ws(no), home), "{no}");
        }
        assert!(!is_oc_repo(Path::new("/elsewhere/client"), home));
    }

    #[test]
    fn job_ids_are_v4_uuids_that_pass_the_id_check() {
        let id = new_job_id();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!("89ab".contains(&id[19..20]));
        diagrams::check_id(&id).unwrap();
        assert_ne!(id, new_job_id());
    }

    #[test]
    fn events_serialize_per_the_contract() {
        let v = |e: DiagramEvent| serde_json::to_value(&e).unwrap();
        assert_eq!(v(DiagramEvent::Queued { position: 2 }), serde_json::json!({"type": "queued", "position": 2}));
        assert_eq!(v(DiagramEvent::Stage { stage: Stage::Verify }), serde_json::json!({"type": "stage", "stage": "verify"}));
        assert_eq!(v(DiagramEvent::Failed { reason: Reason::Limit, message: "m".into() }), serde_json::json!({"type": "failed", "reason": "limit", "message": "m"}));
        let e = DiagramEvent::Log { line: "읽음 a".into() };
        assert_eq!(serde_json::to_value(JobEvent { job_id: "j", event: &e }).unwrap(), serde_json::json!({"jobId": "j", "type": "log", "line": "읽음 a"}));
    }

    #[test]
    fn tracker_reads_grep_glob_and_skips_skill_files() {
        let mut t = Tracker::new(Path::new("/r"), Path::new("/o"), Path::new("/s"));
        assert!(t.feed(&tool_use("a", "Read", r#"{"file_path":"/s/archify/SKILL.md"}"#)).is_empty());
        assert!(t.feed(&tool_use("a", "Read", r#"{"file_path":"/elsewhere/x"}"#)).is_empty());
        assert_eq!(
            t.feed(&tool_use("b", "Grep", r#"{"pattern":"login"}"#)),
            [DiagramEvent::Stage { stage: Stage::Read }, DiagramEvent::Log { line: "검색 login".into() }]
        );
        assert_eq!(t.feed(&tool_use("c", "Glob", r#"{"pattern":"src/**/*.ts","path":"/r/src"}"#)), [DiagramEvent::Log { line: "찾기 src/**/*.ts".into() }]);
        assert_eq!(t.feed(&tool_use("d", "Bash", r#"{"command":"git show ${R}:'src/a.ts' | nl -ba; git show abc:b.ts"}"#)), [DiagramEvent::Log { line: "읽음 src/a.ts".into() }, DiagramEvent::Log { line: "읽음 b.ts".into() }]);
        assert!(t.feed(&tool_use("e", "Bash", r#"{"command":"for f in a b; do git show abc:src/$f.ts; done"}"#)).is_empty());
        assert!(t.feed("not json").is_empty());
        assert_eq!(t.feed(r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning"}}"#), [DiagramEvent::Log { line: "사용량 한도 임박".into() }]);
        assert!(t.feed(r#"{"type":"rate_limit_event","rate_limit_info":{"status":"allowed_warning"}}"#).is_empty());
    }
}
