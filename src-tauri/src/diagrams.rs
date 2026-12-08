use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

const HTML: &str = "diagram.html";
const META: &str = "meta.json";
const MAX_HTML_BYTES: u64 = 20 * 1024 * 1024;
const MAX_TITLE_CHARS: usize = 120;
const MAX_REQUEST_CHARS: usize = 2000;
pub const TOOLS: [&str; 2] = ["oc-diagram", "archify"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiagramMeta {
    pub id: String,
    pub repo_path: String,
    pub title: String,
    pub kind: String,
    pub request: String,
    pub base_ref: String,
    pub base_sha: String,
    pub tool: String,
    pub created_at: u64,
    pub duration_ms: u64,
    /// What the run cost at list prices (claude's total_cost_usd); subscriptions are not billed per run.
    /// Absent in diagrams made before Canopy recorded it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_usd: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub num_turns: Option<u32>,
    /// Input tokens including cache reads and writes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_tokens: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<u64>,
    /// Absolute path of the stored diagram.html; rebuilt from the folder on every read, never trusted from disk.
    pub file: String,
}

fn sha1_hex(data: &[u8]) -> String {
    let mut h: [u32; 5] = [0x67452301, 0xEFCDAB89, 0x98BADCFE, 0x10325476, 0xC3D2E1F0];
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&((data.len() as u64) * 8).to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let [mut a, mut b, mut c, mut d, mut e] = h;
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | (!b & d), 0x5A827999),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let t = a.rotate_left(5).wrapping_add(f).wrapping_add(e).wrapping_add(k).wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = t;
        }
        for (x, y) in h.iter_mut().zip([a, b, c, d, e]) {
            *x = x.wrapping_add(y);
        }
    }
    h.iter().map(|x| format!("{x:08x}")).collect()
}

/// The folder name all of one repo's diagrams live under.
pub fn repo_key(repo_path: &str) -> String {
    sha1_hex(repo_path.as_bytes())[..12].to_string()
}

fn is_repo_key(name: &str) -> bool {
    name.len() == 12 && name.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// Ids reach paths and window labels, so nothing but [a-z0-9-] gets through: no '.', '/', or leading '-'.
pub fn check_id(id: &str) -> Result<(), String> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('-')
        && id.bytes().all(|b| b.is_ascii_digit() || b.is_ascii_lowercase() || b == b'-');
    if ok { Ok(()) } else { Err(format!("잘못된 다이어그램 id: {id}")) }
}

fn random_u32() -> u32 {
    let mut buf = [0u8; 4];
    if fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut buf)).is_ok() {
        return u32::from_le_bytes(buf);
    }
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u128(SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_nanos());
    h.finish() as u32
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// Fixed-width hex milliseconds first, so ids sort by creation time as plain strings.
pub fn new_id() -> String {
    format!("{:011x}-{:08x}", now_ms(), random_u32())
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("잘못된 파일 경로")?;
    let tmp = path.with_file_name(format!(".{name}.tmp-{:08x}", random_u32()));
    fs::write(&tmp, bytes).map_err(|e| format!("저장 실패: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| {
        fs::remove_file(&tmp).ok();
        format!("저장 실패: {e}")
    })
}

fn clean_title(title: &str) -> Result<String, String> {
    let t: String = title.chars().map(|c| if c.is_control() { ' ' } else { c }).collect::<String>().trim().to_string();
    if t.is_empty() {
        return Err("제목이 비어 있습니다".into());
    }
    Ok(t.chars().take(MAX_TITLE_CHARS).collect())
}

fn check_meta(m: &DiagramMeta) -> bool {
    check_id(&m.id).is_ok()
        && TOOLS.contains(&m.tool.as_str())
        && !m.title.trim().is_empty()
        && m.base_sha.len() >= 4
        && m.base_sha.bytes().all(|b| b.is_ascii_hexdigit())
}

fn read_meta(dir: &Path) -> Option<DiagramMeta> {
    let text = fs::read_to_string(dir.join(META)).ok()?;
    let mut meta: DiagramMeta = serde_json::from_str(&text).ok()?;
    let name = dir.file_name()?.to_str()?;
    if meta.id != name || !check_meta(&meta) || !dir.join(HTML).is_file() {
        return None;
    }
    meta.file = dir.join(HTML).to_string_lossy().into_owned();
    Some(meta)
}

