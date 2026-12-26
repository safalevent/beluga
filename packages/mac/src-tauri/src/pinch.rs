//! Pinch to zoom on Linux and Windows touchpads: the page gets it, and the window never zooms.
//! (macOS: WebKit already tells the page.) The page's side is packages/mac/src/lib/touchpad-pinch.ts.
//!
//! Windows. WebView2 sends a pinch to the page (as Ctrl+wheel) only while its pinch zoom is on, and
//! Tauri turns that off by default. `zoomHotkeysEnabled` in tauri.windows.conf.json turns it on
//! before the page loads (a later change waits for the next page), and with it the zoom of Ctrl +,
//! Ctrl - and Ctrl+wheel, which `install` turns back off: those are Beluga's own.
//!
//! Linux. WebKitGTK takes a touchpad's pinch for itself, magnifies the whole window and tells the
//! page nothing. `install` sees the pinch before WebKit's gesture does, keeps it, and sends the page
//! each step. A touch screen's fingers are other events, and stay WebKit's.

/// One step of a pinch, as the page's wheel event has it (touchpad-pinch.ts `PinchPayload`).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    delta_y: f64,
    x: f64,
    y: f64,
}

/// The wheel distance for a pinch going from one scale to the next: Chromium's own rule, so both
/// systems feel the same. Fingers apart (a growing scale) is negative, as scrolling up is.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn wheel_delta(from: f64, to: f64) -> Option<f64> {
    let delta = -100.0 * (to / from).ln();
    (from > 0.0 && to > 0.0 && delta.is_finite() && delta != 0.0).then_some(delta)
}

#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) {
    let _ = window.with_webview(|webview| {
        // SAFETY: with_webview runs this on the main thread with the window's live WebView2.
        let done = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|core| core.Settings())
                .and_then(|settings| settings.SetIsZoomControlEnabled(false))
        };
        if let Err(err) = done {
            eprintln!("pinch: could not turn the window's own zoom off: {err}");
        }
    });
}

#[cfg(target_os = "linux")]
pub fn install(window: &tauri::WebviewWindow) {
    use gtk::gdk::{self, ffi};
    use gtk::glib::Propagation;
    use gtk::prelude::WidgetExt;
    use std::cell::Cell;
    use tauri::Emitter;

    let page = window.clone();
    let _ = window.with_webview(move |webview| {
        // The scale of the step before: each event says how far the fingers are since they began.
        let last = Cell::new(1.0);
        webview.inner().connect_event(move |_, event| {
            let Some(pinch) = event.downcast_ref::<gdk::EventTouchpadPinch>() else {
                return Propagation::Proceed;
            };
            // The raw phase: the binding's `is_phase` can't tell an update from the end.
            match i32::from(AsRef::<ffi::GdkEventTouchpadPinch>::as_ref(pinch).phase) {
                ffi::GDK_TOUCHPAD_GESTURE_PHASE_BEGIN => last.set(1.0),
                ffi::GDK_TOUCHPAD_GESTURE_PHASE_UPDATE => {
                    let scale = pinch.scale();
                    if let Some(delta_y) = wheel_delta(last.get(), scale) {
                        last.set(scale);
                        let (x, y) = pinch.position();
                        let _ = page.emit_to("main", "touchpad-pinch", Step { delta_y, x, y });
                    }
                }
                // The end says scale 1 whatever the fingers did: nothing to zoom by.
                _ => {}
            }
            // Kept from WebKit's own gesture, which would magnify the window.
            Propagation::Stop
        });
    });
}

#[cfg(test)]
mod tests {
    use super::{wheel_delta, Step};

    #[test]
    fn steps_of_a_pinch_add_up_to_the_whole_of_it() {
        let apart = wheel_delta(1.0, 1.3).unwrap();
        let further = wheel_delta(1.3, 2.0).unwrap();
        assert!(apart < 0.0 && further < 0.0);
        assert!((apart + further - wheel_delta(1.0, 2.0).unwrap()).abs() < 1e-9);
        assert!(wheel_delta(1.0, 0.5).unwrap() > 0.0);
    }

    #[test]
    fn a_still_or_broken_scale_is_no_step() {
        assert_eq!(wheel_delta(1.2, 1.2), None);
        assert_eq!(wheel_delta(1.0, 0.0), None);
        assert_eq!(wheel_delta(1.0, f64::NAN), None);
    }

    #[test]
    fn the_page_reads_the_names_it_expects() {
        let step = serde_json::to_value(Step {
            delta_y: -2.0,
            x: 3.0,
            y: 4.0,
        })
        .unwrap();
        assert_eq!(
            step,
            serde_json::json!({ "deltaY": -2.0, "x": 3.0, "y": 4.0 })
        );
    }

    #[test]
    fn the_windows_window_may_pinch() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
        assert_eq!(config["app"]["windows"][0]["zoomHotkeysEnabled"], true);
    }
}
