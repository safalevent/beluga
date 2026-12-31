//! Save as…: a table (or any text the window made) written to a file you pick.
//!
//! The Save panel is shown here, not in the web view, and the file goes only where you chose in
//! it: the window hands over a suggested name and the text (or bytes, in base64), never a path.

use base64::{engine::general_purpose::STANDARD, Engine as _};
use tauri::Manager;
use tauri_plugin_dialog::DialogExt;

/// Far past any table Beluga shows; anything bigger isn't an export.
const MAX_BYTES: usize = 64 * 1024 * 1024;
/// Longest suggested name.
const MAX_NAME: usize = 120;

/// A suggested file name with no folders in it ("../x.csv" → "x.csv").
fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    let base: String = base.chars().filter(|c| !c.is_control() && *c != ':').take(MAX_NAME).collect();
    let base = base.trim_start_matches('.');
    if base.is_empty() { "export.txt".to_owned() } else { base.to_owned() }
}

/// Shows the Save panel (starting in Downloads, with the suggested name) and writes `contents`
/// where you chose. The path it went to, or None when you cancelled.
#[tauri::command]
pub async fn save_export(app: tauri::AppHandle, name: String, contents: String, base64: Option<bool>) -> Result<Option<String>, String> {
    if contents.len() > MAX_BYTES {
        return Err("It's too big to save".into());
    }
    let bytes = if base64 == Some(true) { STANDARD.decode(contents).map_err(|e| e.to_string())? } else { contents.into_bytes() };
    let name = clean_name(&name);
    let mut dialog = app.dialog().file().set_title(format!("Save {name}")).set_file_name(&name);
    if let Ok(dir) = app.path().download_dir() {
        dialog = dialog.set_directory(dir);
    }
    if let Some(ext) = name.rsplit_once('.').map(|(_, e)| e.to_owned()).filter(|e| !e.is_empty()) {
        dialog = dialog.add_filter(ext.to_uppercase(), &[ext.as_str()]);
    }
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let Some(picked) = dialog.blocking_save_file() else { return Ok(None) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::clean_name;

    #[test]
    fn keeps_only_the_file_name() {
        assert_eq!(clean_name("../../etc/passwd"), "passwd");
        assert_eq!(clean_name("customers.csv"), "customers.csv");
        assert_eq!(clean_name("..hidden.json"), "hidden.json");
        assert_eq!(clean_name("  "), "export.txt");
    }
}
