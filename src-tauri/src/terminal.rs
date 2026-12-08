use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::fs::File;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum TermEvent {
    Data { data: String },
    Exit { code: Option<u32> },
}

/// What to run in the pty; the app always asks for the login shell, tests pass a fixed program.
pub struct Spawn {
    pub program: PathBuf,
    pub args: Vec<String>,
}

impl Spawn {
    pub fn login_shell() -> Self {
        let from_env = std::env::var_os("SHELL").map(PathBuf::from).filter(|p| p.is_absolute() && p.is_file());
        let program = from_env
            .or_else(|| ["/bin/zsh", "/bin/sh"].iter().map(PathBuf::from).find(|p| p.is_file()))
            .unwrap_or_else(|| PathBuf::from("/bin/sh"));
        Spawn { program, args: vec!["-l".into()] }
    }

    /// The interactive login shell runs claude (so the user's rc PATH, with node for hooks and skills, is in place) and
    /// then becomes a plain shell again when claude exits. Text the user wrote only ever travels as a positional
    /// argument expanded by "$@", never inside the script, so the shell does not parse it.
    /// A login shell that does not speak POSIX sh (fish, nushell) cannot parse the script, so zsh runs it and the
    /// user's own shell is still the one left behind.
    pub fn claude_in(shell: PathBuf, bin: Option<&Path>, claude_args: Vec<String>) -> Self {
        let shell_arg = shell.to_string_lossy().into_owned();
        let bin = bin.map_or_else(|| "claude".to_string(), |b| b.to_string_lossy().into_owned());
        let program = if is_posix_shell(&shell) {
            shell
        } else {
            ["/bin/zsh", "/bin/sh"].iter().map(PathBuf::from).find(|p| p.is_file()).unwrap_or_else(|| PathBuf::from("/bin/sh"))
        };
        let mut args: Vec<String> = vec!["-l".into(), "-i".into(), "-c".into(), r#""$@"; exec "$0" -l"#.into(), shell_arg, bin];
        args.extend(claude_args);
        Spawn { program, args }
    }
}

fn is_posix_shell(shell: &Path) -> bool {
    let name = shell.file_name().and_then(|n| n.to_str()).unwrap_or("");
    matches!(name, "sh" | "bash" | "zsh" | "dash" | "ksh" | "mksh")
}

// Output that follows other output within BATCH_WAIT is coalesced for up to BATCH_WAIT or BATCH_MAX bytes per message,
// and at most MAX_INFLIGHT messages may wait for the webview's ack, so `yes` cannot flood the IPC queue or xterm's buffer.
// Output after a quiet spell, such as the echo of a keystroke, goes out at once.
const BATCH_WAIT: Duration = Duration::from_millis(8);
const BATCH_MAX: usize = 64 * 1024;
const MAX_INFLIGHT: usize = 8;
// After the shell exits, output still arriving from its leftover jobs is shown until it is quiet this long.
const EXIT_DRAIN: Duration = Duration::from_millis(150);
const HUP_GRACE: Duration = Duration::from_millis(250);
const POLL: Duration = Duration::from_millis(100);

#[derive(Default)]
struct Flow {
    inflight: Mutex<usize>,
    cv: Condvar,
    closed: AtomicBool,
}

impl Flow {
    /// Blocks until another message may be sent; false once the session is closed.
    fn acquire(&self) -> bool {
        let Ok(mut n) = self.inflight.lock() else { return false };
        while *n >= MAX_INFLIGHT {
            if self.closed.load(Ordering::Acquire) {
                return false;
            }
            n = match self.cv.wait_timeout(n, POLL) {
                Ok((g, _)) => g,
                Err(_) => return false,
            };
        }
        *n += 1;
        !self.closed.load(Ordering::Acquire)
    }

    fn ack(&self, count: usize) {
        if let Ok(mut n) = self.inflight.lock() {
            *n = n.saturating_sub(count);
        }
        self.cv.notify_all();
    }

    fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.cv.notify_all();
    }
}

#[derive(Default)]
struct Reaped {
    done: Mutex<bool>,
    cv: Condvar,
}