fn repo_dirs(root: &Path, repo: Option<&str>) -> Vec<PathBuf> {
    if let Some(repo) = repo {
        return vec![root.join(repo_key(repo))];
    }
    let Ok(entries) = fs::read_dir(root) else { return vec![] };
    entries
        .flatten()
        .filter(|e| e.file_name().to_str().is_some_and(is_repo_key))
        .map(|e| e.path())
        .collect()
}

fn diagram_dirs(root: &Path, repo: Option<&str>) -> Vec<PathBuf> {
    repo_dirs(root, repo)
        .into_iter()
        .filter_map(|d| fs::read_dir(d).ok())
        .flat_map(|entries| entries.flatten())
        .filter(|e| e.file_name().to_str().is_some_and(|n| check_id(n).is_ok()))
        .map(|e| e.path())
        .collect()
}

/// Newest first. A folder whose meta.json is missing, unreadable or does not match it is left out.
pub fn list(root: &Path, repo: Option<&str>) -> Vec<DiagramMeta> {
    let mut all: Vec<DiagramMeta> = diagram_dirs(root, repo).iter().filter_map(|d| read_meta(d)).collect();
    if let Some(repo) = repo {
        all.retain(|m| m.repo_path == repo);
    }
    all.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
    all
}

fn find(root: &Path, id: &str) -> Result<(PathBuf, DiagramMeta), String> {
    check_id(id)?;
    repo_dirs(root, None)
        .into_iter()
        .map(|d| d.join(id))
        .find_map(|d| read_meta(&d).map(|m| (d, m)))
        .ok_or_else(|| "다이어그램을 찾지 못했습니다".to_string())
}

pub fn get(root: &Path, id: &str) -> Result<DiagramMeta, String> {
    find(root, id).map(|(_, m)| m)
}

/// Where the viewer reads a diagram from; only ever reached through a validated id.
pub fn html_path(root: &Path, id: &str) -> Result<PathBuf, String> {
    find(root, id).map(|(d, _)| d.join(HTML))
}

pub fn rename(root: &Path, id: &str, title: &str) -> Result<DiagramMeta, String> {
    let (dir, mut meta) = find(root, id)?;
    meta.title = clean_title(title)?;
    write_meta(&dir, &meta)?;
    Ok(meta)
}

fn write_meta(dir: &Path, meta: &DiagramMeta) -> Result<(), String> {
    let mut stored = meta.clone();
    stored.file = HTML.into();
    let json = serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?;
    write_atomic(&dir.join(META), &json)
}

pub fn delete(root: &Path, id: &str) -> Result<(), String> {
    let (dir, _) = find(root, id)?;
    // Renamed aside first so a half-finished removal is never listed as a broken diagram.
    let doomed = dir.with_file_name(format!(".deleted-{id}"));
    fs::rename(&dir, &doomed).map_err(|e| format!("삭제 실패: {e}"))?;
    fs::remove_dir_all(&doomed).map_err(|e| format!("삭제 실패: {e}"))
}

pub fn reveal(root: &Path, id: &str) -> Result<(), String> {
    let html = html_path(root, id)?;
    let status = Command::new("open")
        .arg("-R")
        .arg(&html)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map_err(|e| format!("Finder에서 열기 실패: {e}"))?;
    if status.success() { Ok(()) } else { Err("Finder에서 열기 실패".into()) }
}

fn check_html(path: &Path) -> Result<(), String> {
    let size = fs::metadata(path).map_err(|_| "다이어그램 파일이 없습니다".to_string())?.len();
    if size == 0 || size > MAX_HTML_BYTES {
        return Err(format!("다이어그램 파일 크기가 이상합니다 ({size} bytes)"));
    }
    let mut head = [0u8; 64];
    let n = fs::File::open(path).and_then(|mut f| f.read(&mut head)).map_err(|e| e.to_string())?;
    let text = String::from_utf8_lossy(&head[..n]);
    let text = text.trim_start_matches('\u{feff}').trim_start();
    if text.to_ascii_lowercase().starts_with("<!doctype html") { Ok(()) } else { Err("HTML 다이어그램이 아닙니다".into()) }
}

