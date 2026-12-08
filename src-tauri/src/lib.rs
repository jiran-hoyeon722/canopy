mod claude;
mod diagrams;
mod editor_theme;
mod git;
mod runner;
mod terminal;
mod update;
mod usage;
mod viewer;
mod watch;

use diagrams::DiagramMeta;
use runner::{DiagramEvent, JobEvent, JobInfo, Runner};
use editor_theme::EditorTheme;
use git::{DiffSides, FileChange, Identity, InstalledApps, RepoFingerprint, RepoInfo, RepoLog};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use terminal::{Spawn, TermEvent, Terminals};
use update::UpdateInfo;
use watch::RepoWatcher;

// Defense in depth behind the capability: commands that run programs or change files answer only the main window.
fn main_only(window: &tauri::Window) -> Result<(), String> {
    if window.label() == "main" { Ok(()) } else { Err("이 창에서는 쓸 수 없는 명령입니다".into()) }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_repos(root: String, depth: Option<u8>) -> Result<Vec<RepoInfo>, String> {
    blocking(move || git::scan(&root, depth.unwrap_or(2))).await
}

#[tauri::command]
async fn repo_log(path: String, limit: Option<u32>, filter: Option<String>) -> Result<RepoLog, String> {
    blocking(move || git::log(&path, limit.unwrap_or(200), filter.as_deref())).await
}

#[tauri::command]
async fn open_in(path: String, target: String, app: Option<String>, window: tauri::Window) -> Result<(), String> {
    main_only(&window)?;
    blocking(move || git::open_in(&path, &target, app.as_deref())).await
}

#[tauri::command]
async fn installed_apps() -> Result<InstalledApps, String> {
    blocking(|| Ok(git::installed_apps())).await
}

#[tauri::command]
async fn commit_diff(path: String, sha: String, compare_to: Option<String>) -> Result<Vec<FileChange>, String> {
    blocking(move || git::diff(&path, &sha, compare_to.as_deref())).await
}

#[tauri::command]
async fn diff_sides(path: String, sha: String, compare_to: Option<String>, file: String, old_file: Option<String>) -> Result<DiffSides, String> {
    blocking(move || git::diff_sides(&path, &sha, compare_to.as_deref(), &file, old_file.as_deref())).await
}

// Read-only: the editor's settings.json and theme files, never anything outside its known folders.
#[tauri::command]
async fn editor_theme(app: String, dark: bool) -> Result<EditorTheme, String> {
    blocking(move || editor_theme::resolve_for(&app, dark)).await
}

#[tauri::command]
async fn fetch_repo(path: String) -> Result<bool, String> {
    blocking(move || git::fetch(&path)).await
}

#[tauri::command]
async fn repo_status(path: String) -> Result<u32, String> {
    blocking(move || git::status_count(&path)).await
}

#[tauri::command]
async fn repo_fingerprint(path: String) -> Result<RepoFingerprint, String> {
    blocking(move || git::fingerprint(&path)).await
}

#[tauri::command]
async fn git_identity() -> Result<Identity, String> {
    blocking(|| Ok(git::identity())).await
}

// Async so the rev-parse calls and recursive watch setup run off the main thread instead of freezing the webview.
#[tauri::command]
async fn watch_repos(paths: Vec<String>, app: AppHandle) -> Result<Option<Vec<String>>, String> {
    blocking(move || Ok(app.state::<RepoWatcher>().set(&paths))).await
}

// Takes no input from the webview: the URL is fixed and only the app's own version is compared.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<UpdateInfo, String> {
    let current = app.package_info().version.to_string();
    blocking(move || update::check(&current)).await
}

// Read-only: runs `claude --version` and `claude auth status` (local, no tokens) and looks for the skill files.
#[tauri::command]
async fn claude_status(force: bool) -> Result<claude::ClaudeStatus, String> {
    blocking(move || Ok(claude::status(force))).await
}

// The account `claude auth status` reports, from the status check's own run (cached with it). Kept in memory only.
#[tauri::command]
async fn claude_account(force: bool, window: tauri::Window) -> Result<Option<claude::Account>, String> {
    main_only(&window)?;
    blocking(move || Ok(claude::account(force))).await
}

fn usage_file(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join(usage::FILE)).map_err(|e| e.to_string())
}

// The limits the last claude run reported; null until one has.
#[tauri::command]
async fn claude_usage(app: AppHandle) -> Result<Option<usage::Snapshot>, String> {
    let file = usage_file(&app)?;
    blocking(move || Ok(usage::load(&file))).await
}

