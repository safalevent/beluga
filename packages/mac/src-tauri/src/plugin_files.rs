//! `beluga-plugin://localhost/<key>/<rev>/<file>`: the modules of the mods you turned on (docs/plugins.md).
//!
//! The window's policy (tauri.conf.json) lets scripts run from the app itself and from here, nowhere
//! else. The daemon writes which plugins may be read, by a key nobody can guess, in
//! `plugins/window.json` (src/plugins/plugins.ts): only the ones that are on and have a mod you
//! agreed to. A file is given only from inside its plugin's folder, links followed first, never a
//! hidden one.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use tauri::http::{Response, StatusCode};

pub const SCHEME: &str = "beluga-plugin";

/// The most one file may be.
const MAX_BYTES: u64 = 50 * 1024 * 1024;

fn kind(file: &Path) -> Option<&'static str> {
    Some(match file.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "js" | "mjs" => "text/javascript",
        "json" | "map" => "application/json",
        "wasm" => "application/wasm",
        _ => return None,
    })
}

/// The file a path asks for: `/<key>/<rev>/<file>`, or none when it isn't one to give.
fn find(home: &Path, path: &str) -> Option<PathBuf> {
    let path = percent_decode(path)?;
    let mut parts = path.trim_start_matches('/').splitn(3, '/');
    let (key, _rev, rel) = (parts.next()?, parts.next()?, parts.next()?);
    let list = std::fs::read_to_string(home.join("plugins").join("window.json")).ok()?;
    let mods: HashMap<String, PathBuf> = serde_json::from_str(&list).ok()?;
    let root = mods.get(key)?.canonicalize().ok()?;
    let rel = Path::new(rel);
    let plain = rel.components().all(
        |c| matches!(c, Component::Normal(name) if !name.to_string_lossy().starts_with('.')),
    );
    if !plain || rel.as_os_str().is_empty() {
        return None;
    }
    let file = root.join(rel).canonicalize().ok()?;
    let meta = file.metadata().ok()?;
    (file.starts_with(&root) && meta.is_file() && meta.len() <= MAX_BYTES).then_some(file)
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn answer(home: &Path, path: &str) -> Response<Vec<u8>> {
    let found = find(home, path).and_then(|f| Some((kind(&f)?, std::fs::read(&f).ok()?)));
    let (status, mime, body) = match found {
        Some((mime, body)) => (StatusCode::OK, mime, body),
        None => (StatusCode::NOT_FOUND, "text/plain", Vec::new()),
    };
    Response::builder()
        .status(status)
        .header("content-type", mime)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
        // The window's own origin is another one than this scheme's.
        .header("access-control-allow-origin", "*")
        .body(body)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gives_only_a_mods_own_files() {
        let home = std::env::temp_dir().join(format!("beluga-plugin-files-{}", std::process::id()));
        let dir = home.join("my-plugin");
        std::fs::create_dir_all(home.join("plugins")).unwrap();
        std::fs::create_dir_all(dir.join("lib")).unwrap();
        std::fs::write(dir.join("lib/mod.js"), "export {}").unwrap();
        std::fs::write(dir.join(".env.js"), "secret").unwrap();
        std::fs::write(home.join("outside.js"), "secret").unwrap();
        let list = serde_json::json!({ "abc": dir }).to_string();
        std::fs::write(home.join("plugins/window.json"), list).unwrap();
        let status = |p: &str| answer(&home, p).status().as_u16();
        assert_eq!(status("/abc/1/lib/mod.js"), 200);
        for bad in [
            "/other/1/lib/mod.js",
            "/abc/1/../outside.js",
            "/abc/1/..%2foutside.js",
            "/abc/1//etc/hosts",
            "/abc/1/.env.js",
            "/abc/1/",
        ] {
            assert_eq!(status(bad), 404, "{bad}");
        }
        std::fs::remove_dir_all(&home).unwrap();
    }
}
