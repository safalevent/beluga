//! The voice pill (BLG-1780): the talk shortcut, wherever you are, shows a small pill at the bottom
//! of the screen you're on, with your words under it, and what you said goes where you were typing.
//!
//! Its page (src/voicepill) listens and gets the words. This side owns the shortcut, the floating
//! window (it never takes the keyboard, and clicks pass through it, so the app you're in keeps
//! both), and puts the words there: pasted on a Mac (the clipboard gets back what it had), typed
//! on Windows. When that can't be done, or it can't see the words arrive in a text box, they
//! stay on the clipboard too. In Beluga's own window the shortcut talks into the message box.
//!
//! A dictation that began in Beluga's window shows in the pill too while you're elsewhere (BLG-1833):
//! that window listens, the pill only shows it, and the shortcut stops it there. So does one that began
//! there on a page with no message box. Your own shortcuts
//! (BLG-1836) always use the pill: a model works on the words first, so where you were typing is
//! looked at when you stop speaking, and the words go there only while you're still there.

use std::sync::Mutex;

use tauri::{
    AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub const LABEL: &str = "voice-pill";
/// The pill at its widest, the card it opens into, and see-through room for its shadow (voicepill.module.css).
const WIDTH: f64 = 500.0;
const HEIGHT: f64 = 180.0;
/// How far its window stays at least from the edges of the screen (over the Dock or the taskbar).
const MARGIN: f64 = 8.0;
/// Said to the page before a shortcut's id: it began with one of your own.
const DOWN_WITH: &str = "down:";
const KEY: &str = "voice-pill-key";
/// The page says it still listens every minute (VoicePillWindow.tsx): this long without, and it's gone.
const SAID_WITHIN: std::time::Duration = std::time::Duration::from_secs(130);

#[derive(Debug, Default)]
pub struct VoicePillState(Mutex<Model>);

/// Where it sits and how large it is (Settings › Voice, src/voicepill/pill-look.ts).
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct Look {
    top: bool,
    /// 0: left, 0.5: the middle, 1: right.
    across: f64,
    /// How far from its edge, as a share of the screen's height.
    lift: f64,
    scale: f64,
}
impl Default for Look {
    fn default() -> Self {
        Self { top: false, across: 0.5, lift: 0.1, scale: 1.0 }
    }
}
impl Look {
    fn size(&self) -> (f64, f64) {
        let scale = self.scale.clamp(0.5, 2.0);
        (WIDTH * scale, HEIGHT * scale)
    }
    /// Its window's top left corner in an area of this size, all in logical pixels.
    fn at(&self, width: f64, height: f64) -> (f64, f64) {
        let (w, h) = self.size();
        let x = MARGIN + (width - w - 2.0 * MARGIN).max(0.0) * self.across.clamp(0.0, 1.0);
        let off = (MARGIN + height * self.lift.clamp(0.0, 0.5)).min((height - h).max(0.0));
        (x, if self.top { off } else { height - h - off })
    }
}

/// One of your own talk shortcuts.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct Action {
    id: String,
    shortcut: String,
}

#[derive(Debug, Default)]
struct Model {
    look: Look,
    actions: Vec<Action>,
    /// It shows what Beluga's window listens to. The shortcut then is that window's.
    following: bool,
    /// The talk shortcut, held only while it follows (it otherwise works in Beluga alone).
    borrowed: Option<String>,
    /// Where you were typing when you stopped speaking.
    spot: Option<put::Spot>,
    shortcut: Option<String>,
    /// The page hears its keys. Until then the press that made it waits here.
    ready: bool,
    waiting: Option<String>,
    /// Counts the times it listened, so an old one's time limit leaves a newer one alone.
    listened: u64,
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
    let look = with(app, |m| m.look).unwrap_or_default();
    let (width, height) = look.size();
    let (x, y) = look.at(f64::from(area.size.width) / scale, f64::from(area.size.height) / scale);
    // Windows: in that screen's own pixels, so one at another scale gets it right (call_float.rs).
    #[cfg(windows)]
    {
        let _ = window.set_position(tauri::PhysicalPosition::new(
            f64::from(area.position.x) + x * scale,
            f64::from(area.position.y) + y * scale,
        ));
        let _ = window.set_size(tauri::PhysicalSize::new(width * scale, height * scale));
    }
    #[cfg(not(windows))]
    {
        let pos = area.position.to_logical::<f64>(scale);
        let _ = window.set_size(tauri::LogicalSize::new(width, height));
        let _ = window.set_position(tauri::LogicalPosition::new(pos.x + x, pos.y + y));
    }
}

