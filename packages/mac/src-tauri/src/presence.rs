//! Whether you are at the computer: how long its keyboard and mouse rest, and whether its screen is
//! locked. Only how long ago the last input was, never what it was; none of it asks for a permission.

use serde::Serialize;

#[derive(Serialize)]
pub struct Presence {
    /// Seconds since the last input anywhere; `None` where the system can't say.
    idle: Option<f64>,
    /// The screen is locked (`false` where the system can't say).
    locked: bool,
}

/// Seconds since you last used the keyboard, mouse or trackpad anywhere on the computer (for Away
/// when idle); `None` where the system can't say. Async, with the one below: Linux asks over D-Bus,
/// which must not hold the main thread.
#[tauri::command(async)]
pub fn system_idle_seconds() -> Option<f64> {
    idle_seconds()
}

/// Is somebody there to see a whale come by (sentinel/bot/Visitor.tsx)?
#[tauri::command(async)]
pub fn computer_presence() -> Presence {
    Presence {
        idle: idle_seconds(),
        locked: locked(),
    }
}

#[cfg(target_os = "macos")]
mod system {
    use std::ffi::{c_char, c_void};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
        fn CGSessionCopyCurrentDictionary() -> *const c_void;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(alloc: *const c_void, text: *const c_char, encoding: u32) -> *const c_void;
        fn CFDictionaryGetValue(dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFRelease(what: *const c_void);
        static kCFBooleanTrue: *const c_void;
    }
    const UTF8: u32 = 0x0800_0100;

    pub fn idle_seconds() -> Option<f64> {
        // The combined session state (0) and any input event (all bits set): what macOS itself
        // uses for idle time. SAFETY: a pure query with plain-number arguments.
        let secs = unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) };
        secs.is_finite().then_some(secs)
    }

    /// The session's dictionary has this key, true, only while its screen is locked.
    pub fn locked() -> bool {
        // SAFETY: both created objects are checked and released once; the value is only compared.
        unsafe {
            let session = CGSessionCopyCurrentDictionary();
            if session.is_null() {
                return false;
            }
            let key = CFStringCreateWithCString(std::ptr::null(), c"CGSSessionScreenIsLocked".as_ptr(), UTF8);
            let locked = !key.is_null() && CFDictionaryGetValue(session, key) == kCFBooleanTrue;
            if !key.is_null() {
                CFRelease(key);
            }
            CFRelease(session);
            locked
        }
    }
}

#[cfg(windows)]
mod system {
    use windows_sys::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop, DESKTOP_SWITCHDESKTOP};
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    /// The last input anywhere in this session, against the time since Windows started (both wrap
    /// after 49 days, together).
    pub fn idle_seconds() -> Option<f64> {
        let mut info = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        // SAFETY: a struct of the size the call is told, and a pure query.
        if unsafe { GetLastInputInfo(&mut info) } == 0 {
            return None;
        }
        // SAFETY: a pure query.
        let ms = unsafe { GetTickCount() }.wrapping_sub(info.dwTime);
        Some(f64::from(ms) / 1000.0)
    }

    /// While it is locked, the keyboard belongs to Windows' own desktop, which no app may open.
    pub fn locked() -> bool {
        // SAFETY: a handle that is checked, and closed once.
        unsafe {
            let desktop = OpenInputDesktop(0, 0, DESKTOP_SWITCHDESKTOP);
            if desktop.is_null() {
                return true;
            }
            CloseDesktop(desktop);
            false
        }
    }
}

#[cfg(target_os = "linux")]
mod system {
    use gtk::gio::{self, prelude::*};
    use gtk::glib::{Variant, VariantTy};
    use x11rb::connection::Connection;
    use x11rb::protocol::screensaver::ConnectionExt;

    const TIMEOUT_MS: i32 = 500;

    fn ask(bus: gio::BusType, name: &str, path: &str, interface: &str, method: &str, args: Option<&Variant>, reply: &str) -> Option<Variant> {
        gio::bus_get_sync(bus, gio::Cancellable::NONE)
            .ok()?
            .call_sync(Some(name), path, interface, method, args, VariantTy::new(reply).ok(), gio::DBusCallFlags::NO_AUTO_START, TIMEOUT_MS, gio::Cancellable::NONE)
            .ok()
    }

    /// GNOME says it on X11 and Wayland. Any other desktop: X11's own count. On Wayland without
    /// GNOME nobody tells an app (X11's count there only knows X11 windows): `None`.
    pub fn idle_seconds() -> Option<f64> {
        let gnome = ask(gio::BusType::Session, "org.gnome.Mutter.IdleMonitor", "/org/gnome/Mutter/IdleMonitor/Core", "org.gnome.Mutter.IdleMonitor", "GetIdletime", None, "(t)");
        if let Some(ms) = gnome.and_then(|v| v.child_value(0).get::<u64>()) {
            return Some(ms as f64 / 1000.0);
        }
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            return None;
        }
        x11_idle_ms().map(|ms| f64::from(ms) / 1000.0)
    }

    fn x11_idle_ms() -> Option<u32> {
        let (x, screen) = x11rb::connect(None).ok()?;
        let root = x.setup().roots.get(screen)?.root;
        let info = x.screensaver_query_info(root).ok()?.reply().ok()?;
        Some(info.ms_since_user_input)
    }

    /// systemd's word for it, which GNOME and KDE set.
    pub fn locked() -> bool {
        let args = ("org.freedesktop.login1.Session", "LockedHint").to_variant();
        ask(gio::BusType::System, "org.freedesktop.login1", "/org/freedesktop/login1/session/auto", "org.freedesktop.DBus.Properties", "Get", Some(&args), "(v)")
            .and_then(|v| v.child_value(0).as_variant())
            .and_then(|v| v.get::<bool>())
            .unwrap_or(false)
    }
}

pub use system::{idle_seconds, locked};
