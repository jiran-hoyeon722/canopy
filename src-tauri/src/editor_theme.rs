use serde::Serialize;
use serde_json::{Map, Value};
use std::fs;
use std::path::{Component, Path, PathBuf};

const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_INCLUDE_DEPTH: usize = 8;
// What VS Code uses when `workbench.colorTheme` is unset: "Dark 2026" from 1.10x on, "Default Dark Modern" before it.
const DEFAULT_THEMES: [&str; 2] = ["Dark 2026", "Default Dark Modern"];
// Settings written by older versions keep the old ids; VS Code maps them to the renamed built-in themes.
const LEGACY_IDS: [(&str, &str); 8] = [
    ("Default Dark Modern", "Dark Modern"),
    ("Default Light Modern", "Light Modern"),
    ("Default Dark+", "Dark+"),
    ("Default Light+", "Light+"),
    ("Experimental Dark", "Dark 2026"),
    ("VS Code Dark", "Dark 2026"),
    ("Experimental Light", "Light 2026"),
    ("VS Code Light", "Light 2026"),
];

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct EditorTheme {
    pub app: String,
    pub installed: bool,
    pub setting: Option<String>,
    pub label: Option<String>,
    pub theme: Option<Value>,
    pub problem: Option<String>,
    pub font_family: Option<String>,
    pub font_size: Option<f64>,
    pub font_ligatures: Value,
}

/// Where one editor keeps its files. Every read goes through `Roots`, so nothing outside these folders is opened.
pub struct EditorDirs {
    pub settings: PathBuf,
    // The app's own bundled extensions first, then other bundles to borrow built-in themes from.
    pub bundles: Vec<PathBuf>,
    pub own_bundles: usize,
    pub extensions: PathBuf,
}

pub fn editor_dirs(app: &str, home: &Path) -> Result<EditorDirs, String> {
    let (support, ext) = match app {
        "code" => ("Code", ".vscode"),
        "cursor" => ("Cursor", ".cursor"),
        _ => return Err(format!("알 수 없는 에디터: {app}")),
    };
    let code_bundles = || -> Vec<PathBuf> {
        if cfg!(target_os = "macos") {
            vec![
                PathBuf::from("/Applications/Visual Studio Code.app/Contents/Resources/app/extensions"),
                home.join("Applications/Visual Studio Code.app/Contents/Resources/app/extensions"),
            ]
        } else {
            vec![PathBuf::from("/usr/share/code/resources/app/extensions"), PathBuf::from("/opt/visual-studio-code/resources/app/extensions")]
        }
    };
    let settings_dir = if cfg!(target_os = "macos") { home.join("Library/Application Support").join(support) } else { home.join(".config").join(support) };
    let mut bundles = if app == "code" {
        code_bundles()
    } else if cfg!(target_os = "macos") {
        vec![
            PathBuf::from("/Applications/Cursor.app/Contents/Resources/app/extensions"),
            home.join("Applications/Cursor.app/Contents/Resources/app/extensions"),
        ]
    } else {
        vec![PathBuf::from("/usr/share/cursor/resources/app/extensions"), PathBuf::from("/opt/Cursor/resources/app/extensions")]
    };
    let own_bundles = bundles.len();
    // Cursor ships VS Code's built-in themes; with Cursor.app gone its settings can still name them.
    if app == "cursor" {
        bundles.extend(code_bundles());
    }
    Ok(EditorDirs { settings: settings_dir.join("User/settings.json"), bundles, own_bundles, extensions: home.join(ext).join("extensions") })
}

/// The folders theme files may be read from: the extension folders only, never the rest of the editor's User folder.
/// Paths are canonicalized first, so `..` and symlinks cannot leave them.
pub struct Roots(Vec<PathBuf>);

impl Roots {
    pub fn new(dirs: &EditorDirs) -> Roots {
        let mut all = vec![dirs.extensions.clone()];
        all.extend(dirs.bundles.iter().cloned());
        Roots(all.into_iter().filter_map(|p| p.canonicalize().ok()).collect())
    }

    pub fn check(&self, path: &Path) -> Result<PathBuf, String> {
        let real = path.canonicalize().map_err(|_| format!("파일이 없습니다: {}", path.display()))?;
        if !self.0.iter().any(|r| real.starts_with(r)) {
            return Err(format!("허용되지 않은 경로입니다: {}", path.display()));
        }
        Ok(real)
    }

