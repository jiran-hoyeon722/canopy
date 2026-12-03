use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};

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
}

type SharedChild = Arc<Mutex<Box<dyn Child + Send + Sync>>>;

struct Session {
    owner: String,
    master: Mutex<Box<dyn MasterPty + Send>>,
    // Fed to a writer thread so a shell that stops reading never blocks the caller, and keystrokes stay in order.
    input: Mutex<Sender<Vec<u8>>>,
    child: SharedChild,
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

fn shutdown(child: &SharedChild) {
    let Ok(mut child) = child.lock() else { return };
    // Skip the signal once reaped so a recycled pid is never hit.
    if !matches!(child.try_wait(), Ok(Some(_))) {
        // SIGHUP, a short grace period, then SIGKILL.
        child.kill().ok();
    }
    child.wait().ok();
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
        let child = pair.slave.spawn_command(cmd).map_err(|e| format!("셸을 실행하지 못했습니다: {e}"))?;
        // The reader only sees EOF once every handle to the slave side is closed, ours included.
        drop(pair.slave);
        let child: SharedChild = Arc::new(Mutex::new(child));
        let io = pair.master.try_clone_reader().and_then(|r| Ok((r, pair.master.take_writer()?)));
        let (mut reader, mut writer) = match io {
            Ok(io) => io,
            Err(e) => {
                shutdown(&child);
                return Err(format!("터미널 입출력을 연결하지 못했습니다: {e}"));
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
        let session = Arc::new(Session { owner: owner.to_string(), master: Mutex::new(pair.master), input: Mutex::new(input), child: child.clone() });
        self.sessions.lock().map_err(|e| e.to_string())?.insert(id.clone(), session);

        std::thread::Builder::new()
            .name(format!("pty-{id}"))
            .spawn(move || {
                let mut buf = [0u8; 16 * 1024];
                let mut text = Utf8Stream::default();
                loop {
                    match reader.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            let s = text.push(&buf[..n]);
                            if !s.is_empty() {
                                on_event(TermEvent::Data { data: s });
                            }
                        }
                    }
                }
                let code = child.lock().ok().and_then(|mut c| c.wait().ok()).map(|s| s.exit_code());
                on_event(TermEvent::Exit { code });
            })
            .map_err(|e| e.to_string())?;
        Ok(id)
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
        shutdown(&s.child);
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
        let handles: Vec<_> = doomed.into_iter().map(|s| std::thread::spawn(move || shutdown(&s.child))).collect();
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
        self.sessions.lock().ok()?.get(id)?.child.lock().ok()?.process_id()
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

    fn wait_for(rx: &mpsc::Receiver<TermEvent>, out: &mut String, want: &str) -> bool {
        let end = Instant::now() + Duration::from_secs(10);
        while Instant::now() < end {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(TermEvent::Data { data }) => out.push_str(&data),
                Ok(TermEvent::Exit { .. }) => return out.contains(want),
                Err(_) => {}
            }
            if out.contains(want) {
                return true;
            }
        }
        false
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
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let spawn = Spawn { program: "/bin/sh".into(), args: vec![] };
        let id = terms.open(spawn, dir.to_str(), 80, 24, "main", move |e| { tx.lock().unwrap().send(e).ok(); }).unwrap();

        let mut out = String::new();
        terms.write(&id, "main", "ls; echo sum-$((40+2))\n").unwrap();
        assert!(wait_for(&rx, &mut out, "sum-42"), "output: {out}");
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
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let spawn = Spawn { program: "/bin/sh".into(), args: vec!["-c".into(), "echo bye; exit 3".into()] };
        terms.open(spawn, None, 80, 24, "main", move |e| { tx.lock().unwrap().send(e).ok(); }).unwrap();
        let end = Instant::now() + Duration::from_secs(10);
        let mut code = None;
        while Instant::now() < end && code.is_none() {
            if let Ok(TermEvent::Exit { code: c }) = rx.recv_timeout(Duration::from_millis(100)) {
                code = Some(c);
            }
        }
        assert_eq!(code, Some(Some(3)));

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
}