impl Reaped {
    fn set(&self) {
        if let Ok(mut d) = self.done.lock() {
            *d = true;
        }
        self.cv.notify_all();
    }

    fn wait(&self, timeout: Duration) -> bool {
        let Ok(d) = self.done.lock() else { return false };
        self.cv.wait_timeout_while(d, timeout, |d| !*d).map(|(d, _)| *d).unwrap_or(false)
    }
}

struct Session {
    owner: String,
    master: Mutex<Box<dyn MasterPty + Send>>,
    // Fed to a writer thread so a shell that stops reading never blocks the caller, and keystrokes stay in order.
    input: Mutex<Sender<Vec<u8>>>,
    // The shell is started with setsid(), so its pid is also the id of the session every job it starts belongs to.
    sid: Option<u32>,
    flow: Arc<Flow>,
    reaped: Arc<Reaped>,
}

enum Out {
    Bytes(Vec<u8>),
    Exit(Option<u32>),
}

pub struct Terminals {
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    seq: AtomicU64,
    salt: u64,
}

impl Default for Terminals {
    fn default() -> Self {
        Self::new()
    }
}

fn home() -> PathBuf {
    std::env::var_os("HOME").map(PathBuf::from).filter(|p| p.is_dir()).unwrap_or_else(|| PathBuf::from("/"))
}

pub fn resolve_cwd(cwd: Option<&str>) -> PathBuf {
    match cwd.map(Path::new) {
        Some(p) if p.is_absolute() && p.is_dir() => p.to_path_buf(),
        _ => home(),
    }
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize { cols: cols.clamp(2, 1000), rows: rows.clamp(1, 500), pixel_width: 0, pixel_height: 0 }
}

/// Decodes a byte stream to UTF-8 text, holding back a character split across reads and replacing invalid bytes.
#[derive(Default)]
pub struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    pub fn push(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        let mut rest: &[u8] = &self.pending;
        loop {
            match std::str::from_utf8(rest) {
                Ok(s) => {
                    out.push_str(s);
                    rest = &[];
                    break;
                }
                Err(e) => {
                    let (ok, tail) = rest.split_at(e.valid_up_to());
                    out.push_str(std::str::from_utf8(ok).unwrap_or_default());
                    match e.error_len() {
                        Some(n) => {
                            out.push('\u{FFFD}');
                            rest = &tail[n..];
                        }
                        None => {
                            rest = tail;
                            break;
                        }
                    }
                }
            }
        }
        self.pending = rest.to_vec();
        out
    }
}

/// Every live process in the given session: the shell plus its foreground, background and disowned jobs.
#[cfg(target_os = "macos")]
fn session_members(sid: u32) -> Vec<i32> {
    let mut pids = vec![0i32; 4096];
    loop {
        let bytes = (pids.len() * std::mem::size_of::<i32>()) as libc::c_int;
        let n = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
        if n < 0 {
            return Vec::new();
        }
        if (n as usize) < pids.len() {
            pids.truncate(n as usize);
            break;
        }
        pids.resize(pids.len() * 2, 0);
    }
    pids.retain(|&p| p > 0 && unsafe { libc::getsid(p) } == sid as i32);
    pids
}

#[cfg(not(target_os = "macos"))]
fn session_members(sid: u32) -> Vec<i32> {
    let Ok(dir) = std::fs::read_dir("/proc") else { return Vec::new() };
    dir.filter_map(|e| e.ok()?.file_name().to_str()?.parse::<i32>().ok())
        .filter(|&p| p > 0 && unsafe { libc::getsid(p) } == sid as i32)
        .collect()
}

fn signal_session(sid: u32, sig: libc::c_int) -> bool {
    let members = session_members(sid);
    for &p in &members {
        unsafe { libc::kill(p, sig) };
    }
    !members.is_empty()
}

/// SIGHUP to the whole session (the shell alone would leave its jobs running and the pty open),
/// a short grace period, SIGKILL for whatever is left, then wait until the shell is reaped.
fn shutdown(s: &Session) {
    s.flow.close();
    if let Some(sid) = s.sid {
        if signal_session(sid, libc::SIGHUP) {
            let end = Instant::now() + HUP_GRACE;
            while Instant::now() < end && !session_members(sid).is_empty() {
                std::thread::sleep(Duration::from_millis(10));
            }
            signal_session(sid, libc::SIGKILL);
        }
    }
    s.reaped.wait(Duration::from_secs(3));
}

