// Integration test so the stand-in commands below do not collide with the app's own exported command macros.
include!("../src/commands.rs");

const SCHEME: &str = "canopy-diagram";
use tauri::ipc::{CallbackFn, InvokeBody};
use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder};
use tauri::webview::InvokeRequest;
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};

mod fake {
    #[tauri::command]
    pub fn git_identity() -> &'static str {
        "ok"
    }

    #[tauri::command]
    pub fn terminal_open() -> &'static str {
        "ok"
    }
}

fn call(window: &tauri::WebviewWindow<tauri::test::MockRuntime>, cmd: &str, url: &str) -> Result<String, serde_json::Value> {
    get_ipc_response(
        window,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: Url::parse(url).unwrap(),
            body: InvokeBody::default(),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .map(|b| b.deserialize::<serde_json::Value>().unwrap().to_string())
}

// Uses the app's real generated context, so this is the ACL the shipped app resolves.
#[test]
fn only_the_main_window_reaches_app_commands() {
    assert!(include_str!("../src/viewer.rs").contains(&format!("pub const SCHEME: &str = \"{SCHEME}\";")));
    let app = mock_builder()
        .register_asynchronous_uri_scheme_protocol(SCHEME, |_, _, responder| {
            responder.respond(tauri::http::Response::builder().status(404).body(Vec::new()).unwrap())
        })
        .invoke_handler(tauri::generate_handler![fake::git_identity, fake::terminal_open])
        .build(tauri::generate_context!(test = true))
        .unwrap();
    let main = WebviewWindowBuilder::new(&app, "main", Default::default()).build().unwrap();
    let id = "0123456789a-deadbeef";
    let diagram = Url::parse(&format!("{SCHEME}://localhost/{id}/diagram.html")).unwrap();
    let viewer_window = WebviewWindowBuilder::new(&app, &format!("diagram-{id}"), WebviewUrl::CustomProtocol(diagram.clone())).build().unwrap();

    assert_eq!(call(&main, "git_identity", "tauri://localhost").unwrap(), "\"ok\"");
    assert_eq!(call(&main, "terminal_open", "tauri://localhost").unwrap(), "\"ok\"");
    for cmd in ["git_identity", "terminal_open", "plugin:event|listen", "plugin:opener|open_url", "plugin:webview|set_webview_zoom"] {
        assert!(call(&viewer_window, cmd, diagram.as_str()).is_err(), "{cmd}");
    }
}

#[test]
fn every_registered_command_is_in_the_manifest() {
    let src = include_str!("../src/lib.rs");
    let start = src.find("generate_handler![\n").unwrap();
    let list = &src[start..start + src[start..].find(']').unwrap()];
    let handled: Vec<&str> = list.trim_start_matches("generate_handler![").split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
    assert!(handled.len() > 20);
    for cmd in handled {
        assert!(APP_COMMANDS.contains(&cmd), "{cmd} is missing from src/commands.rs");
    }
}

#[test]
fn the_main_capability_allows_every_manifest_command_and_binds_only_main() {
    let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
    assert_eq!(cap["windows"], serde_json::json!(["main"]));
    assert!(cap.get("webviews").is_none() && cap.get("remote").is_none());
    let perms: Vec<&str> = cap["permissions"].as_array().unwrap().iter().filter_map(|p| p.as_str()).collect();
    for cmd in APP_COMMANDS {
        let want = format!("allow-{}", cmd.replace('_', "-"));
        assert!(perms.contains(&want.as_str()), "{want}");
    }
    let caps = std::fs::read_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/capabilities"))
        .unwrap()
        .filter_map(|e| e.ok())
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .count();
    assert_eq!(caps, 1, "a second capability file could grant the viewer windows commands");
}