    pub fn read(&self, path: &Path) -> Result<String, String> {
        let real = self.check(path)?;
        let meta = fs::metadata(&real).map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            return Err(format!("읽을 수 없는 파일입니다: {}", path.display()));
        }
        fs::read_to_string(&real).map_err(|e| format!("{}: {e}", path.display()))
    }
}

/// settings.json at its fixed path. It may be a symlink (into a dotfiles repo, say); its path is not taken from any file.
/// Ok(None) when there is none.
fn read_settings(path: &Path) -> Result<Option<String>, String> {
    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return Err("일반 파일이 아니거나 너무 큽니다".into());
    }
    fs::read_to_string(path).map(Some).map_err(|e| e.to_string())
}

// Relative paths from theme files may only go down: an absolute path or a `..` is refused before any lookup.
fn join_relative(base: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel_path = Path::new(rel);
    if rel_path.components().any(|c| !matches!(c, Component::Normal(_) | Component::CurDir)) {
        return Err(format!("허용되지 않은 경로입니다: {rel}"));
    }
    Ok(base.join(rel_path))
}

/// JSON with `//` and `/* */` comments and trailing commas, as VS Code writes settings and themes.
pub fn parse_jsonc(src: &str) -> Result<Value, String> {
    let src = src.strip_prefix('\u{feff}').unwrap_or(src);
    let mut out = String::with_capacity(src.len());
    let mut chars = src.chars().peekable();
    let mut in_str = false;
    while let Some(c) = chars.next() {
        if in_str {
            out.push(c);
            if c == '\\' {
                if let Some(n) = chars.next() {
                    out.push(n);
                }
            } else if c == '"' {
                in_str = false;
            }
            continue;
        }
        match c {
            '"' => {
                in_str = true;
                out.push(c);
            }
            '/' if chars.peek() == Some(&'/') => {
                for n in chars.by_ref() {
                    if n == '\n' {
                        out.push('\n');
                        break;
                    }
                }
            }
            '/' if chars.peek() == Some(&'*') => {
                chars.next();
                let mut prev = '\0';
                for n in chars.by_ref() {
                    if prev == '*' && n == '/' {
                        break;
                    }
                    prev = n;
                }
                out.push(' ');
            }
            '}' | ']' => {
                let trimmed = out.trim_end().len();
                if out[..trimmed].ends_with(',') {
                    out.truncate(trimmed - 1);
                }
                out.push(c);
            }
            _ => out.push(c),
        }
    }
    serde_json::from_str(&out).map_err(|e| format!("JSON 해석 실패: {e}"))
}

#[derive(Debug, Clone)]
pub struct ThemeEntry {
    pub id: String,
    pub label: String,
    pub ui_theme: Option<String>,
    pub path: PathBuf,
}

fn contributed(ext_dir: &Path, roots: &Roots) -> Vec<ThemeEntry> {
    let Ok(text) = roots.read(&ext_dir.join("package.json")) else { return Vec::new() };
    let Ok(pkg) = parse_jsonc(&text) else { return Vec::new() };
    let Some(themes) = pkg.pointer("/contributes/themes").and_then(Value::as_array) else { return Vec::new() };
    themes
        .iter()
        .filter_map(|t| {
            let rel = t.get("path")?.as_str()?;
            let label = t.get("label").and_then(Value::as_str).unwrap_or_default().to_string();
            let id = t.get("id").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| label.clone());
            let path = join_relative(ext_dir, rel).ok()?;
            Some(ThemeEntry { id, label, ui_theme: t.get("uiTheme").and_then(Value::as_str).map(str::to_string), path })
        })
        .collect()
}

// The installed extension folders VS Code actually loads: extensions.json names the active version of each, `.obsolete` marks leftovers.
fn active_extensions(root: &Path, roots: &Roots) -> Vec<PathBuf> {
    let obsolete: Map<String, Value> = roots
        .read(&root.join(".obsolete"))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    let single = |name: &str| !name.is_empty() && Path::new(name).components().count() == 1 && !name.starts_with('.');
    let listed: Option<Vec<String>> = roots.read(&root.join("extensions.json")).ok().and_then(|t| parse_jsonc(&t).ok()).and_then(|v| {
        v.as_array().map(|a| a.iter().filter_map(|e| e.get("relativeLocation").and_then(Value::as_str).map(str::to_string)).collect())
    });
    let names = listed.unwrap_or_else(|| {
        fs::read_dir(root).map(|rd| rd.filter_map(|e| e.ok()?.file_name().into_string().ok()).collect()).unwrap_or_default()
    });
    names.into_iter().filter(|n| single(n) && !obsolete.contains_key(n)).map(|n| root.join(n)).collect()
}