fn read_loop(mut reader: File, flow: &Flow, out: &SyncSender<Out>) {
    let fd = reader.as_raw_fd();
    let mut buf = vec![0u8; 16 * 1024];
    while !flow.closed.load(Ordering::Acquire) {
        // select() rather than a bare read, so a closed session stops this thread even if an escaped job still holds the pty.
        let ready = unsafe {
            let mut set: libc::fd_set = std::mem::zeroed();
            libc::FD_ZERO(&mut set);
            libc::FD_SET(fd, &mut set);
            let mut tv = libc::timeval { tv_sec: 0, tv_usec: POLL.as_micros() as _ };
            libc::select(fd + 1, &mut set, std::ptr::null_mut(), std::ptr::null_mut(), &mut tv)
        };
        if ready < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if ready == 0 {
            continue;
        }
        match reader.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if out.send(Out::Bytes(buf[..n].to_vec())).is_err() {
                    break;
                }
            }
        }
    }
}

/// How long to keep collecting output after its first chunk arrived at `now`.
fn batch_deadline(now: Instant, last_sent: Option<Instant>) -> Instant {
    match last_sent {
        Some(t) if now.saturating_duration_since(t) < BATCH_WAIT => now + BATCH_WAIT,
        _ => now,
    }
}

fn emit_loop(rx: Receiver<Out>, flow: &Flow, on_event: impl Fn(TermEvent)) {
    let mut text = Utf8Stream::default();
    let mut batch: Vec<u8> = Vec::new();
    let mut exit: Option<Option<u32>> = None;
    let mut last_sent: Option<Instant> = None;
    loop {
        let first = match exit {
            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
            Some(_) => rx.recv_timeout(EXIT_DRAIN),
        };
        match first {
            Ok(Out::Bytes(b)) => batch.extend_from_slice(&b),
            Ok(Out::Exit(code)) => {
                exit = Some(code);
                continue;
            }
            Err(_) => break,
        }
        let end = batch_deadline(Instant::now(), last_sent);
        while batch.len() < BATCH_MAX {
            let left = end.saturating_duration_since(Instant::now());
            let next = if left.is_zero() { rx.try_recv().map_err(|_| RecvTimeoutError::Timeout) } else { rx.recv_timeout(left) };
            match next {
                Ok(Out::Bytes(b)) => batch.extend_from_slice(&b),
                Ok(Out::Exit(code)) => {
                    exit = Some(code);
                    break;
                }
                Err(_) => break,
            }
        }
        let data = text.push(&batch);
        batch.clear();
        if data.is_empty() {
            continue;
        }
        if !flow.acquire() {
            return;
        }
        on_event(TermEvent::Data { data });
        last_sent = Some(Instant::now());
    }
    if flow.closed.load(Ordering::Acquire) {
        return;
    }
    if let Some(code) = exit {
        on_event(TermEvent::Exit { code });
    }
}

impl Terminals {
    pub fn new() -> Self {
        Terminals { sessions: Mutex::new(HashMap::new()), seq: AtomicU64::new(1), salt: RandomState::new().build_hasher().finish() }
    }

    fn next_id(&self) -> String {
        let n = self.seq.fetch_add(1, Ordering::Relaxed);
        let mut h = RandomState::new().build_hasher();
        h.write_u64(self.salt ^ n);
        format!("t{n}-{:016x}", h.finish())
    }

    fn get(&self, id: &str, owner: &str) -> Result<Arc<Session>, String> {
        let map = self.sessions.lock().map_err(|e| e.to_string())?;
        map.get(id).filter(|s| s.owner == owner).cloned().ok_or_else(|| "터미널 세션을 찾지 못했습니다".to_string())
    }