// Spends a little of the account's usage (one tiny haiku call), so it runs only when the user asks.
#[tauri::command]
async fn claude_usage_probe(window: tauri::Window, app: AppHandle) -> Result<usage::Snapshot, String> {
    main_only(&window)?;
    let file = usage_file(&app)?;
    let cwd = usage::probe_dir(&app.path().app_cache_dir().map_err(|e| e.to_string())?);
    blocking(move || {
        let status = claude::status(false);
        if status.login == "missing" {
            return Err("Claude Code 로그인이 필요합니다".into());
        }
        let bin = claude::claude_bin().ok_or("Claude Code가 설치되어 있지 않습니다")?;
        let snap = usage::probe(claude::command(&bin), &cwd, usage::PROBE_TIMEOUT, diagrams::now_ms);
        if let Err(e) = &snap {
            if e.contains("로그인") {
                claude::mark_logged_out();
            }
        }
        let snap = snap?;
        usage::store(&file, &snap).ok();
        Ok(snap)
    })
    .await
}

/// What a terminal tab starts claude for: plain (to log in), or to keep working on a saved diagram.
#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum ClaudeLaunch {
    Login,
    Refine { id: String },
}

// The refine prompt is built here from the stored meta, so the webview only names a diagram id.
fn claude_args(root: &std::path::Path, launch: ClaudeLaunch) -> Result<Vec<String>, String> {
    let ClaudeLaunch::Refine { id } = launch else { return Ok(vec![]) };
    let meta = diagrams::get(root, &id)?;
    let dir = std::path::Path::new(&meta.file).parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
    let sha: String = meta.base_sha.chars().take(7).collect();
    let prompt = format!(
        "Canopy에 저장한 다이어그램을 다듬으려고 합니다.\n파일: {}\n제목: {}\n처음 요청: {}\n기준 코드: {} ({})\n\n먼저 이 HTML 파일을 읽고, 무엇을 바꾸고 싶은지 저에게 물어봐 주세요. 고칠 때는 이 HTML 파일만 수정하고 저장소의 파일은 바꾸지 마세요.",
        meta.file, meta.title, meta.request, meta.base_ref, sha
    );
    Ok(vec!["--add-dir".into(), dir, prompt])
}

// Sessions are keyed to the window that opened them, so one window cannot drive another's shell.
#[tauri::command]
async fn terminal_open(
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    on_event: Channel<TermEvent>,
    claude: Option<ClaudeLaunch>,
    window: tauri::Window,
    app: AppHandle,
) -> Result<String, String> {
    main_only(&window)?;
    let owner = window.label().to_string();
    let root = diagrams_root(&app)?;
    blocking(move || {
        let spawn = match claude {
            None => Spawn::login_shell(),
            Some(launch) => Spawn::claude_in(Spawn::login_shell().program, claude::claude_bin().as_deref(), claude_args(&root, launch)?),
        };
        app.state::<Terminals>().open(spawn, cwd.as_deref(), cols, rows, &owner, move |e| {
            on_event.send(e).ok();
        })
    })
    .await
}

#[tauri::command]
fn terminal_write(id: String, data: String, window: tauri::Window, app: AppHandle) -> Result<(), String> {
    app.state::<Terminals>().write(&id, window.label(), &data)
}

#[tauri::command]
fn terminal_resize(id: String, cols: u16, rows: u16, window: tauri::Window, app: AppHandle) -> Result<(), String> {
    app.state::<Terminals>().resize(&id, window.label(), cols, rows)
}

#[tauri::command]
fn terminal_ack(id: String, count: usize, window: tauri::Window, app: AppHandle) -> Result<(), String> {
    app.state::<Terminals>().ack(&id, window.label(), count)
}

#[tauri::command]
async fn terminal_close(id: String, window: tauri::Window, app: AppHandle) -> Result<(), String> {
    let owner = window.label().to_string();
    blocking(move || app.state::<Terminals>().close(&id, &owner)).await
}

fn diagrams_root(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("diagrams")).map_err(|e| e.to_string())
}

#[tauri::command]
async fn diagram_list(repo_path: Option<String>, app: AppHandle) -> Result<Vec<DiagramMeta>, String> {
    let root = diagrams_root(&app)?;
    blocking(move || Ok(diagrams::list(&root, repo_path.as_deref()))).await
}

#[tauri::command]
async fn diagram_staleness(repo_path: String, base_ref: String, base_sha: String) -> Result<Option<u32>, String> {
    blocking(move || Ok(git::commits_since(&repo_path, &base_sha, &base_ref))).await
}

