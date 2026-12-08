use crate::diagrams::{self, DiagramMeta};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::http::{Method, Response, StatusCode, header};
use tauri::webview::{DownloadEvent, NewWindowResponse};
use tauri::{AppHandle, Manager, Runtime, Url, WebviewUrl, WebviewWindowBuilder};

pub const SCHEME: &str = "canopy-diagram";
const LABEL_PREFIX: &str = "diagram-";

// Archify pages are one self-contained file: inline scripts and styles, data: fonts and images, blob: for exports.
// Nothing may reach the network, and no other page may embed them.
pub const CSP: &str = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; \
font-src data:; media-src blob:; connect-src 'none'; worker-src 'none'; frame-src 'none'; object-src 'none'; \
base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const DOWNLOAD_EXTS: [&str; 5] = ["svg", "png", "webm", "jpg", "jpeg"];
// Exports come from a button press; a page that keeps saving files is not exporting, so each window gets a small budget.
const DOWNLOADS_PER_WINDOW: usize = 10;

pub fn label(id: &str) -> String {
    format!("{LABEL_PREFIX}{id}")
}

pub fn url(id: &str) -> Url {
    Url::parse(&format!("{SCHEME}://localhost/{id}/diagram.html")).expect("diagram ids are url-safe")
}

fn safe_segment(s: &str) -> bool {
    !s.is_empty() && !s.starts_with('.') && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// Maps `/<id>/<file>` to a file inside that diagram's folder, and only for the viewer window opened for that id,
/// so one diagram can never read another's folder, the store's meta.json, or anything outside the store.
pub fn resolve(root: &Path, webview_label: &str, uri_path: &str) -> Result<PathBuf, StatusCode> {
    let rest = uri_path.strip_prefix('/').ok_or(StatusCode::BAD_REQUEST)?;
    let (id, rel) = rest.split_once('/').unwrap_or((rest, ""));
    diagrams::check_id(id).map_err(|_| StatusCode::BAD_REQUEST)?;
    if webview_label != label(id) {
        return Err(StatusCode::FORBIDDEN);
    }
    let rel = if rel.is_empty() { "diagram.html" } else { rel };
    if !rel.split('/').all(safe_segment) || rel == "meta.json" {
        return Err(StatusCode::NOT_FOUND);
    }
    let html = diagrams::html_path(root, id).map_err(|_| StatusCode::NOT_FOUND)?;
    let dir = html.parent().ok_or(StatusCode::NOT_FOUND)?.canonicalize().map_err(|_| StatusCode::NOT_FOUND)?;
    let file = dir.join(rel).canonicalize().map_err(|_| StatusCode::NOT_FOUND)?;
    if !file.starts_with(&dir) || !file.is_file() {
        return Err(StatusCode::NOT_FOUND);
    }
    Ok(file)
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref() {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("css") => "text/css; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("json") => "application/json",
        Some("webm") => "video/webm",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn response(status: StatusCode, mime: &str, body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_SECURITY_POLICY, CSP)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::REFERRER_POLICY, "no-referrer")
        .body(body)
        .expect("static headers are valid")
}

pub fn refuse(status: StatusCode) -> Response<Vec<u8>> {
    response(status, "text/plain; charset=utf-8", Vec::new())
}

pub fn serve(root: &Path, webview_label: &str, method: &Method, uri_path: &str) -> Response<Vec<u8>> {
    if method != Method::GET && method != Method::HEAD {
        return refuse(StatusCode::METHOD_NOT_ALLOWED);
    }
    match resolve(root, webview_label, uri_path).and_then(|f| std::fs::read(&f).map(|b| (f, b)).map_err(|_| StatusCode::NOT_FOUND)) {
        Ok((file, bytes)) => {
            let body = if method == Method::HEAD { Vec::new() } else { bytes };
            response(StatusCode::OK, content_type(&file), body)
        }
        Err(status) => refuse(status),
    }
}

fn stays_in(id: &str, url: &Url) -> bool {
    url.scheme() == SCHEME && url.host_str() == Some("localhost") && url.path().starts_with(&format!("/{id}/"))
}

/// Archify's export buttons save blob: files; they land in Downloads under a cleaned, non-clobbering name.
fn download_target(dir: &Path, url: &Url, suggested: &Path) -> Option<PathBuf> {
    if url.scheme() != "blob" && url.scheme() != "data" {
        return None;
    }
    let name: String = suggested
        .file_name()?
        .to_string_lossy()
        .chars()
        .map(|c| if c.is_alphanumeric() || matches!(c, '-' | '_' | '.') { c } else { '_' })
        .collect();
    let name = name.trim_start_matches('.');
    let (stem, ext) = name.rsplit_once('.')?;
    let ext = ext.to_ascii_lowercase();
    if stem.is_empty() || !DOWNLOAD_EXTS.contains(&ext.as_str()) {
        return None;
    }
    (0..100)
        .map(|n| dir.join(if n == 0 { format!("{stem}.{ext}") } else { format!("{stem}-{n}.{ext}") }))
        .find(|p| !p.exists())
}

pub(crate) fn window_title(meta: &DiagramMeta) -> String {
    let repo = Path::new(&meta.repo_path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if repo.is_empty() { meta.title.clone() } else { format!("{repo} — {}", meta.title) }
}

/// Opens the diagram in its own window, or brings the one already open to the front.
pub fn open<R: Runtime>(app: &AppHandle<R>, meta: &DiagramMeta) -> Result<(), String> {
    let label = label(&meta.id);
    if let Some(w) = app.get_webview_window(&label) {
        w.unminimize().ok();
        w.show().ok();
        return w.set_focus().map_err(|e| e.to_string());
    }
    let id = meta.id.clone();
    let downloads = app.path().download_dir().ok();
    let saved = AtomicUsize::new(0);
    WebviewWindowBuilder::new(app, &label, WebviewUrl::CustomProtocol(url(&meta.id)))
        .title(window_title(meta))
        .inner_size(1200.0, 800.0)
        .min_inner_size(480.0, 320.0)
        .on_navigation(move |u| stays_in(&id, u))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(move |_, event| match event {
            DownloadEvent::Requested { url, destination } => {
                if saved.load(Ordering::Relaxed) >= DOWNLOADS_PER_WINDOW {
                    return false;
                }
                match downloads.as_deref().and_then(|d| download_target(d, &url, destination)) {
                    Some(target) => {
                        saved.fetch_add(1, Ordering::Relaxed);
                        *destination = target;
                        true
                    }
                    None => false,
                }
            }
            _ => true,
        })
        .disable_drag_drop_handler()
        .build()
        .map(|_| ())
        .map_err(|e| format!("다이어그램 창을 열지 못했습니다: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempDir(PathBuf);

    impl Drop for TempDir {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.0).ok();
        }
    }

    const PAGE: &str = "<!DOCTYPE html><html><body>diagram</body></html>";

    fn store() -> (TempDir, String, String) {
        let root = std::env::temp_dir().join(format!("canopy-viewer-{}-{}", std::process::id(), diagrams::new_id()));
        fs::create_dir_all(&root).unwrap();
        let staged = root.join("staged");
        fs::create_dir_all(&staged).unwrap();
        fs::write(staged.join("diagram.html"), PAGE).unwrap();
        let draft = |title: &str| DiagramMeta {
            id: String::new(),
            repo_path: String::new(),
            title: title.into(),
            kind: "workflow".into(),
            request: "r".into(),
            base_ref: "origin/main".into(),
            base_sha: "a".repeat(40),
            tool: "archify".into(),
            created_at: 1,
            duration_ms: 1,
            cost_usd: None,
            num_turns: None,
            input_tokens: None,
            output_tokens: None,
            file: String::new(),
        };
        let store = root.join("diagrams");
        let a = diagrams::save(&store, "/Users/qa/alpha", &staged, draft("a")).unwrap();
        let b = diagrams::save(&store, "/Users/qa/beta", &staged, draft("b")).unwrap();
        fs::write(store.join("secret.txt"), "no").unwrap();
        (TempDir(root), a.id, b.id)
    }

    #[test]
    fn serves_only_the_open_diagram_from_its_own_window() {
        let (tmp, a, b) = store();
        let root = tmp.0.join("diagrams");
        let la = label(&a);
        let ok = resolve(&root, &la, &format!("/{a}/diagram.html")).unwrap();
        assert!(ok.ends_with(format!("{a}/diagram.html")));
        assert_eq!(resolve(&root, &la, &format!("/{a}/")).unwrap(), ok);
        assert_eq!(resolve(&root, &la, &format!("/{a}")).unwrap(), ok);

        assert_eq!(resolve(&root, "main", &format!("/{a}/diagram.html")), Err(StatusCode::FORBIDDEN));
        assert_eq!(resolve(&root, &la, &format!("/{b}/diagram.html")), Err(StatusCode::FORBIDDEN));
        assert_eq!(resolve(&root, &la, &format!("/{a}/meta.json")), Err(StatusCode::NOT_FOUND));
        assert_eq!(resolve(&root, &la, &format!("/{a}/nope.html")), Err(StatusCode::NOT_FOUND));
    }

    #[test]
    fn refuses_traversal_and_odd_paths() {
        let (tmp, a, b) = store();
        let root = tmp.0.join("diagrams");
        let la = label(&a);
        for path in [
            format!("/{a}/../{b}/diagram.html"),
            format!("/{a}/../../secret.txt"),
            format!("/{a}/%2e%2e/secret.txt"),
            format!("/{a}/..%2fsecret.txt"),
            format!("/{a}//diagram.html"),
            format!("/{a}/.hidden"),
            format!("/{a}/sub/../diagram.html"),
            format!("/{a}/diagram.html\0"),
            format!("/{a}/C:\\x"),
            "/../secret.txt".to_string(),
            "/..".to_string(),
            "/".to_string(),
            "".to_string(),
            "diagram.html".to_string(),
            "/%2e%2e/secret.txt".to_string(),
            "/ABC/diagram.html".to_string(),
        ] {
            assert!(resolve(&root, &la, &path).is_err(), "{path:?}");
            assert!(resolve(&root, "diagram-..", &path).is_err(), "{path:?}");
        }
    }

    #[test]
    fn a_symlink_out_of_the_folder_is_not_followed() {
        let (tmp, a, _) = store();
        let root = tmp.0.join("diagrams");
        let dir = diagrams::html_path(&root, &a).unwrap().parent().unwrap().to_path_buf();
        std::os::unix::fs::symlink(root.join("secret.txt"), dir.join("leak.txt")).unwrap();
        assert_eq!(resolve(&root, &label(&a), &format!("/{a}/leak.txt")), Err(StatusCode::NOT_FOUND));
    }

    #[test]
    fn every_response_carries_the_locked_down_csp() {
        let (tmp, a, b) = store();
        let root = tmp.0.join("diagrams");
        let la = label(&a);
        let ok = serve(&root, &la, &Method::GET, &format!("/{a}/diagram.html"));
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(ok.body(), PAGE.as_bytes());
        assert_eq!(ok.headers()[header::CONTENT_TYPE], "text/html; charset=utf-8");
        assert_eq!(ok.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        let head = serve(&root, &la, &Method::HEAD, &format!("/{a}/diagram.html"));
        assert_eq!(head.status(), StatusCode::OK);
        assert!(head.body().is_empty());
        let denied = serve(&root, &la, &Method::GET, &format!("/{b}/diagram.html"));
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
        assert!(denied.body().is_empty());
        assert_eq!(serve(&root, &la, &Method::POST, &format!("/{a}/diagram.html")).status(), StatusCode::METHOD_NOT_ALLOWED);
        for r in [ok, head, denied] {
            let csp = r.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
            for d in ["default-src 'none'", "connect-src 'none'", "frame-ancestors 'none'", "form-action 'none'", "base-uri 'none'"] {
                assert!(csp.contains(d), "{d}");
            }
            assert!(!csp.contains("unsafe-eval") && !csp.contains("http") && !csp.contains("'self'"));
        }
    }

    #[test]
    fn navigation_stays_inside_the_diagram() {
        let id = "0123456789a-deadbeef";
        assert!(stays_in(id, &url(id)));
        assert!(stays_in(id, &Url::parse(&format!("{SCHEME}://localhost/{id}/diagram.html?theme=dark#n1")).unwrap()));
        for bad in [
            "https://github.com/tt-a1i/archify".to_string(),
            "mailto:x@example.com".to_string(),
            "tauri://localhost/index.html".to_string(),
            format!("{SCHEME}://localhost/other/diagram.html"),
            format!("{SCHEME}://evil/{id}/diagram.html"),
            format!("{SCHEME}://localhost/{id}x/diagram.html"),
        ] {
            assert!(!stays_in(id, &Url::parse(&bad).unwrap()), "{bad}");
        }
    }

    #[test]
    fn downloads_only_exports_with_clean_unique_names() {
        let dir = std::env::temp_dir().join(format!("canopy-dl-{}-{}", std::process::id(), diagrams::new_id()));
        fs::create_dir_all(&dir).unwrap();
        let _g = TempDir(dir.clone());
        let blob = Url::parse("blob:canopy-diagram://localhost/1234").unwrap();
        let got = download_target(&dir, &blob, Path::new("/x/로그인 흐름.PNG")).unwrap();
        assert_eq!(got, dir.join("로그인_흐름.png"));
        fs::write(&got, "x").unwrap();
        assert_eq!(download_target(&dir, &blob, Path::new("로그인 흐름.png")).unwrap(), dir.join("로그인_흐름-1.png"));
        assert_eq!(download_target(&dir, &blob, Path::new("../../.zshrc.svg")).unwrap(), dir.join("zshrc.svg"));
        assert!(download_target(&dir, &blob, Path::new("run.command")).is_none());
        assert!(download_target(&dir, &blob, Path::new("x.html")).is_none());
        assert!(download_target(&dir, &blob, Path::new(".png")).is_none());
        assert!(download_target(&dir, &Url::parse("https://example.com/a.png").unwrap(), Path::new("a.png")).is_none());
    }

    #[test]
    fn titles_lead_with_the_repo_name() {
        let mut m = DiagramMeta {
            id: "x".into(),
            repo_path: "/Users/qa/work/alpha".into(),
            title: "로그인 흐름".into(),
            kind: String::new(),
            request: String::new(),
            base_ref: String::new(),
            base_sha: String::new(),
            tool: String::new(),
            created_at: 0,
            duration_ms: 0,
            cost_usd: None,
            num_turns: None,
            input_tokens: None,
            output_tokens: None,
            file: String::new(),
        };
        assert_eq!(window_title(&m), "alpha — 로그인 흐름");
        m.repo_path = "/".into();
        assert_eq!(window_title(&m), "로그인 흐름");
    }
}
