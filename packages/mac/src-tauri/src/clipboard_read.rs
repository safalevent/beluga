//! Paste an image on Linux. WebKitGTK tells the page a paste happened, but when an image was copied
//! (a screenshot, "Copy Image") the event is empty: no items, no types. So the page asks here
//! (packages/mac/src/lib/clipboard-image.ts), and GTK reads the same clipboard the window uses.
//! That works on X11 and on Wayland alike, and in the AppImage, which runs through X11.
//! (macOS and Windows: the page's own event carries the image, and nobody asks.)

/// The formats kept as they were copied, the one to prefer first.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
const KEPT: [&str; 4] = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/// How to read what the clipboard offers.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug, PartialEq)]
enum Pick {
    /// This format's bytes, as they are.
    AsIs(String),
    /// Another image format (BMP, TIFF): decoded, and made a PNG.
    Decode(String),
}

/// The format to ask for; none when no image is offered.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn pick(offered: &[String]) -> Option<Pick> {
    if let Some(kept) = KEPT.into_iter().find(|kept| offered.iter().any(|o| o == kept)) {
        return Some(Pick::AsIs(kept.into()));
    }
    // An SVG is left out: it is text, and no picture the chat takes.
    let other = offered.iter().find(|o| o.starts_with("image/") && !o.starts_with("image/svg"));
    other.cloned().map(Pick::Decode)
}

/// The image on the clipboard as a PNG, JPEG, WebP or GIF file's bytes; empty when there is none.
#[tauri::command]
pub async fn read_clipboard_image(app: tauri::AppHandle) -> Result<tauri::ipc::Response, String> {
    read(app).await.map(tauri::ipc::Response::new)
}

#[cfg(target_os = "linux")]
const NOT_SENT: &str = "The app the image was copied from didn't send it";

#[cfg(target_os = "linux")]
async fn read(app: tauri::AppHandle) -> Result<Vec<u8>, String> {
    /// The app the image was copied from sends it when asked: one that hangs is given up on.
    const WAIT: std::time::Duration = std::time::Duration::from_secs(10);

    let (tx, rx) = tokio::sync::oneshot::channel();
    // GTK is only for the main thread. Its answers come as callbacks, so the window never waits.
    app.run_on_main_thread(move || {
        image(move |bytes| {
            let _ = tx.send(bytes);
        });
    })
    .map_err(|err| err.to_string())?;
    match tokio::time::timeout(WAIT, rx).await {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(_)) | Err(_) => Err(NOT_SENT.into()),
    }
}

#[cfg(not(target_os = "linux"))]
async fn read(_app: tauri::AppHandle) -> Result<Vec<u8>, String> {
    Ok(Vec::new())
}

/// Asks what is on the clipboard, then for the image in the best format. On the main thread.
#[cfg(target_os = "linux")]
fn image(done: impl FnOnce(Result<Vec<u8>, String>) + 'static) {
    ask("TARGETS", move |offer| {
        let offered: Vec<String> = offer
            .targets()
            .unwrap_or_default()
            .iter()
            .map(|target| target.name().to_string())
            .collect();
        let sent = |bytes: Option<Vec<u8>>| bytes.filter(|b| !b.is_empty()).ok_or_else(|| NOT_SENT.to_string());
        match pick(&offered) {
            None => done(Ok(Vec::new())),
            Some(Pick::AsIs(kind)) => ask(&kind, move |data| done(sent(Some(data.data())))),
            Some(Pick::Decode(kind)) => ask(&kind, move |data| {
                done(sent(data.pixbuf().and_then(|image| image.save_to_bufferv("png", &[]).ok())));
            }),
        }
    });
}

/// Asks the clipboard for one format, through a window of its own.
///
/// Not `gtk::Clipboard`, which shares one window with the web view. On a paste WebKit asks for a
/// format of its own first. `xclip` (as in `maim | xclip`) answers that with the whole image, in
/// parts, and WebKit drops it halfway. The next read through the same window then gets nothing, or
/// an image cut short.
#[cfg(target_os = "linux")]
fn ask(format: &str, got: impl FnOnce(&gtk::SelectionData) + 'static) {
    use gtk::gdk;
    use gtk::prelude::{WidgetExt, WidgetExtManual};

    let window = gtk::Invisible::new();
    let got = std::cell::Cell::new(Some(got));
    window.connect_selection_received(move |window, data, _| {
        if let Some(got) = got.take() {
            got(data);
        }
        // SAFETY: this function made the window, nothing else holds it, and its one answer is in.
        unsafe { window.destroy() };
    });
    gtk::selection_convert(&window, &gdk::SELECTION_CLIPBOARD, &gdk::Atom::intern(format), 0);
}

#[cfg(test)]
mod tests {
    use super::{pick, Pick};

    fn of(offered: &[&str]) -> Option<Pick> {
        pick(&offered.iter().map(|o| o.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn picks_the_format_the_chat_takes() {
        let as_is = |kind: &str| Some(Pick::AsIs(kind.into()));
        assert_eq!(of(&["TARGETS", "image/bmp", "image/jpeg", "image/png"]), as_is("image/png"));
        assert_eq!(of(&["text/html", "image/jpeg"]), as_is("image/jpeg"));
        assert_eq!(of(&["image/svg+xml", "image/bmp"]), Some(Pick::Decode("image/bmp".into())));
        assert_eq!(of(&["image/svg+xml", "UTF8_STRING"]), None);
        assert_eq!(of(&[]), None);
    }
}