#[tauri::command]
async fn diagram_rename(id: String, title: String, window: tauri::Window, app: AppHandle) -> Result<DiagramMeta, String> {
    main_only(&window)?;
    let root = diagrams_root(&app)?;
    let meta = blocking(move || diagrams::rename(&root, &id, &title)).await?;
    if let Some(w) = app.get_webview_window(&viewer::label(&meta.id)) {
        w.set_title(&viewer::window_title(&meta)).ok();
    }
    Ok(meta)
}

#[tauri::command]
async fn diagram_delete(id: String, window: tauri::Window, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    let root = diagrams_root(&app)?;
    let label = viewer::label(&id);
    blocking(move || diagrams::delete(&root, &id)).await?;
    if let Some(w) = app.get_webview_window(&label) {
        w.close().ok();
    }
    Ok(())
}

#[tauri::command]
async fn diagram_reveal(id: String, window: tauri::Window, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    let root = diagrams_root(&app)?;
    blocking(move || diagrams::reveal(&root, &id)).await
}

// The viewer window has no capability, so the page inside it cannot call back into the app.
#[tauri::command]
async fn diagram_open(id: String, window: tauri::Window, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    let root = diagrams_root(&app)?;
    let meta = blocking(move || diagrams::get(&root, &id)).await?;
    viewer::open(&app, &meta)
}

#[tauri::command]
fn diagram_create(
    repo_path: String,
    request: String,
    kind: String,
    base_ref: String,
    on_event: Channel<DiagramEvent>,
    window: tauri::Window,
    app: AppHandle,
) -> Result<String, String> {
    main_only(&window)?;
    let req = runner::Request { repo_path, request, kind, base_ref };
    app.state::<Runner>().create(req, Box::new(move |e| {
        on_event.send(e.clone()).ok();
    }))
}

#[tauri::command]
fn diagram_cancel(job_id: String, window: tauri::Window, app: AppHandle) -> Result<(), String> {
    main_only(&window)?;
    app.state::<Runner>().cancel(&job_id)
}

#[tauri::command]
fn diagram_jobs(app: AppHandle) -> Vec<JobInfo> {
    app.state::<Runner>().jobs()
}

fn runner_config(app: &AppHandle) -> Result<runner::Config, String> {
    let store = diagrams_root(app)?;
    // Not under app_data_dir: "Application Support" has a space, and this path goes into permission rules and
    // the shell commands claude runs.
    let tmp = std::env::temp_dir();
    let staging = tmp.canonicalize().unwrap_or(tmp).join("canopy-diagram");
    let handle = app.clone();
    let usage_at = usage_file(app)?;
    Ok(runner::Config {
        staging,
        store,
        timeout: runner::TIMEOUT,
        grace: runner::GRACE,
        launch: Box::new(|| {
            let status = claude::status(false);
            if status.login == "missing" {
                return Err((runner::Reason::Auth, "Claude Code 로그인이 필요합니다".into()));
            }
            let bin = claude::claude_bin().filter(|_| status.ready).ok_or((runner::Reason::Error, "Claude Code 연동이 준비되지 않았습니다".to_string()))?;
            Ok(runner::Launch { cmd: claude::command(&bin), skills: claude::skills_dir(), home: claude::home_dir(), oc_diagram: status.skills.oc_diagram })
        }),
        resolve: Box::new(|repo, name| git::resolve_commit(repo, name)),
        broadcast: Box::new(move |job_id, event| {
            handle.emit_to("main", "diagram-job", JobEvent { job_id, event }).ok();
        }),
        on_auth_failure: Box::new(claude::mark_logged_out),
        on_usage: Box::new(move |snap| {
            usage::store(&usage_at, snap).ok();
        }),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol(viewer::SCHEME, |ctx, request, responder| {
            let root = diagrams_root(ctx.app_handle());
            let label = ctx.webview_label().to_string();
            std::thread::spawn(move || {
                let response = match root {
                    Ok(root) => viewer::serve(&root, &label, request.method(), request.uri().path()),
                    Err(_) => viewer::refuse(tauri::http::StatusCode::NOT_FOUND),
                };
                responder.respond(response);
            });
        })
        .setup(|app| {
            std::thread::spawn(git::resolve_git);
            let handle = app.handle().clone();
            let watcher = RepoWatcher::new(move |changes| {
                if !changes.refs.is_empty() {
                    handle.emit("repo-changed", changes.refs).ok();
                }
                if !changes.remote.is_empty() {
                    handle.emit("repo-remote-changed", changes.remote).ok();
                }
                if !changes.status.is_empty() {
                    handle.emit("repo-status-changed", changes.status).ok();
                }
            })?;
            app.manage(watcher);
            app.manage(Terminals::new());
            app.manage(Runner::new(runner_config(app.handle())?));
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                window.state::<Terminals>().close_owned_by(window.label());
            }
        })
        .invoke_handler(tauri::generate_handler![
            scan_repos, repo_log, commit_diff, diff_sides, editor_theme, fetch_repo, repo_status, repo_fingerprint, watch_repos, git_identity, open_in, installed_apps, check_update, claude_status, claude_account, claude_usage, claude_usage_probe,
            terminal_open, terminal_write, terminal_resize, terminal_ack, terminal_close,
            diagram_list, diagram_staleness, diagram_rename, diagram_delete, diagram_reveal, diagram_open, diagram_create, diagram_cancel, diagram_jobs
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<Terminals>().close_all();
                app.state::<Runner>().shutdown();
            }
        });
}

