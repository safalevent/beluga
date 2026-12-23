//! The voice pill (BLG-1780): the talk shortcut, wherever you are, shows a small pill at the bottom
//! of the screen you're on, with your words under it, and what you said goes where you were typing.
//!
//! Its page (src/voicepill) listens and gets the words. This side owns the shortcut, the floating
//! window (it never takes the keyboard, and clicks pass through it, so the app you're in keeps
//! both), and puts the words there: pasted on a Mac (the clipboard gets back what it had), typed
//! on Windows. When that can't be done, or it can't tell whether you were in a text box, the words
//! stay on the clipboard too. In Beluga's own window the shortcut talks into the message box.

use std::sync::Mutex;

use tauri::{
    AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const LABEL: &str = "voice-pill";
/// The pill, its two lines of words, and see-through room for its shadow (voicepill.module.css).
const WIDTH: f64 = 500.0;
const HEIGHT: f64 = 126.0;
/// How far its window stays from the bottom of the screen (over the Dock or the taskbar).
const MARGIN: f64 = 14.0;
const KEY: &str = "voice-pill-key";

#[derive(Debug, Default)]
pub struct VoicePillState(Mutex<Model>);

#[derive(Debug, Default)]
struct Model {
    shortcut: Option<String>,
    /// The page hears its keys. Until then the press that made it waits here.
    ready: bool,
    waiting: Option<&'static str>,
}

fn with<R: Runtime, T>(app: &AppHandle<R>, f: impl FnOnce(&mut Model) -> T) -> Option<T> {
    let state = app.try_state::<VoicePillState>()?;
    let mut model = state
        .0
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    Some(f(&mut model))
}

fn place<R: Runtime>(app: &AppHandle<R>, window: &tauri::WebviewWindow<R>) {
    // The screen you're on: the one with the pointer.
    let monitor = app
        .cursor_position()
        .ok()
        .and_then(|p| app.monitor_from_point(p.x, p.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(m) = monitor else { return };
    let scale = m.scale_factor();
    let area = m.work_area();
    // Windows: in that screen's own pixels, so one at another scale gets it right (call_float.rs).
    #[cfg(windows)]
    let _ = window.set_position(tauri::PhysicalPosition::new(
        f64::from(area.position.x) + (f64::from(area.size.width) - WIDTH * scale) / 2.0,
        f64::from(area.position.y) + f64::from(area.size.height) - (HEIGHT + MARGIN) * scale,
    ));
    #[cfg(not(windows))]
    {
        let pos = area.position.to_logical::<f64>(scale);
        let size = area.size.to_logical::<f64>(scale);
        let _ = window.set_position(tauri::LogicalPosition::new(
            pos.x + (size.width - WIDTH) / 2.0,
            pos.y + size.height - HEIGHT - MARGIN,
        ));
    }
}

fn ensure<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::WebviewWindow<R>> {
    if let Some(w) = app.get_webview_window(LABEL) {
        return Ok(w);
    }
    let builder = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("voicepill.html".into()))
        .title("Beluga voice")
        .inner_size(WIDTH, HEIGHT)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .closable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .visible(false);
    // WebView2 started as every Beluga window starts it (src/media_access.rs).
    let builder = builder.additional_browser_args(crate::media_access::WEBVIEW2_ARGS);
    let window = crate::menu::without_menu_bar(app, builder).build()?;
    let _ = window.set_ignore_cursor_events(true);
    #[cfg(target_os = "macos")]
    {
        let w = window.clone();
        let _ = app.run_on_main_thread(move || {
            crate::popup::float_over_everything(&w);
            crate::popup::never_activate(&w);
        });
    }
    crate::menu::drop_menu_bar(&window);
    Ok(window)
}

/// A key for the pill's page, or kept until the page can hear it.
fn tell<R: Runtime>(app: &AppHandle<R>, key: &'static str) {
    let ready = with(app, |m| {
        if !m.ready {
            // Let go before it loaded: it listens on, as after a tap.
            if key == "down" {
                m.waiting = Some(key);
            } else if key == "escape" {
                m.waiting = None;
            }
        }
        m.ready
    });
    if ready == Some(true) {
        let _ = app.emit_to(LABEL, KEY, key);
    }
}

/// Esc is the pill's only while it shows.
fn hold_escape(app: &AppHandle, on: bool) {
    let keys = app.global_shortcut();
    if !on {
        let _ = keys.unregister("Escape");
    } else if !keys.is_registered("Escape") {
        let _ = keys.on_shortcut("Escape", |app, _, event| {
            if event.state == ShortcutState::Pressed {
                tell(app, "escape");
            }
        });
    }
}

fn pressed(app: &AppHandle) {
    // In Beluga, the words go into its message box.
    let in_beluga = app
        .get_webview_window("main")
        .is_some_and(|w| w.is_focused().unwrap_or(false));
    if in_beluga {
        let _ = app.emit_to("main", KEY, "down");
        return;
    }
    let app = app.clone();
    // Off the main thread: making a window there waits for itself on Windows (popup.rs).
    tauri::async_runtime::spawn(async move {
        let Ok(window) = ensure(&app) else { return };
        if !window.is_visible().unwrap_or(false) {
            place(&app, &window);
            crate::popup::show_quietly(&window);
        }
        hold_escape(&app, true);
        tell(&app, "down");
    });
}

/// The shortcut that shows the pill, or none (Settings › Voice). Its error says why it can't be had.
#[tauri::command]
pub async fn set_voice_pill(app: AppHandle, shortcut: Option<String>) -> Result<(), String> {
    let before = with(&app, |m| std::mem::replace(&mut m.shortcut, shortcut.clone())).flatten();
    if before == shortcut {
        return Ok(());
    }
    if let Some(old) = before {
        let _ = app.global_shortcut().unregister(old.as_str());
    }
    let Some(new) = shortcut else { return Ok(()) };
    app.global_shortcut()
        .on_shortcut(new.as_str(), |app, _, event| match event.state {
            ShortcutState::Pressed => pressed(app),
            ShortcutState::Released => {
                let _ = app.emit_to("main", KEY, "up");
                tell(app, "up");
            }
        })
        .map_err(|e| {
            with(&app, |m| m.shortcut = None);
            e.to_string()
        })
}

/// The page hears its keys now → the press that opened it, once.
#[tauri::command]
pub fn voice_pill_ready(app: AppHandle) -> Option<&'static str> {
    with(&app, |m| {
        m.ready = true;
        m.waiting.take()
    })
    .flatten()
}

/// It has faded out.
#[tauri::command]
pub fn voice_pill_hide(app: AppHandle) {
    hold_escape(&app, false);
    if let Some(w) = app.get_webview_window(LABEL) {
        crate::popup::hide_quietly(&w);
    }
}

/// The words, where you were typing → `pasted`; `unsure` (sent, but no text box could be seen: on
/// the clipboard too); `copied` (it may not, or can't here: on the clipboard).
#[tauri::command]
pub async fn voice_pill_paste(app: AppHandle, text: String) -> Result<&'static str, String> {
    hold_escape(&app, false);
    let copy = |app: &AppHandle| {
        app.clipboard()
            .write_text(text.clone())
            .map_err(|e| e.to_string())
    };
    let put = {
        let (app, text) = (app.clone(), text.clone());
        tauri::async_runtime::spawn_blocking(move || put::there(&app, &text))
            .await
            .map_err(|e| e.to_string())?
    };
    match put {
        Put::Sure => Ok("pasted"),
        Put::Unsure => copy(&app).map(|()| "unsure"),
        Put::No => copy(&app).map(|()| "copied"),
    }
}