fn bundled_theme_dirs(bundle: &Path) -> Vec<PathBuf> {
    let Ok(rd) = fs::read_dir(bundle) else { return Vec::new() };
    let mut dirs: Vec<PathBuf> =
        rd.filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().starts_with("theme-")).map(|e| e.path()).collect();
    dirs.sort();
    dirs
}

pub fn candidates(dirs: &EditorDirs, roots: &Roots) -> Vec<ThemeEntry> {
    let mut out = Vec::new();
    for ext in active_extensions(&dirs.extensions, roots) {
        out.extend(contributed(&ext, roots));
    }
    for bundle in &dirs.bundles {
        for d in bundled_theme_dirs(bundle) {
            out.extend(contributed(&d, roots));
        }
    }
    out
}

fn aliases(id: &str) -> Vec<&str> {
    let mut all = vec![id];
    for (old, new) in LEGACY_IDS {
        if id == old {
            all.push(new);
        }
        if id == new {
            all.push(old);
        }
    }
    all
}

pub fn find_theme<'a>(list: &'a [ThemeEntry], setting: &str) -> Option<&'a ThemeEntry> {
    let names = aliases(setting);
    list.iter().find(|t| names.contains(&t.id.as_str())).or_else(|| list.iter().find(|t| names.contains(&t.label.as_str())))
}

#[derive(Default, Debug)]
pub struct Flat {
    pub name: Option<String>,
    pub kind: Option<String>,
    pub colors: Map<String, Value>,
    pub token_colors: Vec<Value>,
    pub warnings: Vec<String>,
}

fn rules_from(value: &Value) -> Option<Vec<Value>> {
    match value {
        Value::Array(a) => Some(a.clone()),
        Value::Object(o) => o.get("tokenColors").or_else(|| o.get("settings")).and_then(Value::as_array).cloned(),
        _ => None,
    }
}

/// Loads a theme file and everything it includes, the included file first so the including one wins.
pub fn flatten(path: &Path, roots: &Roots, depth: usize, flat: &mut Flat) -> Result<(), String> {
    if depth > MAX_INCLUDE_DEPTH {
        return Err("include가 너무 깊습니다".into());
    }
    let text = roots.read(path)?;
    if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("tmTheme")) {
        return Err(format!("tmTheme 형식은 지원하지 않습니다: {}", path.display()));
    }
    let json = parse_jsonc(&text)?;
    let dir = path.parent().unwrap_or(Path::new("/"));
    if let Some(inc) = json.get("include").and_then(Value::as_str) {
        flatten(&join_relative(dir, inc)?, roots, depth + 1, flat)?;
    }
    if let Some(name) = json.get("name").and_then(Value::as_str) {
        flat.name = Some(name.to_string());
    }
    if let Some(kind) = json.get("type").and_then(Value::as_str) {
        flat.kind = Some(kind.to_string());
    }
    if let Some(colors) = json.get("colors").and_then(Value::as_object) {
        for (k, v) in colors {
            flat.colors.insert(k.clone(), v.clone());
        }
    }
    let token_source = json.get("tokenColors").or_else(|| json.get("settings"));
    match token_source {
        Some(Value::String(rel)) => {
            let file = join_relative(dir, rel)?;
            let loaded = if file.extension().is_some_and(|e| e.eq_ignore_ascii_case("tmTheme")) {
                Err(format!("tmTheme 형식은 지원하지 않습니다: {rel}"))
            } else {
                roots.read(&file).and_then(|t| parse_jsonc(&t))
            };
            match loaded.map(|v| rules_from(&v)) {
                Ok(Some(rules)) => flat.token_colors.extend(rules),
                Ok(None) => flat.warnings.push(format!("토큰 색을 찾지 못했습니다: {rel}")),
                Err(e) => flat.warnings.push(e),
            }
        }
        Some(v) => flat.token_colors.extend(rules_from(v).unwrap_or_default()),
        None => {}
    }
    Ok(())
}

