//! Copy an image as it is: a PNG goes on the clipboard as PNG, a JPEG as JPEG.
//!
//! The clipboard plugin's `writeImage` decodes the picture to pixels and hands AppKit an NSImage,
//! which the Mac puts on the pasteboard as TIFF: a paste into Finder or a file field made a .tiff.
//! Here the file's own bytes go on the pasteboard under their own type.
//!
//! The window sends the bytes as the raw body (no JSON) and the type in the `x-image-type` header.

/// Far past any picture a chat shows.
const MAX_BYTES: usize = 128 * 1024 * 1024;

/// The pasteboard type (a UTI) for an image's MIME type, for the types copied as they are.
fn uti_of(mime: &str) -> Option<&'static str> {
    match mime.trim().to_ascii_lowercase().as_str() {
        "image/png" => Some("public.png"),
        "image/jpeg" | "image/jpg" => Some("public.jpeg"),
        "image/gif" => Some("com.compuserve.gif"),
        "image/webp" => Some("org.webmproject.webp"),
        _ => None,
    }
}

/// Puts the request's body on the clipboard as the image type its `x-image-type` header names.
#[tauri::command]
pub fn copy_image_data(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The image didn't arrive".into());
    };
    if bytes.is_empty() || bytes.len() > MAX_BYTES {
        return Err("The image is empty or too big to copy".into());
    }
    let mime = request.headers().get("x-image-type").and_then(|v| v.to_str().ok()).unwrap_or("");
    let uti = uti_of(mime).ok_or_else(|| format!("Can't copy a {mime} image as it is"))?;
    write(bytes, uti)
}

#[cfg(target_os = "macos")]
fn write(bytes: &[u8], uti: &str) -> Result<(), String> {
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::{NSData, NSString};

    let class = AnyClass::get(c"NSPasteboard").ok_or("No pasteboard")?;
    let data = NSData::with_bytes(bytes);
    let kind = NSString::from_str(uti);
    // SAFETY: generalPasteboard returns the shared pasteboard (never nil); clearContents and
    // setData:forType: take an NSData and an NSString, as given.
    let ok: Bool = unsafe {
        let board: *mut AnyObject = msg_send![class, generalPasteboard];
        let _: isize = msg_send![board, clearContents];
        msg_send![board, setData: &*data, forType: &*kind]
    };
    if ok.as_bool() { Ok(()) } else { Err("The clipboard refused the image".into()) }
}

/// Elsewhere the window falls back to the clipboard plugin.
#[cfg(not(target_os = "macos"))]
fn write(_bytes: &[u8], _uti: &str) -> Result<(), String> {
    Err("unsupported".into())
}

#[cfg(test)]
mod tests {
    use super::uti_of;

    #[test]
    fn keeps_the_original_type() {
        assert_eq!(uti_of("image/png"), Some("public.png"));
        assert_eq!(uti_of("IMAGE/JPEG"), Some("public.jpeg"));
        assert_eq!(uti_of("image/jpg"), Some("public.jpeg"));
        assert_eq!(uti_of("image/svg+xml"), None);
        assert_eq!(uti_of(""), None);
    }
}