fn ensure<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::WebviewWindow<R>> {
    let _one = crate::popup::one_at_a_time();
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
    // The card's buttons take the first click, in whatever app you are.
    #[cfg(target_os = "macos")]
    let builder = builder.accept_first_mouse(true);
    // WebView2 started as every Beluga window starts it (src/media_access.rs).
    let builder = builder.additional_browser_args(crate::media_access::WEBVIEW2_ARGS);
    let window = crate::popup::build_quietly(|| crate::menu::without_menu_bar(app, builder).build())?;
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
fn tell<R: Runtime>(app: &AppHandle<R>, key: &str) {
    let ready = with(app, |m| {
        if !m.ready {
            // Let go before it loaded: it listens on, as after a tap.
            if key.starts_with("down") {
                m.waiting = Some(key.to_owned());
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

/// Return is the pill's only while it listens. Whatever happens to its page, the keyboard has it
/// back a little after its page last said it listens.
fn hold_return(app: &AppHandle, on: bool) {
    let keys = app.global_shortcut();
    let turn = with(app, |m| {
        m.listened += 1;
        m.listened
    });
    if !on {
        let _ = keys.unregister("Enter");
        return;
    }
    if !keys.is_registered("Enter") {
        let _ = keys.on_shortcut("Enter", |app, _, event| {
            if event.state == ShortcutState::Pressed {
                tell(app, "enter");
            }
        });
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(SAID_WITHIN);
        if with(&app, |m| m.listened) == turn {
            let _ = app.global_shortcut().unregister("Enter");
        }
    });
}

/// The page listens or asks (`on`), or neither. While it asks, clicks reach its buttons.
#[tauri::command]
pub async fn voice_pill_listening(app: AppHandle, on: bool, asks: bool) {
    hold_return(&app, on);
    if let Some(w) = app.get_webview_window(LABEL) {
        let _ = w.set_ignore_cursor_events(!asks);
    }
}

/// What you said, on the clipboard: your answer after esc.
#[tauri::command]
pub async fn voice_pill_copy(app: AppHandle, text: String) -> Result<(), String> {
    hold_escape(&app, false);
    hold_return(&app, false);
    app.clipboard().write_text(text).map_err(|e| e.to_string())
}

/// The pill, where you are now.
fn show(app: &AppHandle) -> bool {
    let Ok(window) = ensure(app) else { return false };
    if !window.is_visible().unwrap_or(false) {
        place(app, &window);
        crate::popup::show_quietly(&window);
    }
    true
}

/// The talk shortcut, or one of your own (`action`).
fn pressed(app: &AppHandle, action: Option<String>) {
    // Beluga's window listens already: any of them ends it.
    if with(app, |m| m.following) == Some(true) {
        let _ = app.emit_to("main", KEY, "down");
        return;
    }
    // In Beluga, the words go into its message box; a pill already showing gets its own keys.
    let showing = app
        .get_webview_window(LABEL)
        .is_some_and(|w| w.is_visible().unwrap_or(false));
    let in_beluga = action.is_none()
        && !showing
        && app
            .get_webview_window("main")
            .is_some_and(|w| w.is_focused().unwrap_or(false));
    if in_beluga {
        let _ = app.emit_to("main", KEY, "down");
        return;
    }
    let app = app.clone();
    // Off the main thread: making a window there waits for itself on Windows (popup.rs).
    tauri::async_runtime::spawn(async move {
        if !show(&app) {
            return;
        }
        hold_escape(&app, true);
        match action {
            Some(id) => tell(&app, &format!("{DOWN_WITH}{id}")),
            None => tell(&app, "down"),
        }
    });
}

/// A talk shortcut works from any app: it starts with `action`, or as the plain one.
fn hold(app: &AppHandle, shortcut: &str, action: Option<String>) -> Result<(), String> {
    app.global_shortcut()
        .on_shortcut(shortcut, move |app, _, event| match event.state {
            ShortcutState::Pressed => pressed(app, action.clone()),
            ShortcutState::Released => {
                let _ = app.emit_to("main", KEY, "up");
                tell(app, "up");
            }
        })
        .map_err(|e| e.to_string())
}

/// Where the pill sits and how large it is. One on screen moves there at once.
#[tauri::command]
pub async fn set_voice_look(app: AppHandle, look: Look) {
    with(&app, |m| m.look = look);
    if let Some(w) = app.get_webview_window(LABEL) {
        place(&app, &w);
    }
}

/// Your own talk shortcuts → the ids of those whose keys can't be had.
#[tauri::command]
pub async fn set_voice_actions(app: AppHandle, actions: Vec<Action>) -> Vec<String> {
    let before = with(&app, |m| std::mem::take(&mut m.actions)).unwrap_or_default();
    for old in &before {
        let _ = app.global_shortcut().unregister(old.shortcut.as_str());
    }
    let (held, refused): (Vec<_>, Vec<_>) = actions
        .into_iter()
        .partition(|a| hold(&app, &a.shortcut, Some(a.id.clone())).is_ok());
    with(&app, |m| m.actions = held);
    refused.into_iter().map(|a| a.id).collect()
}

/// Beluga's window listens and you're elsewhere: the pill shows it (its words come from that window),
/// until you're back or it's over. `shortcut`: the talk shortcut, when it isn't held for every app already.
#[tauri::command]
pub async fn voice_pill_follow(app: AppHandle, on: bool, shortcut: Option<String>) {
    let (borrowed, ready) = with(&app, |m| {
        m.following = on;
        (m.borrowed.take(), m.ready)
    })
    .unwrap_or_default();
    if let Some(old) = borrowed {
        let _ = app.global_shortcut().unregister(old.as_str());
    }
    if on {
        show(&app);
        if let Some(new) = shortcut {
            if hold(&app, &new, None).is_ok() {
                with(&app, |m| m.borrowed = Some(new));
            }
        }
    } else if !ready {
        // Over before its page loaded: nobody is there to say it has faded out.
        if let Some(w) = app.get_webview_window(LABEL) {
            crate::popup::hide_quietly(&w);
        }
    }
}

/// Beluga's window asks something and the pill shows it: your answer there, for that window
/// (src/lib/dictation-question.ts has them all).
#[tauri::command]
pub fn voice_pill_answer(app: AppHandle, answer: String) {
    if is_answer(&answer) {
        let _ = app.emit_to("main", KEY, answer);
    }
}

/// Only answers pass, never one of the shortcut's own keys.
fn is_answer(answer: &str) -> bool {
    matches!(answer, "copy" | "drop" | "retry") || answer.starts_with("language:")
}

/// You stopped speaking: the words go where you're typing now, if you're still there when they come.
#[tauri::command]
pub async fn voice_pill_mark(app: AppHandle) {
    let spot = tauri::async_runtime::spawn_blocking(put::spot).await.ok();
    with(&app, |m| m.spot = spot);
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
    hold(&app, &new, None).inspect_err(|_| {
        with(&app, |m| m.shortcut = None);
    })
}

/// The page hears its keys now → the press that opened it, once.
#[tauri::command]
pub fn voice_pill_ready(app: AppHandle) -> Option<String> {
    with(&app, |m| {
        m.ready = true;
        m.waiting.take()
    })
    .flatten()
}

/// It has faded out.
#[tauri::command]
pub fn voice_pill_hide(app: AppHandle) {
    // It fades out of one and Beluga's window already shows another in it.
    if with(&app, |m| m.following) == Some(true) {
        return;
    }
    hold_escape(&app, false);
    hold_return(&app, false);
    if let Some(w) = app.get_webview_window(LABEL) {
        crate::popup::hide_quietly(&w);
    }
}

/// The words, where you were typing → `pasted`; `unsure` (sent, but no text box could be seen: on
/// the clipboard too); `copied` (it may not, or can't here: on the clipboard). `marked`: only where you
/// were when you stopped speaking (voice_pill_mark), else `moved`: on the clipboard.
#[tauri::command]
pub async fn voice_pill_paste(app: AppHandle, text: String, marked: bool) -> Result<&'static str, String> {
    hold_escape(&app, false);
    hold_return(&app, false);
    let copy = |app: &AppHandle| {
        app.clipboard()
            .write_text(text.clone())
            .map_err(|e| e.to_string())
    };
    let spot = with(&app, |m| m.spot.take()).flatten();
    if let (true, Some(then)) = (marked, spot) {
        let still = tauri::async_runtime::spawn_blocking(move || then.same(&put::spot()))
            .await
            .map_err(|e| e.to_string())?;
        if !still {
            return copy(&app).map(|()| "moved");
        }
    }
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
    use std::time::{Duration, Instant};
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
        fn CGEventSetFlags(event: Ref, flags: u64);
        fn CGEventPost(tap: u32, event: Ref);
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: Ref);
        fn CFEqual(a: Ref, b: Ref) -> u8;
        fn CFDataGetBytePtr(data: Ref) -> *const u8;
    }
    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        static kTISPropertyUnicodeKeyLayoutData: Ref;
        fn TISCopyCurrentKeyboardLayoutInputSource() -> Ref;
        fn TISGetInputSourceProperty(source: Ref, key: Ref) -> Ref;
        fn LMGetKbdType() -> u8;
        fn UCKeyTranslate(
            layout: *const u8,
            key: u16,
            action: u16,
            modifiers: u32,
            keyboard: u32,
            options: u32,
            dead: *mut u32,
            most: usize,
            length: *mut usize,
            text: *mut u16,
        ) -> i32;
    }

    const SOURCE_PRIVATE: i32 = -1;
    const SOURCE_SESSION: i32 = 0;
    const TAP_SESSION: u32 = 1;
    const COMMAND: u64 = 1 << 20;
    /// Shift, Control, Option, Command.
    const MODIFIERS: u64 = (1 << 17) | (1 << 18) | (1 << 19) | COMMAND;
    const KEY_V: u16 = 9;
    /// The app reads the clipboard after it gets the keys: this long for the words to show in its text box.
    const READS_IT: Duration = Duration::from_millis(900);
    const LOOKS_EVERY: Duration = Duration::from_millis(40);
    /// They showed: a moment more before the clipboard gets back what it had.
    const SETTLES: Duration = Duration::from_millis(150);

    /// A CoreFoundation object of ours, let go when dropped.
    struct Owned(Ref);
    impl Drop for Owned {
        fn drop(&mut self) {
            // SAFETY: made from a call that gave us our own reference, released once.
            unsafe { CFRelease(self.0) }
        }
    }

    fn attribute(element: &Owned, name: &str) -> Option<Owned> {
        let name = NSString::from_str(name);
        let mut value: Ref = std::ptr::null();
        // SAFETY: a live element; the name is a live NSString (a toll-free CFString).
        let got = unsafe {
            AXUIElementCopyAttributeValue(element.0, Retained::as_ptr(&name).cast(), &mut value)
        };
        (got == 0 && !value.is_null()).then_some(Owned(value))
    }

    /// The text box you're in: the focused element, when its selected text can be set.
    fn text_box() -> Option<Owned> {
        let element = focused()?;
        let selected = NSString::from_str("AXSelectedText");
        let mut settable = 0u8;
        // SAFETY: as in `attribute`.
        let asked = unsafe {
            AXUIElementIsAttributeSettable(
                element.0,
                Retained::as_ptr(&selected).cast(),
                &mut settable,
            )
        };
        (asked == 0 && settable != 0).then_some(element)
    }

    /// Where you're typing: the app in front, and in it the focused element when the app tells.
    pub struct Spot {
        app: Option<i32>,
        element: Option<Owned>,
    }
    // SAFETY: accessibility elements may be used from any thread; each is owned by one Spot.
    unsafe impl Send for Spot {}
    impl std::fmt::Debug for Spot {
        fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            f.debug_struct("Spot").field("app", &self.app).finish_non_exhaustive()
        }
    }
    impl Spot {
        /// The same app, and the same element in it (not told by both times: the app decides).
        pub fn same(&self, now: &Self) -> bool {
            self.app == now.app
                && match (&self.element, &now.element) {
                    // SAFETY: two live objects.
                    (Some(a), Some(b)) => unsafe { CFEqual(a.0, b.0) != 0 },
                    _ => true,
                }
        }
    }

    fn focused() -> Option<Owned> {
        // SAFETY: a new element of ours, checked before it's used.
        let system = unsafe { AXUIElementCreateSystemWide() };
        if system.is_null() {
            return None;
        }
        let system = Owned(system);
        // SAFETY: a live element.
        unsafe { AXUIElementSetMessagingTimeout(system.0, 0.25) };
        attribute(&system, "AXFocusedUIElement")
    }

    pub fn spot() -> Spot {
        let app = AnyClass::get(c"NSWorkspace").and_then(|class| {
            // SAFETY: NSWorkspace's own methods with the types they return; both may be asked from any thread.
            unsafe {
                let space: Option<Retained<AnyObject>> = msg_send![class, sharedWorkspace];
                let front: Option<Retained<AnyObject>> = msg_send![&*space?, frontmostApplication];
                let pid: i32 = msg_send![&*front?, processIdentifier];
                Some(pid)
            }
        });
        Spot { app, element: focused() }
    }

    /// How much text is in it and where its cursor is: words that arrive change one of them.
    struct Look([Option<Owned>; 2]);
    impl Look {
        fn at(element: &Owned) -> Self {
            Self(["AXNumberOfCharacters", "AXSelectedTextRange"].map(|n| attribute(element, n)))
        }
        /// Something both times could tell is another now.
        fn differs(&self, now: &Self) -> bool {
            self.0.iter().zip(&now.0).any(|(a, b)| match (a, b) {
                // SAFETY: two live objects.
                (Some(a), Some(b)) => unsafe { CFEqual(a.0, b.0) == 0 },
                _ => false,
            })
        }
    }

    /// The key that is V with ⌘ on your keyboard's layout (on Dvorak it's another one). Main thread only.
    fn key_v() -> u16 {
        /// UCKeyTranslate's: a key going down, ⌘ held, no dead keys.
        const DOWN: u16 = 0;
        const WITH_COMMAND: u32 = 1;
        const NO_DEAD_KEYS: u32 = 1;
        // SAFETY: the layout's data lives as long as its source, which is released after the last use.
        unsafe {
            let source = TISCopyCurrentKeyboardLayoutInputSource();
            if source.is_null() {
                return KEY_V;
            }
            let source = Owned(source);
            let data = TISGetInputSourceProperty(source.0, kTISPropertyUnicodeKeyLayoutData);
            if data.is_null() {
                return KEY_V;
            }
            let layout = CFDataGetBytePtr(data);
            let keyboard = u32::from(LMGetKbdType());
            let is_v = |key: u16| {
                let (mut dead, mut length, mut text) = (0u32, 0usize, [0u16; 4]);
                let done = UCKeyTranslate(
                    layout, key, DOWN, WITH_COMMAND, keyboard, NO_DEAD_KEYS, &mut dead,
                    text.len(), &mut length, text.as_mut_ptr(),
                );
                done == 0 && length == 1 && text[0] == u16::from(b'v')
            };
            if is_v(KEY_V) {
                return KEY_V;
            }
            (0..50).find(|k| is_v(*k)).unwrap_or(KEY_V)
        }
    }

    /// ⌘V, as plain keys. Never with the letter set on them (CGEventKeyboardSetUnicodeString): an app
    /// then doesn't take them for its Paste, and nothing happens.
    fn press_paste() {
        let key = key_v();
        // SAFETY: events and their source are created and released here.
        unsafe {
            let source = CGEventSourceCreate(SOURCE_PRIVATE);
            for down in [true, false] {
                let event = CGEventCreateKeyboardEvent(source, key, down);
                if event.is_null() {
                    continue;
                }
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
        let element = text_box();
        let before = element.as_ref().map(Look::at);
        let (done, wait) = mpsc::channel();
        let words = text.to_owned();
        let asked = app.run_on_main_thread(move || {
            let kept = swap(&words);
            if kept.is_some() {
                press_paste();
            }
            let _ = done.send(kept.map(|(kept, count)| (MainOnly(kept), count)));
        });
        if asked.is_err() {
            return Put::No;
        }
        let Ok(Some((kept, count))) = wait.recv_timeout(Duration::from_secs(2)) else {
            return Put::No;
        };
        // Only words seen to arrive are sure: else they stay on the clipboard, for you to paste.
        let end = Instant::now() + READS_IT;
        let mut arrived = false;
        while !arrived && Instant::now() < end {
            std::thread::sleep(LOOKS_EVERY);
            arrived = match (&element, &before) {
                (Some(e), Some(b)) => b.differs(&Look::at(e)),
                _ => false,
            };
        }
        if !arrived {
            return Put::Unsure;
        }
        std::thread::sleep(SETTLES);
        let _ = app.run_on_main_thread(move || {
            let kept = kept;
            give_back(&kept.0, count);
        });
        Put::Sure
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
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, GetGUIThreadInfo, GUITHREADINFO,
    };

    /// Where you're typing: the window in front, and the control in it with the keyboard.
    #[derive(Debug, PartialEq, Eq)]
    pub struct Spot(isize, isize);
    impl Spot {
        pub fn same(&self, now: &Self) -> bool {
            self == now
        }
    }
    pub fn spot() -> Spot {
        // SAFETY: a zeroed GUITHREADINFO with its size set, as the call takes it; the rest only reads.
        unsafe {
            let mut info: GUITHREADINFO = std::mem::zeroed();
            info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
            let _ = GetGUIThreadInfo(0, &mut info);
            Spot(GetForegroundWindow() as isize, info.hwndFocus as isize)
        }
    }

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

    /// Nothing is ever put there, so there's no place to keep.
    #[derive(Debug)]
    pub struct Spot;
    impl Spot {
        pub fn same(&self, _now: &Self) -> bool {
            true
        }
    }
    pub fn spot() -> Spot {
        Spot
    }

    pub fn there(_app: &AppHandle, _text: &str) -> Put {
        Put::No
    }
}

#[cfg(test)]
mod tests {
    use super::Look;

    #[test]
    fn stays_on_the_screen_wherever_it_is_put() {
        for top in [false, true] {
            for across in [0.0, 0.5, 1.0] {
                for (lift, scale) in [(0.0, 0.8), (0.4, 1.6), (9.0, 9.0)] {
                    let look = Look { top, across, lift, scale };
                    let (w, h) = look.size();
                    let (x, y) = look.at(1440.0, 860.0);
                    assert!(x >= 0.0 && x + w <= 1440.0, "{look:?} x {x}");
                    assert!(y >= 0.0 && y + h <= 860.0, "{look:?} y {y}");
                }
            }
        }
    }
}