/// Stores a finished run. Archify's output is one self-contained HTML file, so only `diagram.html` is taken from
/// `staged`; Archify's work folders, receipts and screenshots stay behind. The id, repo path and file are filled in here.
pub fn save(root: &Path, repo_path: &str, staged: &Path, meta: DiagramMeta) -> Result<DiagramMeta, String> {
    let src = staged.join(HTML);
    check_html(&src)?;
    if !TOOLS.contains(&meta.tool.as_str()) {
        return Err(format!("알 수 없는 도구: {}", meta.tool));
    }
    let mut meta = DiagramMeta {
        id: new_id(),
        repo_path: repo_path.to_string(),
        title: clean_title(&meta.title)?,
        request: meta.request.chars().take(MAX_REQUEST_CHARS).collect(),
        ..meta
    };
    if !check_meta(&meta) {
        return Err("다이어그램 정보가 올바르지 않습니다".into());
    }
    let parent = root.join(repo_key(repo_path));
    fs::create_dir_all(&parent).map_err(|e| format!("저장 폴더를 만들지 못했습니다: {e}"))?;
    // Built in a hidden folder and renamed into place, so a list never sees a diagram without its meta.json.
    let tmp = parent.join(format!(".tmp-{}", meta.id));
    let built = (|| {
        fs::create_dir(&tmp).map_err(|e| format!("저장 실패: {e}"))?;
        fs::copy(&src, tmp.join(HTML)).map_err(|e| format!("저장 실패: {e}"))?;
        write_meta(&tmp, &meta)?;
        fs::rename(&tmp, parent.join(&meta.id)).map_err(|e| format!("저장 실패: {e}"))
    })();
    if let Err(e) = built {
        fs::remove_dir_all(&tmp).ok();
        return Err(e);
    }
    meta.file = parent.join(&meta.id).join(HTML).to_string_lossy().into_owned();
    Ok(meta)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);

    impl std::ops::Deref for TempDir {
        type Target = Path;
        fn deref(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).ok();
        }
    }

    fn temp(tag: &str) -> TempDir {
        let dir = std::env::temp_dir().join(format!("canopy-diagrams-{tag}-{}-{}", std::process::id(), new_id()));
        fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }

    fn staged(html: &str) -> TempDir {
        let dir = temp("staged");
        fs::write(dir.join(HTML), html).unwrap();
        fs::create_dir_all(dir.join("work/.archify/x")).unwrap();
        fs::write(dir.join("work/.archify/x/candidate.json"), "{}").unwrap();
        fs::write(dir.join("result.json"), "{}").unwrap();
        dir
    }

    fn draft(title: &str) -> DiagramMeta {
        DiagramMeta {
            id: String::new(),
            repo_path: String::new(),
            title: title.into(),
            kind: "workflow".into(),
            request: "로그인 흐름".into(),
            base_ref: "origin/develop".into(),
            base_sha: "a".repeat(40),
            tool: "archify".into(),
            created_at: now_ms(),
            duration_ms: 1234,
            cost_usd: None,
            num_turns: None,
            input_tokens: None,
            output_tokens: None,
            file: String::new(),
        }
    }

    const PAGE: &str = "<!DOCTYPE html><html><head><title>t</title></head><body></body></html>";

    #[test]
    fn sha1_matches_known_vectors() {
        assert_eq!(sha1_hex(b""), "da39a3ee5e6b4b0d3255bfef95601890afd80709");
        assert_eq!(sha1_hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(
            sha1_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "84983e441c3bd26ebaae4aa1f95129e5e54670f1"
        );
        assert_eq!(repo_key("/Users/x/repo").len(), 12);
    }

    #[test]
    fn ids_sort_by_time_and_pass_their_own_check() {
        let a = new_id();
        std::thread::sleep(std::time::Duration::from_millis(2));
        let b = new_id();
        assert!(a < b);
        check_id(&a).unwrap();
        for bad in ["", "../x", "a/b", "A1", "-x", "a.b", "a b", &"a".repeat(65)] {
            assert!(check_id(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn saves_only_the_html_and_lists_newest_first() {
        let root = temp("root");
        let repo = "/Users/qa/work/alpha";
        let first = save(&root, repo, &staged(PAGE), draft("첫 번째")).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(2));
        let mut later = draft("두 번째\n줄바꿈");
        later.created_at += 10;
        let second = save(&root, repo, &staged(PAGE), later).unwrap();
        save(&root, "/Users/qa/work/beta", &staged(PAGE), draft("다른 레포")).unwrap();

        let dir = root.join(repo_key(repo)).join(&first.id);
        let mut names: Vec<_> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, ["diagram.html", "meta.json"]);
        assert_eq!(fs::read_to_string(dir.join(HTML)).unwrap(), PAGE);
        assert_eq!(first.file, dir.join(HTML).to_string_lossy());
        assert_eq!(second.title, "두 번째 줄바꿈");

        let mine = list(&root, Some(repo));
        assert_eq!(mine.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), [second.id.as_str(), first.id.as_str()]);
        assert_eq!(mine[1], first);
        assert_eq!(list(&root, None).len(), 3);
        assert!(list(&root, Some("/nowhere")).is_empty());
        assert!(list(&root.join("missing"), None).is_empty());
    }

    #[test]
    fn refuses_bad_html_and_leaves_nothing_behind() {
        let root = temp("root");
        assert!(save(&root, "/r", &staged("<html>no doctype"), draft("x")).is_err());
        assert!(save(&root, "/r", &staged(""), draft("x")).is_err());
        assert!(save(&root, "/r", &temp("empty"), draft("x")).is_err());
        let mut bad_tool = draft("x");
        bad_tool.tool = "sh".into();
        assert!(save(&root, "/r", &staged(PAGE), bad_tool).is_err());
        assert!(save(&root, "/r", &staged(PAGE), draft("   ")).is_err());
        let leftovers = fs::read_dir(root.join(repo_key("/r"))).map(|r| r.count()).unwrap_or(0);
        assert_eq!(leftovers, 0);
        assert!(save(&root, "/r", &staged(&format!("\u{feff}\n  <!doctype HTML>{PAGE}")), draft("x")).is_ok());
    }

    #[test]
    fn renames_deletes_and_finds_only_by_valid_id() {
        let root = temp("root");
        let m = save(&root, "/r", &staged(PAGE), draft("원래")).unwrap();
        let renamed = rename(&root, &m.id, "  새 이름  ").unwrap();
        assert_eq!(renamed.title, "새 이름");
        assert_eq!(get(&root, &m.id).unwrap().title, "새 이름");
        assert!(rename(&root, &m.id, " ").is_err());
        assert!(rename(&root, "../../etc", "x").is_err());
        assert!(html_path(&root, &m.id).unwrap().ends_with(format!("{}/diagram.html", m.id)));
        let parent = root.join(repo_key("/r"));
        assert!(fs::read_dir(&parent).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().contains(".tmp")));

        delete(&root, &m.id).unwrap();
        assert!(get(&root, &m.id).is_err());
        assert!(delete(&root, &m.id).is_err());
        assert_eq!(fs::read_dir(&parent).unwrap().count(), 0);
    }

    #[test]
    fn skips_folders_whose_meta_does_not_match() {
        let root = temp("root");
        let m = save(&root, "/r", &staged(PAGE), draft("x")).unwrap();
        let parent = root.join(repo_key("/r"));
        let copy = parent.join("0000000000-other");
        fs::create_dir(&copy).unwrap();
        fs::copy(parent.join(&m.id).join(HTML), copy.join(HTML)).unwrap();
        fs::copy(parent.join(&m.id).join(META), copy.join(META)).unwrap();
        fs::create_dir(parent.join("junk")).unwrap();
        fs::write(parent.join("junk").join(META), "not json").unwrap();
        assert_eq!(list(&root, None).iter().map(|d| d.id.clone()).collect::<Vec<_>>(), [m.id.clone()]);
        assert!(get(&root, "0000000000-other").is_err());
    }

    #[test]
    fn keeps_run_usage_and_still_reads_metas_written_before_it() {
        let root = temp("root");
        let mut d = draft("사용량");
        d.cost_usd = Some(0.84);
        d.num_turns = Some(38);
        d.input_tokens = Some(120_000);
        d.output_tokens = Some(9_000);
        let m = save(&root, "/r", &staged(PAGE), d).unwrap();
        let back = get(&root, &m.id).unwrap();
        assert_eq!((back.cost_usd, back.num_turns, back.input_tokens, back.output_tokens), (Some(0.84), Some(38), Some(120_000), Some(9_000)));

        // A meta.json from v0.8.0, before the usage fields existed.
        let old = save(&root, "/r", &staged(PAGE), draft("옛 메타")).unwrap();
        let dir = root.join(repo_key("/r")).join(&old.id);
        let written = fs::read_to_string(dir.join(META)).unwrap();
        assert!(!written.contains("costUsd"), "absent fields are not written as null");
        let legacy = format!(
            r#"{{"id":"{}","repoPath":"/r","title":"옛 메타","kind":"workflow","request":"r","baseRef":"origin/develop","baseSha":"{}","tool":"archify","createdAt":1,"durationMs":2,"file":""}}"#,
            old.id,
            "a".repeat(40)
        );
        fs::write(dir.join(META), legacy).unwrap();
        let read = get(&root, &old.id).unwrap();
        assert_eq!((read.cost_usd, read.num_turns), (None, None));
        assert_eq!(list(&root, Some("/r")).len(), 2);
    }
}
