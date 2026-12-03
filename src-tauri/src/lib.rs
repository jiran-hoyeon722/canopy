mod git;

use git::{FileChange, RepoInfo, RepoLog};

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn scan_repos(root: String, depth: Option<u8>) -> Result<Vec<RepoInfo>, String> {
    blocking(move || git::scan(&root, depth.unwrap_or(2))).await
}

#[tauri::command]
async fn repo_log(path: String, limit: Option<u32>) -> Result<RepoLog, String> {
    blocking(move || git::log(&path, limit.unwrap_or(200))).await
}

#[tauri::command]
async fn commit_diff(path: String, sha: String, compare_to: Option<String>) -> Result<Vec<FileChange>, String> {
    blocking(move || git::diff(&path, &sha, compare_to.as_deref())).await
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![scan_repos, repo_log, commit_diff])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