#[cfg(test)]
mod e2e {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use std::sync::{Arc, Mutex};

    // A real claude run (uses the logged-in account's quota): the same runner and launch checks the app uses.
    // CANOPY_E2E_REPO=<git repo> CANOPY_E2E_STORE=<dir> [CANOPY_E2E_STREAM=<jsonl>] cargo test e2e -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_claude_diagram() {
        let repo = std::env::var("CANOPY_E2E_REPO").expect("CANOPY_E2E_REPO");
        let store = std::path::PathBuf::from(std::env::var("CANOPY_E2E_STORE").expect("CANOPY_E2E_STORE"));
        let stream = std::env::var("CANOPY_E2E_STREAM").ok();
        let status = claude::status(true);
        assert!(status.ready, "Claude Code is not ready");
        let tmp = std::env::temp_dir();
        let staging = tmp.canonicalize().unwrap_or(tmp).join("canopy-diagram-e2e");
        let runner = Runner::new(runner::Config {
            staging,
            store,
            timeout: runner::TIMEOUT,
            grace: runner::GRACE,
            launch: Box::new(move || {
                let status = claude::status(false);
                let real = claude::claude_bin().filter(|_| status.ready).ok_or((runner::Reason::Error, "not ready".to_string()))?;
                // Optionally keep the raw stream for diagnosis, through a pipe that preserves claude's exit status.
                let bin = match &stream {
                    Some(log) => {
                        let w = std::env::temp_dir().join("canopy-e2e-tee.sh");
                        std::fs::write(&w, format!("#!/bin/bash\nset -o pipefail\n'{}' \"$@\" | tee '{log}'\n", real.display())).unwrap();
                        std::fs::set_permissions(&w, std::fs::Permissions::from_mode(0o755)).unwrap();
                        w
                    }
                    None => real,
                };
                Ok(runner::Launch { cmd: claude::command(&bin), skills: claude::skills_dir(), home: claude::home_dir(), oc_diagram: status.skills.oc_diagram })
            }),
            resolve: Box::new(|repo, name| git::resolve_commit(repo, name)),
            broadcast: Box::new(|_, _| {}),
            on_auth_failure: Box::new(claude::mark_logged_out),
            on_usage: Box::new(|_| {}),
        });
        let events: Arc<Mutex<Vec<DiagramEvent>>> = Arc::default();
        let sink = events.clone();
        let started = std::time::Instant::now();
        let req = runner::Request { repo_path: repo, request: "로그인부터 첫 화면까지 흐름".into(), kind: "workflow".into(), base_ref: "origin/develop".into() };
        runner.create(req, Box::new(move |e| {
            eprintln!("[{:>4}s] {}", started.elapsed().as_secs(), serde_json::to_string(e).unwrap());
            sink.lock().unwrap().push(e.clone());
        })).unwrap();
        let end = loop {
            std::thread::sleep(std::time::Duration::from_millis(500));
            let ev = events.lock().unwrap();
            if let Some(e @ (DiagramEvent::Done { .. } | DiagramEvent::Failed { .. })) = ev.last() {
                break e.clone();
            }
        };
        let stages: Vec<_> = events.lock().unwrap().iter().filter_map(|e| if let DiagramEvent::Stage { stage } = e { Some(*stage) } else { None }).collect();
        eprintln!("stages {stages:?}, wall {}s", started.elapsed().as_secs());
        assert!(stages.windows(2).all(|w| w[0] < w[1]), "stages out of order: {stages:?}");
        let DiagramEvent::Done { meta } = end else { panic!("failed: {end:?}") };
        assert_eq!(stages, [runner::Stage::Prepare, runner::Stage::Read, runner::Stage::Draw, runner::Stage::Verify]);
        assert!(meta.duration_ms > 0);
        eprintln!("meta {}", serde_json::to_string_pretty(&meta).unwrap());
    }
}