const GROUP_SCOPES: [(&str, &[&str]); 7] = [
    ("comments", &["comment", "punctuation.definition.comment"]),
    ("strings", &["string", "meta.embedded.assembly"]),
    ("keywords", &["keyword - keyword.operator", "keyword.control", "storage", "storage.type"]),
    ("numbers", &["constant.numeric"]),
    ("types", &["entity.name.type", "entity.name.class", "support.type", "support.class"]),
    ("functions", &["entity.name.function", "support.function"]),
    ("variables", &["variable", "entity.name.variable"]),
];

fn glob_match(pattern: &str, text: &str) -> bool {
    match pattern.split_once('*') {
        None => pattern == text,
        Some((pre, post)) => text.len() >= pre.len() + post.len() && text.starts_with(pre) && text.ends_with(post),
    }
}

// `[Theme A][Theme B]` keys apply only to those themes; `*` matches any run of characters.
fn scope_key_matches(key: &str, theme_ids: &[&str]) -> bool {
    let Some(inner) = key.strip_prefix('[').and_then(|k| k.strip_suffix(']')) else { return false };
    inner.split("][").any(|p| theme_ids.iter().any(|id| glob_match(p, id)))
}

fn customization_rules(obj: &Map<String, Value>) -> Vec<Value> {
    let mut rules = Vec::new();
    for (group, scopes) in GROUP_SCOPES {
        let settings = match obj.get(group) {
            Some(Value::String(c)) => serde_json::json!({ "foreground": c }),
            Some(Value::Object(o)) => Value::Object(o.iter().filter(|(k, _)| *k == "foreground" || *k == "fontStyle").map(|(k, v)| (k.clone(), v.clone())).collect()),
            _ => continue,
        };
        rules.push(serde_json::json!({ "scope": scopes, "settings": settings }));
    }
    if let Some(Value::Array(extra)) = obj.get("textMateRules") {
        rules.extend(extra.iter().cloned());
    }
    rules
}

/// `editor.tokenColorCustomizations`: general entries first, then the ones scoped to this theme, all after the theme's own rules.
pub fn apply_customizations(rules: &mut Vec<Value>, custom: Option<&Value>, theme_ids: &[&str]) {
    let Some(obj) = custom.and_then(Value::as_object) else { return };
    rules.extend(customization_rules(obj));
    for (k, v) in obj {
        if let (true, Some(scoped)) = (scope_key_matches(k, theme_ids), v.as_object()) {
            rules.extend(customization_rules(scoped));
        }
    }
}

fn ui_kind(ui: Option<&str>) -> Option<&'static str> {
    match ui? {
        "vs" | "hc-light" => Some("light"),
        "vs-dark" | "hc-black" => Some("dark"),
        _ => None,
    }
}

fn setting_str(settings: &Value, key: &str) -> Option<String> {
    settings.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(str::to_string)
}