    pub fn open(
        &self,
        spawn: Spawn,
        cwd: Option<&str>,
        cols: u16,
        rows: u16,
        owner: &str,
        on_event: impl Fn(TermEvent) + Send + 'static,
    ) -> Result<String, String> {
        let pair = native_pty_system().openpty(size(cols, rows)).map_err(|e| format!("터미널을 열지 못했습니다: {e}"))?;
        let mut cmd = CommandBuilder::new(&spawn.program);
        cmd.args(&spawn.args);
        cmd.cwd(resolve_cwd(cwd));
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        cmd.env("TERM_PROGRAM", "Canopy");
        if std::env::var_os("LANG").filter(|v| !v.is_empty()).is_none() {
            cmd.env("LANG", "en_US.UTF-8");
        }
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("셸을 실행하지 못했습니다: {e}"))?;
        // The reader only sees EOF once every handle to the slave side is closed, ours included.
        drop(pair.slave);
        let sid = child.process_id();
        let flow = Arc::new(Flow::default());
        let reaped = Arc::new(Reaped::default());
        let (out, rx) = mpsc::sync_channel::<Out>(64);

        let exit_out = out.clone();
        let reaped_by_waiter = reaped.clone();
        let waiter = std::thread::Builder::new().name("pty-wait".into()).spawn(move || {
            let code = child.wait().ok().map(|s| s.exit_code());
            reaped_by_waiter.set();
            exit_out.send(Out::Exit(code)).ok();
        });
        let fd = pair.master.as_raw_fd().map(|fd| unsafe { libc::dup(fd) }).filter(|&fd| fd >= 0);
        let writer = pair.master.take_writer();
        let pending = Session { owner: owner.to_string(), master: Mutex::new(pair.master), input: Mutex::new(mpsc::channel().0), sid, flow, reaped };
        let (reader, mut writer) = match (waiter, fd, writer) {
            (Ok(_), Some(fd), Ok(w)) => (unsafe { File::from_raw_fd(fd) }, w),
            (_, fd, _) => {
                if let Some(fd) = fd {
                    drop(unsafe { File::from_raw_fd(fd) });
                }
                shutdown(&pending);
                return Err("터미널 입출력을 연결하지 못했습니다".into());
            }
        };

