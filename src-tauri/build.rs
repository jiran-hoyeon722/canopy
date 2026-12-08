include!("src/commands.rs");

fn main() {
    println!("cargo:rerun-if-changed=src/commands.rs");
    // Without an app manifest Tauri lets any page on a local origin call app commands, and the diagram viewer's
    // custom scheme counts as local. With it, only windows whose capability allows a command can call it.
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)))
        .expect("failed to run tauri-build");
}