#[cfg_attr(target_os = "linux", allow(dead_code))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Put {
    Sure,
    Unsure,
    No,
}

/// Keys still held from the shortcut would change what's pasted or typed: a moment for them to go.
#[cfg(any(target_os = "macos", windows))]
fn wait_for_keys_up(held: impl Fn() -> bool) -> bool {
    for _ in 0..50 {
        if !held() {
            return true;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    false
}

#[cfg(target_os = "macos")]
mod put {
    use super::Put;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2::msg_send;
    use objc2_foundation::{NSArray, NSData, NSString};
    use std::ffi::c_void;
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::AppHandle;

    type Ref = *const c_void;

    #[link(name = "ApplicationServices", kind = "framework")]
    extern "C" {
        fn AXIsProcessTrusted() -> u8;
        fn AXUIElementCreateSystemWide() -> Ref;
        fn AXUIElementSetMessagingTimeout(element: Ref, seconds: f32) -> i32;
        fn AXUIElementCopyAttributeValue(element: Ref, name: Ref, value: *mut Ref) -> i32;
        fn AXUIElementIsAttributeSettable(element: Ref, name: Ref, settable: *mut u8) -> i32;
        fn CGEventSourceCreate(state: i32) -> Ref;
        fn CGEventSourceFlagsState(state: i32) -> u64;
        fn CGEventCreateKeyboardEvent(source: Ref, key: u16, down: bool) -> Ref;
        fn CGEventKeyboardSetUnicodeString(event: Ref, length: usize, text: *const u16);
        fn CGEventSetFlags(event: Ref, flags: u64);
        fn CGEventPost(tap: u32, event: Ref);
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: Ref);
    }

    const SOURCE_PRIVATE: i32 = -1;
    const SOURCE_SESSION: i32 = 0;
    const TAP_SESSION: u32 = 1;
    const COMMAND: u64 = 1 << 20;
    /// Shift, Control, Option, Command.
    const MODIFIERS: u64 = (1 << 17) | (1 << 18) | (1 << 19) | COMMAND;
    const KEY_V: u16 = 9;
    /// The app reads the clipboard after it gets the keys: this long before it gets back what it had.
    const READS_IT: Duration = Duration::from_millis(450);

    /// The focused element takes text: its selected text can be set.
    fn in_text_box() -> bool {
        // SAFETY: the elements are released once each; the names are live NSStrings (toll-free CFStrings).
        unsafe {
            let system = AXUIElementCreateSystemWide();
            if system.is_null() {
                return false;
            }
            AXUIElementSetMessagingTimeout(system, 0.25);
            let focused = NSString::from_str("AXFocusedUIElement");
            let mut element: Ref = std::ptr::null();
            let got = AXUIElementCopyAttributeValue(
                system,
                Retained::as_ptr(&focused).cast(),
                &mut element,
            );
            CFRelease(system);
            if got != 0 || element.is_null() {
                return false;
            }
            let selected = NSString::from_str("AXSelectedText");
            let mut settable = 0u8;
            let asked = AXUIElementIsAttributeSettable(
                element,
                Retained::as_ptr(&selected).cast(),
                &mut settable,
            );
            CFRelease(element);
            asked == 0 && settable != 0
        }
    }

    fn press_paste() {
        // SAFETY: events and their source are created and released here.
        unsafe {
            let source = CGEventSourceCreate(SOURCE_PRIVATE);
            for down in [true, false] {
                let event = CGEventCreateKeyboardEvent(source, KEY_V, down);
                if event.is_null() {
                    continue;
                }
                // The letter too: on a keyboard where V is another key, apps still see ⌘V.
                let v = [u16::from(b'v')];
                CGEventKeyboardSetUnicodeString(event, 1, v.as_ptr());
                CGEventSetFlags(event, COMMAND);
                CGEventPost(TAP_SESSION, event);
                CFRelease(event);
            }
            if !source.is_null() {
                CFRelease(source);
            }
        }
    }

    /// Everything on the clipboard: each item's types with their data.
    type Kept = Vec<Vec<(Retained<NSString>, Retained<NSData>)>>;

    fn board() -> Option<Retained<AnyObject>> {
        let class = AnyClass::get(c"NSPasteboard")?;
        // SAFETY: the shared pasteboard.
        unsafe { msg_send![class, generalPasteboard] }
    }

    /// What it had, then these words on it (marked passing, so clipboard histories leave them out) → and its count after.
    fn swap(text: &str) -> Option<(Kept, isize)> {
        let board = board()?;
        // SAFETY: NSPasteboard's and NSPasteboardItem's own methods with the types they take, on the main thread.
        unsafe {
            let items: Option<Retained<NSArray<AnyObject>>> = msg_send![&*board, pasteboardItems];
            let kept = items
                .iter()
                .flat_map(|a| a.iter())
                .map(|item| {
                    let types: Retained<NSArray<NSString>> = msg_send![&*item, types];
                    types
                        .iter()
                        .filter_map(|t| {
                            let data: Option<Retained<NSData>> = msg_send![&*item, dataForType: &*t];
                            data.map(|d| (t, d))
                        })
                        .collect()
                })
                .collect();
            let _: isize = msg_send![&*board, clearContents];
            let words = NSString::from_str(text);
            let plain = NSString::from_str("public.utf8-plain-text");
            let ok: Bool = msg_send![&*board, setString: &*words, forType: &*plain];
            for mark in ["org.nspasteboard.TransientType", "org.nspasteboard.ConcealedType"] {
                let empty = NSData::with_bytes(&[]);
                let mark = NSString::from_str(mark);
                let _: Bool = msg_send![&*board, setData: &*empty, forType: &*mark];
            }
            let count: isize = msg_send![&*board, changeCount];
            ok.as_bool().then_some((kept, count))
        }
    }

    /// What it had, back on it, unless something else was copied meanwhile.
    fn give_back(kept: &Kept, count: isize) {
        let (Some(board), Some(class)) = (board(), AnyClass::get(c"NSPasteboardItem")) else {
            return;
        };
        // SAFETY: as in `swap`; each new item is written once.
        unsafe {
            let now: isize = msg_send![&*board, changeCount];
            if now != count {
                return;
            }
            let _: isize = msg_send![&*board, clearContents];
            let items: Vec<Retained<AnyObject>> = kept
                .iter()
                .map(|types| {
                    let item: Retained<AnyObject> = msg_send![class, new];
                    for (kind, data) in types {
                        let _: Bool = msg_send![&*item, setData: &**data, forType: &**kind];
                    }
                    item
                })
                .collect();
            if !items.is_empty() {
                let items = NSArray::from_retained_slice(&items);
                let _: Bool = msg_send![&*board, writeObjects: &*items];
            }
        }
    }

    pub fn there(app: &AppHandle, text: &str) -> Put {
        // SAFETY: no arguments; only reads what macOS decided.
        if unsafe { AXIsProcessTrusted() } == 0 {
            return Put::No;
        }
        // SAFETY: only reads which keys are down.
        if !super::wait_for_keys_up(|| unsafe { CGEventSourceFlagsState(SOURCE_SESSION) } & MODIFIERS != 0) {
            return Put::No;
        }
        let sure = in_text_box();
        let (done, wait) = mpsc::channel();
        let words = text.to_owned();
        let handle = app.clone();
        let asked = app.run_on_main_thread(move || {
            let Some((kept, count)) = swap(&words) else {
                let _ = done.send(false);
                return;
            };
            press_paste();
            let _ = done.send(true);
            // Kept on the main thread, where it was read: the wait is elsewhere.
            let kept = MainOnly(kept);
            std::thread::spawn(move || {
                std::thread::sleep(READS_IT);
                let _ = handle.run_on_main_thread(move || {
                    let kept = kept;
                    if sure {
                        give_back(&kept.0, count);
                    }
                });
            });
        });
        if asked.is_err() || !wait.recv_timeout(Duration::from_secs(2)).unwrap_or(false) {
            return Put::No;
        }
        if sure {
            Put::Sure
        } else {
            // The app reads the clipboard first: the words are copied again, for you to keep, after.
            std::thread::sleep(READS_IT);
            Put::Unsure
        }
    }

    /// Made and used on the main thread only; it just travels through the thread that waits.
    struct MainOnly(Kept);
    // SAFETY: see above: nothing inside is touched until it's back on the main thread.
    unsafe impl Send for MainOnly {}
}

#[cfg(windows)]
mod put {
    use super::Put;
    use tauri::AppHandle;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP,
        KEYEVENTF_UNICODE, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetGUIThreadInfo, GUITHREADINFO};

    fn key(unit: u16, up: bool) -> INPUT {
        INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: 0,
                    wScan: unit,
                    dwFlags: KEYEVENTF_UNICODE | if up { KEYEVENTF_KEYUP } else { 0 },
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    /// The window in front shows a text caret of Windows' own (many apps draw theirs: unsure then).
    fn caret() -> bool {
        // SAFETY: a zeroed GUITHREADINFO with its size set, as the call takes it.
        unsafe {
            let mut info: GUITHREADINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
            GetGUIThreadInfo(0, &mut info) != 0 && !info.hwndCaret.is_null()
        }
    }

    pub fn there(_app: &AppHandle, text: &str) -> Put {
        let held = || {
            [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN]
                .iter()
                // SAFETY: only reads whether a key is down.
                .any(|k| unsafe { GetAsyncKeyState(i32::from(*k)) } < 0)
        };
        if !super::wait_for_keys_up(held) {
            return Put::No;
        }
        let keys: Vec<INPUT> = text
            .encode_utf16()
            .flat_map(|u| [key(u, false), key(u, true)])
            .collect();
        // SAFETY: a live array of INPUTs, its length and their size.
        let sent = unsafe {
            SendInput(
                keys.len() as u32,
                keys.as_ptr(),
                std::mem::size_of::<INPUT>() as i32,
            )
        };
        // None: Windows keeps them from an app that runs as administrator.
        if sent as usize != keys.len() {
            Put::No
        } else if caret() {
            Put::Sure
        } else {
            Put::Unsure
        }
    }
}

/// Linux has no one way to type into another app (Wayland forbids it): the clipboard.
#[cfg(target_os = "linux")]
mod put {
    use super::Put;
    use tauri::AppHandle;

    pub fn there(_app: &AppHandle, _text: &str) -> Put {
        Put::No
    }
}