pub fn resolve(app: &str, dirs: &EditorDirs, dark: bool) -> EditorTheme {
    let roots = Roots::new(dirs);
    let installed = dirs.settings.is_file() || dirs.bundles[..dirs.own_bundles].iter().any(|b| b.is_dir());
    let mut out = EditorTheme {
        app: app.to_string(),
        installed,
        setting: None,
        label: None,
        theme: None,
        problem: None,
        font_family: None,
        font_size: None,
        font_ligatures: Value::Null,
    };
    let settings = match read_settings(&dirs.settings).and_then(|t| t.map(|t| parse_jsonc(&t)).transpose()) {
        Ok(v) => v.unwrap_or(Value::Null),
        Err(e) => {
            out.problem = Some(format!("settings.json을 읽지 못했습니다: {e}"));
            Value::Null
        }
    };
    out.font_family = setting_str(&settings, "editor.fontFamily");
    out.font_size = settings.get("editor.fontSize").and_then(Value::as_f64).filter(|s| *s >= 6.0 && *s <= 100.0);
    out.font_ligatures = settings.get("editor.fontLigatures").cloned().unwrap_or(Value::Null);

    let auto = settings.get("window.autoDetectColorScheme").and_then(Value::as_bool).unwrap_or(false);
    let preferred = if auto { setting_str(&settings, if dark { "workbench.preferredDarkColorTheme" } else { "workbench.preferredLightColorTheme" }) } else { None };
    let chosen = preferred.or_else(|| setting_str(&settings, "workbench.colorTheme"));

    let list = candidates(dirs, &roots);
    let picked = match &chosen {
        Some(id) => find_theme(&list, id).map(|t| (id.clone(), t)),
        None => DEFAULT_THEMES.iter().find_map(|id| find_theme(&list, id).map(|t| (id.to_string(), t))),
    };
    let Some((setting, entry)) = picked else {
        out.setting = chosen.clone();
        out.problem = Some(match chosen {
            Some(id) => format!("‘{id}’ 테마 파일을 찾지 못했습니다"),
            None => "기본 테마 파일을 찾지 못했습니다".to_string(),
        });
        return out;
    };
    out.setting = Some(setting.clone());
    out.label = Some(if entry.label.is_empty() || entry.label.starts_with('%') { entry.id.clone() } else { entry.label.clone() });

    let mut flat = Flat::default();
    if let Err(e) = flatten(&entry.path, &roots, 0, &mut flat) {
        out.problem = Some(e);
        return out;
    }
    let ids = [entry.id.as_str(), entry.label.as_str(), setting.as_str()];
    apply_customizations(&mut flat.token_colors, settings.get("editor.tokenColorCustomizations"), &ids);
    if !flat.warnings.is_empty() {
        out.problem = Some(flat.warnings.join(" · "));
    }
    let kind = flat.kind.clone().or_else(|| ui_kind(entry.ui_theme.as_deref()).map(str::to_string)).unwrap_or_else(|| "dark".into());
    out.theme = Some(serde_json::json!({
        "name": out.label,
        "type": kind,
        "colors": flat.colors,
        "tokenColors": flat.token_colors,
    }));
    out
}