        let id = self.next_id();
        let (input, queued) = mpsc::channel::<Vec<u8>>();
        std::thread::Builder::new()
            .name(format!("pty-in-{id}"))
            .spawn(move || {
                for bytes in queued {
                    if writer.write_all(&bytes).and_then(|_| writer.flush()).is_err() {
                        break;
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        let session = Arc::new(Session { input: Mutex::new(input), ..pending });

        let flow = session.flow.clone();
        std::thread::Builder::new()
            .name(format!("pty-{id}"))
            .spawn(move || read_loop(reader, &flow, &out))
            .map_err(|e| e.to_string())?;
        let flow = session.flow.clone();
        std::thread::Builder::new()
            .name(format!("pty-out-{id}"))
            .spawn(move || emit_loop(rx, &flow, on_event))
            .map_err(|e| e.to_string())?;
        self.sessions.lock().map_err(|e| e.to_string())?.insert(id.clone(), session);
        Ok(id)
    }

    /// The webview has drawn `count` more data messages, so the reader may send that many again.
    pub fn ack(&self, id: &str, owner: &str, count: usize) -> Result<(), String> {
        self.get(id, owner)?.flow.ack(count);
        Ok(())
    }

    pub fn write(&self, id: &str, owner: &str, data: &str) -> Result<(), String> {
        let s = self.get(id, owner)?;
        let tx = s.input.lock().map_err(|e| e.to_string())?;
        tx.send(data.as_bytes().to_vec()).map_err(|_| "터미널에 쓰지 못했습니다".to_string())
    }

    pub fn resize(&self, id: &str, owner: &str, cols: u16, rows: u16) -> Result<(), String> {
        let s = self.get(id, owner)?;
        let m = s.master.lock().map_err(|e| e.to_string())?;
        m.resize(size(cols, rows)).map_err(|e| e.to_string())
    }

    pub fn close(&self, id: &str, owner: &str) -> Result<(), String> {
        let s = {
            let mut map = self.sessions.lock().map_err(|e| e.to_string())?;
            match map.get(id) {
                Some(s) if s.owner == owner => map.remove(id).unwrap(),
                _ => return Err("터미널 세션을 찾지 못했습니다".into()),
            }
        };
        shutdown(&s);
        Ok(())
    }

    fn close_where(&self, keep: impl Fn(&Session) -> bool) {
        let doomed: Vec<Arc<Session>> = match self.sessions.lock() {
            Ok(mut map) => {
                let ids: Vec<String> = map.iter().filter(|(_, s)| !keep(s)).map(|(k, _)| k.clone()).collect();
                ids.iter().filter_map(|k| map.remove(k)).collect()
            }
            Err(_) => return,
        };
        // Each kill may wait out a short grace period, so they run side by side.
        let handles: Vec<_> = doomed.into_iter().map(|s| std::thread::spawn(move || shutdown(&s))).collect();
        for h in handles {
            h.join().ok();
        }
    }

    pub fn close_owned_by(&self, owner: &str) {
        self.close_where(|s| s.owner != owner);
    }

    pub fn close_all(&self) {
        self.close_where(|_| false);
    }

    #[cfg(test)]
    fn pid(&self, id: &str) -> Option<u32> {
        self.sessions.lock().ok()?.get(id)?.sid
    }

    #[cfg(test)]
    fn size_of(&self, id: &str) -> Option<PtySize> {
        self.sessions.lock().ok()?.get(id)?.master.lock().ok()?.get_size().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::{Duration, Instant};

    fn wait_for(rx: &mpsc::Receiver<TermEvent>, out: &mut String, want: &str, ack: impl Fn()) -> bool {
        let end = Instant::now() + Duration::from_secs(10);
        while Instant::now() < end {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(TermEvent::Data { data }) => {
                    out.push_str(&data);
                    ack();
                }
                Ok(TermEvent::Exit { .. }) => return out.contains(want),
                Err(_) => {}
            }
            if out.contains(want) {
                return true;
            }
        }
        false
    }

    fn pid_after(out: &str, tag: &str) -> u32 {
        out.match_indices(tag)
            .find_map(|(i, _)| {
                let digits: String = out[i + tag.len()..].chars().take_while(|c| c.is_ascii_digit()).collect();
                digits.parse().ok()
            })
            .unwrap_or_else(|| panic!("no {tag}<pid> in {out}"))
    }

    fn gone(pid: u32) -> bool {
        // An orphaned job is reaped by launchd/init shortly after it dies.
        let end = Instant::now() + Duration::from_secs(3);
        while Instant::now() < end {
            if !alive(pid) {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        false
    }

    fn open_sh(terms: &Terminals, args: &[&str], cwd: Option<&str>) -> (String, mpsc::Receiver<TermEvent>) {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let spawn = Spawn { program: "/bin/sh".into(), args: args.iter().map(|a| a.to_string()).collect() };
        let id = terms.open(spawn, cwd, 80, 24, "main", move |e| { tx.lock().unwrap().send(e).ok(); }).unwrap();
        (id, rx)
    }

    #[test]
    fn claude_in_passes_user_text_as_arguments_and_leaves_a_shell() {
        let terms = Terminals::new();
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let tricky = "a'b \"c\" $(echo PWNED) `echo PWNED`; echo PWNED";
        let spawn = Spawn::claude_in("/bin/sh".into(), Some(Path::new("/usr/bin/printf")), vec!["<%s>\\n".into(), tricky.into()]);
        let id = terms.open(spawn, None, 200, 24, "main", move |e| { tx.lock().unwrap().send(e).ok(); }).unwrap();
        let mut out = String::new();
        let want = format!("<{tricky}>");
        assert!(wait_for(&rx, &mut out, &want, || terms.ack(&id, "main", 1).unwrap()), "output: {out}");
        assert!(!out.replace(&want, "").contains("PWNED"), "output: {out}");
        terms.write(&id, "main", "echo still-$((20+22))\n").unwrap();
        assert!(wait_for(&rx, &mut out, "still-42", || terms.ack(&id, "main", 1).unwrap()), "output: {out}");
        terms.close_all();
    }

    #[test]
    fn claude_in_runs_the_script_with_a_posix_shell_and_execs_the_users_own() {
        let fish = Spawn::claude_in("/opt/homebrew/bin/fish".into(), None, vec![]);
        assert_ne!(fish.program, PathBuf::from("/opt/homebrew/bin/fish"));
        assert_eq!(fish.args[4], "/opt/homebrew/bin/fish", "$0, the shell exec'd after claude");
        assert_eq!(Spawn::claude_in("/bin/bash".into(), None, vec![]).program, PathBuf::from("/bin/bash"));
    }

    fn alive(pid: u32) -> bool {
        std::process::Command::new("ps").args(["-p", &pid.to_string()]).output().map(|o| o.status.success()).unwrap_or(false)
    }

    #[test]
    fn utf8_split_across_reads_is_held_back() {
        let mut s = Utf8Stream::default();
        let bytes = "가a".as_bytes();
        assert_eq!(s.push(&bytes[..2]), "");
        assert_eq!(s.push(&bytes[2..]), "가a");
        assert_eq!(s.push(&[0xff, b'x']), "\u{FFFD}x");
    }

    #[test]
    fn cwd_falls_back_to_home_unless_an_existing_absolute_dir() {
        let tmp = std::env::temp_dir();
        assert_eq!(resolve_cwd(Some(tmp.to_str().unwrap())), tmp);
        assert_eq!(resolve_cwd(Some("relative/dir")), home());
        assert_eq!(resolve_cwd(Some("/definitely/not/here")), home());
        assert_eq!(resolve_cwd(None), home());
    }

    #[test]
    fn session_runs_writes_resizes_and_is_reaped_on_close() {
        let dir = std::env::temp_dir().join(format!("canopy-term-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("marker-file.txt"), "").unwrap();
        let terms = Terminals::new();
        let (id, rx) = open_sh(&terms, &[], dir.to_str());

        let mut out = String::new();
        terms.write(&id, "main", "ls; echo sum-$((40+2))\n").unwrap();
        assert!(wait_for(&rx, &mut out, "sum-42", || terms.ack(&id, "main", 1).unwrap()), "output: {out}");
        assert!(out.contains("marker-file.txt"), "ran in the temp dir: {out}");

        terms.resize(&id, "main", 120, 40).unwrap();
        let sz = terms.size_of(&id).unwrap();
        assert_eq!((sz.cols, sz.rows), (120, 40));

        assert!(terms.write(&id, "other-window", "echo nope\n").is_err(), "another window cannot drive it");
        assert!(terms.close(&id, "other-window").is_err());

        let pid = terms.pid(&id).unwrap();
        assert!(alive(pid));
        terms.close(&id, "main").unwrap();
        assert!(!alive(pid), "shell was killed and reaped");
        assert!(terms.write(&id, "main", "x").is_err(), "closed ids reject writes");
        assert!(terms.resize(&id, "main", 10, 10).is_err());
        assert!(terms.close(&id, "main").is_err());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn exit_is_reported_and_close_all_reaps_everything() {
        let terms = Terminals::new();
        // The background job keeps the pty open after the shell is gone; the exit must still be reported.
        let (id, rx) = open_sh(&terms, &["-c", "trap '' HUP; sleep 30 & echo bg-$!; exit 3"], None);
        let end = Instant::now() + Duration::from_secs(10);
        let (mut out, mut code) = (String::new(), None);
        while Instant::now() < end && code.is_none() {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(TermEvent::Data { data }) => out.push_str(&data),
                Ok(TermEvent::Exit { code: c }) => code = Some(c),
                Err(_) => {}
            }
        }
        assert_eq!(code, Some(Some(3)));
        let bg = pid_after(&out, "bg-");
        assert!(alive(bg));
        terms.close(&id, "main").unwrap();
        assert!(gone(bg), "the leftover job is killed with its tab");

        let ids: Vec<String> = (0..3)
            .map(|i| terms.open(Spawn { program: "/bin/sh".into(), args: vec![] }, None, 80, 24, if i == 0 { "a" } else { "b" }, |_| {}).unwrap())
            .collect();
        assert_ne!(ids[1], ids[2]);
        let pids: Vec<u32> = ids.iter().map(|id| terms.pid(id).unwrap()).collect();
        terms.close_owned_by("a");
        assert!(!alive(pids[0]));
        assert!(alive(pids[1]));
        terms.close_all();
        assert!(pids.iter().all(|p| !alive(*p)));
    }

    #[test]
    fn close_kills_background_and_hup_ignoring_jobs() {
        let terms = Terminals::new();
        let (id, rx) = open_sh(&terms, &[], None);
        let mut out = String::new();
        terms.write(&id, "main", "set +H\n").unwrap();
        terms.write(&id, "main", "sleep 301 & echo a-$!; (trap '' HUP; exec sleep 302) & echo b-$!; echo ready-$((1+1))\n").unwrap();
        assert!(wait_for(&rx, &mut out, "ready-2", || terms.ack(&id, "main", 1).unwrap()), "output: {out}");
        let (shell, a, b) = (terms.pid(&id).unwrap(), pid_after(&out, "a-"), pid_after(&out, "b-"));
        assert!(alive(a) && alive(b));
        terms.close(&id, "main").unwrap();
        assert!(!alive(shell));
        assert!(gone(a), "background job survived the close");
        assert!(gone(b), "SIGHUP-ignoring job survived the close");
    }

    #[test]
    fn output_after_a_quiet_spell_is_not_held_back() {
        let t = Instant::now();
        assert_eq!(batch_deadline(t, None), t);
        assert_eq!(batch_deadline(t + BATCH_WAIT, Some(t)), t + BATCH_WAIT, "a quiet spell of BATCH_WAIT sends at once");
        let busy = t + BATCH_WAIT / 2;
        assert_eq!(batch_deadline(busy, Some(t)), busy + BATCH_WAIT, "streaming output is coalesced");
    }

    #[test]
    fn keystroke_echo_is_not_delayed_by_batching() {
        let terms = Terminals::new();
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let id = terms
            .open(Spawn { program: "/bin/cat".into(), args: vec![] }, None, 80, 24, "main", move |e| {
                tx.lock().unwrap().send((Instant::now(), e)).ok();
            })
            .unwrap();
        let mut lags = Vec::new();
        for c in "abcdefghij".chars() {
            std::thread::sleep(Duration::from_millis(40));
            while rx.try_recv().is_ok() {}
            let sent = Instant::now();
            terms.write(&id, "main", &c.to_string()).unwrap();
            loop {
                let (at, e) = rx.recv_timeout(Duration::from_secs(5)).expect("echo");
                terms.ack(&id, "main", 1).unwrap();
                if matches!(e, TermEvent::Data { ref data } if data.contains(c)) {
                    lags.push(at - sent);
                    break;
                }
            }
        }
        // A batch window delays every echo by at least BATCH_WAIT, so one fast echo proves there is none,
        // while a busy machine slowing some round trips cannot fail the test.
        lags.sort();
        assert!(lags[0] < BATCH_WAIT, "every echo waited for a batch: {lags:?}");
        terms.close_all();
    }

    #[test]
    fn output_waits_for_acks_and_comes_in_batches() {
        let terms = Terminals::new();
        let (id, rx) = open_sh(&terms, &["-c", "while :; do echo yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy; done"], None);
        let mut got = 0;
        let mut bytes = 0;
        while let Ok(TermEvent::Data { data }) = rx.recv_timeout(Duration::from_millis(500)) {
            got += 1;
            bytes += data.len();
        }
        assert_eq!(got, MAX_INFLIGHT, "stops at the unacked limit");
        assert!(bytes > MAX_INFLIGHT * 4096, "messages are coalesced: {bytes} bytes");
        terms.ack(&id, "main", 2).unwrap();
        let mut more = 0;
        while let Ok(TermEvent::Data { .. }) = rx.recv_timeout(Duration::from_millis(500)) {
            more += 1;
        }
        assert_eq!(more, 2);
        assert!(terms.ack(&id, "other-window", 1).is_err());
        terms.close_all();
    }
}