pub fn resolve_for(app: &str, dark: bool) -> Result<EditorTheme, String> {
    let home = std::env::var_os("HOME").map(PathBuf::from).ok_or("HOME을 찾지 못했습니다")?;
    let dirs = editor_dirs(app, &home)?;
    Ok(resolve(app, &dirs, dark))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp() -> PathBuf {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let p = std::env::temp_dir().join(format!("canopy-theme-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn setup(root: &Path) -> EditorDirs {
        let dirs = EditorDirs {
            settings: root.join("User/settings.json"),
            bundles: vec![root.join("bundle")],
            own_bundles: 1,
            extensions: root.join("ext"),
        };
        write(
            &root.join("bundle/theme-defaults/package.json"),
            r##"{ "contributes": { "themes": [
                { "id": "Dark Modern", "label": "%darkModern%", "uiTheme": "vs-dark", "path": "./themes/dark_modern.json" },
                { "id": "Dark+", "label": "%darkPlus%", "uiTheme": "vs-dark", "path": "./themes/dark_plus.json" },
            ] } }"##,
        );
        write(&root.join("bundle/theme-defaults/themes/dark_modern.json"), r##"{ "name": "Dark Modern", "include": "./dark_plus.json", "colors": { "editor.background": "#1F1F1F" } }"##);
        write(
            &root.join("bundle/theme-defaults/themes/dark_plus.json"),
            r##"{
                // the base
                "name": "Dark+",
                "colors": { "editor.background": "#1E1E1E", "editor.foreground": "#D4D4D4", },
                "tokenColors": [ { "scope": "comment", "settings": { "foreground": "#6A9955" } }, ],
            }"##,
        );
        dirs
    }

    #[test]
    fn parses_jsonc_comments_and_trailing_commas() {
        let v = parse_jsonc("\u{feff}{ // c\n \"a\": \"x // not a comment\", /* b */ \"b\": [1, 2,], \"c\": \"q\\\"/*\", }").unwrap();
        assert_eq!(v["a"], "x // not a comment");
        assert_eq!(v["b"], serde_json::json!([1, 2]));
        assert_eq!(v["c"], "q\"/*");
        assert!(parse_jsonc("{ \"a\": }").is_err());
    }

    #[test]
    fn resolves_include_chains_and_customizations() {
        let root = temp();
        let dirs = setup(&root);
        write(
            &dirs.settings,
            r##"{
                "workbench.colorTheme": "Default Dark Modern", // legacy id
                "editor.fontFamily": "D2Coding ligature, Menlo",
                "editor.fontSize": 13,
                "editor.fontLigatures": true,
                "editor.tokenColorCustomizations": {
                    "comments": "#00FF00",
                    "[Dark Modern]": { "textMateRules": [ { "scope": "string", "settings": { "foreground": "#ABCDEF" } } ] },
                    "[Other]": { "strings": "#000000" },
                },
            }"##,
        );
        let t = resolve("code", &dirs, true);
        assert!(t.installed);
        assert_eq!(t.problem, None);
        assert_eq!(t.setting.as_deref(), Some("Default Dark Modern"));
        assert_eq!(t.label.as_deref(), Some("Dark Modern"));
        assert_eq!(t.font_family.as_deref(), Some("D2Coding ligature, Menlo"));
        assert_eq!(t.font_size, Some(13.0));
        assert_eq!(t.font_ligatures, Value::Bool(true));
        let theme = t.theme.unwrap();
        assert_eq!(theme["type"], "dark");
        assert_eq!(theme["colors"]["editor.background"], "#1F1F1F", "the including file wins");
        assert_eq!(theme["colors"]["editor.foreground"], "#D4D4D4", "the included file fills the rest");
        let rules = theme["tokenColors"].as_array().unwrap();
        assert_eq!(rules[0]["settings"]["foreground"], "#6A9955");
        assert_eq!(rules[1]["settings"]["foreground"], "#00FF00");
        assert_eq!(rules[2]["settings"]["foreground"], "#ABCDEF");
        assert_eq!(rules.len(), 3, "rules scoped to another theme are left out");
    }

    #[test]
    fn falls_back_to_the_default_and_reports_unknown_themes() {
        let root = temp();
        let dirs = setup(&root);
        write(&root.join("bundle/theme-defaults/themes/2026.json"), r##"{ "include": "./dark_modern.json", "tokenColors": [] }"##);
        let mut pkg = parse_jsonc(&fs::read_to_string(root.join("bundle/theme-defaults/package.json")).unwrap()).unwrap();
        pkg["contributes"]["themes"].as_array_mut().unwrap().push(serde_json::json!({ "id": "Dark 2026", "label": "%x%", "path": "./themes/2026.json" }));
        write(&root.join("bundle/theme-defaults/package.json"), &pkg.to_string());

        let t = resolve("code", &dirs, true);
        assert!(t.installed, "the app bundle alone counts as installed");
        assert_eq!(t.setting.as_deref(), Some("Dark 2026"));
        assert_eq!(t.theme.unwrap()["colors"]["editor.background"], "#1F1F1F");

        write(&dirs.settings, r##"{ "workbench.colorTheme": "Nope" }"##);
        let t = resolve("code", &dirs, true);
        assert!(t.theme.is_none());
        assert!(t.problem.unwrap().contains("Nope"));
    }

    #[test]
    fn reads_active_extension_themes_with_string_token_colors() {
        let root = temp();
        let dirs = setup(&root);
        write(&root.join("ext/extensions.json"), r##"[{ "relativeLocation": "pub.theme-1.1.0" }, { "relativeLocation": "../escape" }]"##);
        write(&root.join("ext/.obsolete"), r##"{ "pub.theme-1.0.0": true }"##);
        for v in ["1.0.0", "1.1.0"] {
            write(
                &root.join(format!("ext/pub.theme-{v}/package.json")),
                &format!(r##"{{ "contributes": {{ "themes": [ {{ "id": "Ayu Dark Bordered", "label": "Ayu Dark", "uiTheme": "vs-dark", "path": "./t.json" }} ] }} }}"##),
            );
            write(&root.join(format!("ext/pub.theme-{v}/t.json")), &format!(r##"{{ "colors": {{ "v": "{v}" }}, "tokenColors": "./tokens.json" }}"##));
            write(&root.join(format!("ext/pub.theme-{v}/tokens.json")), r##"{ "tokenColors": [ { "scope": "keyword", "settings": { "foreground": "#FF0000" } } ] }"##);
        }
        write(&dirs.settings, r##"{ "workbench.colorTheme": "Ayu Dark Bordered", "window.autoDetectColorScheme": false }"##);
        let t = resolve("code", &dirs, true);
        assert_eq!(t.label.as_deref(), Some("Ayu Dark"));
        let theme = t.theme.unwrap();
        assert_eq!(theme["colors"]["v"], "1.1.0", "the active version, not the obsolete one");
        assert_eq!(theme["tokenColors"][0]["settings"]["foreground"], "#FF0000");
    }

    #[test]
    fn follows_the_os_appearance_when_auto_detect_is_on() {
        let root = temp();
        let dirs = setup(&root);
        write(
            &dirs.settings,
            r##"{ "window.autoDetectColorScheme": true, "workbench.colorTheme": "Dark Modern", "workbench.preferredDarkColorTheme": "Dark+", "workbench.preferredLightColorTheme": "Nope Light" }"##,
        );
        assert_eq!(resolve("code", &dirs, true).setting.as_deref(), Some("Dark+"));
        assert_eq!(resolve("code", &dirs, false).setting.as_deref(), Some("Nope Light"));
    }

    #[test]
    fn refuses_paths_outside_the_allowed_roots() {
        let root = temp();
        let dirs = setup(&root);
        let secret = root.join("secret.json");
        write(&secret, r##"{ "colors": { "leak": "yes" } }"##);
        let roots = Roots::new(&dirs);
        assert!(roots.read(&secret).is_err(), "absolute path outside the roots");
        assert!(roots.read(&root.join("bundle/../secret.json")).is_err(), "`..` that resolves outside");
        assert!(join_relative(&root.join("bundle"), "../secret.json").is_err());
        assert!(join_relative(&root.join("bundle"), "/etc/passwd").is_err());
        assert!(roots.read(&root.join("bundle/theme-defaults/themes/dark_plus.json")).is_ok());

        write(&root.join("bundle/theme-defaults/themes/evil.json"), r##"{ "include": "../../../secret.json" }"##);
        let mut flat = Flat::default();
        assert!(flatten(&root.join("bundle/theme-defaults/themes/evil.json"), &roots, 0, &mut flat).is_err());
        assert!(flat.colors.get("leak").is_none());

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&secret, root.join("bundle/theme-defaults/themes/link.json")).unwrap();
            assert!(roots.read(&root.join("bundle/theme-defaults/themes/link.json")).is_err(), "a symlink out of the roots");
        }
    }

    #[cfg(unix)]
    #[test]
    fn reads_a_symlinked_settings_file_but_no_other_user_file() {
        let root = temp();
        let dirs = setup(&root);
        write(&root.join("dotfiles/settings.json"), r##"{ "workbench.colorTheme": "Dark+", "editor.fontSize": 15 }"##);
        fs::create_dir_all(dirs.settings.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(root.join("dotfiles/settings.json"), &dirs.settings).unwrap();
        let t = resolve("code", &dirs, true);
        assert_eq!(t.problem, None);
        assert_eq!(t.setting.as_deref(), Some("Dark+"));
        assert_eq!(t.font_size, Some(15.0));

        // Other files in User/ are not theme roots, even through a symlink from an extension folder.
        write(&root.join("User/other.json"), r##"{ "colors": { "leak": "yes" } }"##);
        let roots = Roots::new(&dirs);
        assert!(roots.read(&root.join("User/other.json")).is_err());
        std::os::unix::fs::symlink(root.join("User/other.json"), root.join("bundle/theme-defaults/themes/user.json")).unwrap();
        assert!(roots.read(&root.join("bundle/theme-defaults/themes/user.json")).is_err());
    }

    #[test]
    fn reports_an_unreadable_settings_file() {
        let root = temp();
        let dirs = setup(&root);
        fs::create_dir_all(&dirs.settings).unwrap();
        let t = resolve("code", &dirs, true);
        assert!(t.problem.unwrap().contains("settings.json"));
        assert!(t.theme.is_none() || t.setting.is_some());
    }

    #[test]
    fn stops_include_cycles() {
        let root = temp();
        let dirs = setup(&root);
        write(&root.join("bundle/theme-defaults/themes/loop.json"), r##"{ "include": "./loop.json" }"##);
        let mut flat = Flat::default();
        assert!(flatten(&root.join("bundle/theme-defaults/themes/loop.json"), &Roots::new(&dirs), 0, &mut flat).is_err());
    }

    #[test]
    fn matches_scoped_customization_keys() {
        assert!(scope_key_matches("[Dark Modern]", &["Dark Modern"]));
        assert!(scope_key_matches("[Foo][Dark*]", &["Dark Modern"]));
        assert!(!scope_key_matches("[Light*]", &["Dark Modern"]));
        assert!(!scope_key_matches("comments", &["Dark Modern"]));
    }
}
