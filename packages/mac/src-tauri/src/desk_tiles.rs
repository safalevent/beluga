//! A dashboard's tiles on the desktop, put there with one click (BLG-1797): each is a small window
//! of its own that lies on the desktop, under every other window, and shows the tile as it is now.
//!
//! Which tiles lie there is the dashboard's to say (a tile's `desktop`), so a sentinel can put one
//! there when you ask it to; it and what the tile shows come in the snapshot the daemon keeps for
//! the widgets (widgets.rs): words only, never a source or a key. This side owns the windows, where
//! you left them (`~/.beluga/desk-tiles.json`) and what a click on them does; the page
//! (src/desktile) only draws. macOS's own widgets (packages/mac/widgets) stay as the other way.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

/// Every tile's window is `desk-tile-<its place in the list's words>` (capabilities/desk-tile.json).
pub const PREFIX: &str = "desk-tile-";
/// The card and see-through room around it for its shadow (desktile.module.css keeps the same).
const ROOM: f64 = 12.0;
const SMALL: (f64, f64) = (168.0, 168.0);
const WIDE: (f64, f64) = (344.0, 168.0);
/// Between two tiles, and from the screen's edge, where the first ones go.
const GAP: f64 = 12.0;
/// More than this is not a desktop anymore.
const MOST: usize = 24;
/// Spots remembered, also of tiles that aren't there now: one that comes back goes where it was.
const KEPT: usize = 100;

/// One tile on the desktop.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Placed {
    /// "<dashboard>/<tile>", as the snapshot names it.
    id: String,
    /// The window's top left, in points on the whole desktop.
    x: f64,
    y: f64,
    #[serde(default)]
    wide: bool,
}

#[derive(Debug, Default)]
pub struct DeskTilesState {
    /// Where each was left, read from disk the first time.
    placed: Mutex<Option<Vec<Placed>>>,
    /// Bumped on each move: only the last one in a short while is written down.
    moves: AtomicU64,
}

/// What a tile's page is told: its words now (none: it is on no dashboard anymore), and its size.
#[derive(Debug, Clone, Serialize)]
pub struct Shown {
    tile: Option<serde_json::Value>,
    wide: bool,
}

fn file() -> PathBuf {
    crate::daemon::beluga_home().join("desk-tiles.json")
}

fn snapshot() -> Option<serde_json::Value> {
    let text = std::fs::read_to_string(crate::widgets::tiles()).ok()?;
    serde_json::from_str(&text).ok()
}

/// The tiles a dashboard wants on the desktop: their ids, and whether each starts wide (a chart, a text).
pub fn wanted(snapshot: &serde_json::Value) -> Vec<(String, bool)> {
    let Some(tiles) = snapshot.get("tiles").and_then(|t| t.as_array()) else {
        return Vec::new();
    };
    tiles
        .iter()
        .filter(|t| t.get("desktop").and_then(|d| d.as_bool()) == Some(true))
        .filter_map(|t| {
            let id = t.get("id")?.as_str()?.to_owned();
            let number = t.get("kind").and_then(|k| k.as_str()) == Some("number");
            Some((id, !number))
        })
        .take(MOST)
        .collect()
}

/// A tile's words in the snapshot.
fn words_of(snapshot: &serde_json::Value, id: &str) -> Option<serde_json::Value> {
    snapshot
        .get("tiles")?
        .as_array()?
        .iter()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id))
        .cloned()
}

/// A window's label may hold only some characters: every other one as its number, so two tiles never share one.
pub fn label_of(id: &str) -> String {
    let safe: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_string()
            } else {
                format!("_{:x}_", u32::from(c))
            }
        })
        .collect();
    format!("{PREFIX}{safe}")
}

const fn size_of(wide: bool) -> (f64, f64) {
    let (w, h) = if wide { WIDE } else { SMALL };
    (w + 2.0 * ROOM, h + 2.0 * ROOM)
}

/// A screen's usable part, in points.
#[derive(Debug, Clone, Copy)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// The first free spot from the top right, going down and then to the left, as macOS lays widgets.
pub fn free_spot(area: Area, taken: &[Placed], wide: bool) -> (f64, f64) {
    let (w, h) = size_of(wide);
    let step = 20.0;
    let mut x = area.x + area.w - w - GAP;
    while x >= area.x {
        let mut y = area.y + GAP;
        while y + h <= area.y + area.h {
            let hits = taken.iter().any(|p| {
                let (pw, ph) = size_of(p.wide);
                // The see-through room of two neighbours may overlap, their cards not.
                x + w - ROOM > p.x + ROOM
                    && x + ROOM < p.x + pw - ROOM
                    && y + h - ROOM > p.y + ROOM
                    && y + ROOM < p.y + ph - ROOM
            });
            if !hits {
                return (x, y);
            }
            y += step;
        }
        x -= step;
    }
    (area.x + GAP, area.y + GAP)
}

fn with<R: Runtime, T>(app: &AppHandle<R>, f: impl FnOnce(&mut Vec<Placed>) -> T) -> Option<T> {
    let state = app.try_state::<DeskTilesState>()?;
    let mut placed = state
        .placed
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let placed = placed.get_or_insert_with(|| {
        std::fs::read_to_string(file())
            .ok()
            .and_then(|t| serde_json::from_str::<Vec<Placed>>(&t).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|p| p.x.is_finite() && p.y.is_finite())
            .take(KEPT)
            .collect()
    });
    Some(f(placed))
}

/// Written beside the file first, so a stop halfway never leaves half a list.
fn save<R: Runtime>(app: &AppHandle<R>) {
    let Some(placed) = with(app, |p| p.clone()) else {
        return;
    };
    let Ok(text) = serde_json::to_string(&placed) else {
        return;
    };
    let tmp = file().with_extension("json.tmp");
    if std::fs::write(&tmp, text).is_ok() {
        let _ = std::fs::rename(&tmp, file());
    }
}

fn areas<R: Runtime>(app: &AppHandle<R>) -> Vec<Area> {
    let area = |m: &tauri::Monitor| {
        let scale = m.scale_factor();
        let work = m.work_area();
        let pos = work.position.to_logical::<f64>(scale);
        let size = work.size.to_logical::<f64>(scale);
        Area {
            x: pos.x,
            y: pos.y,
            w: size.width,
            h: size.height,
        }
    };
    // The screen Beluga is on first: that is where you look for what you just put down.
    let here = app
        .get_webview_window("main")
        .and_then(|w| w.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    here.iter()
        .map(area)
        .chain(
            app.available_monitors()
                .unwrap_or_default()
                .iter()
                .map(area),
        )
        .collect()
}

/// Whether enough of it is on a screen to be seen and dragged.
fn on_a_screen(areas: &[Area], p: &Placed) -> bool {
    let (w, h) = size_of(p.wide);
    let (cx, cy) = (p.x + w / 2.0, p.y + h / 2.0);
    areas
        .iter()
        .any(|a| cx >= a.x && cx < a.x + a.w && cy >= a.y && cy < a.y + a.h)
}

/// On a Mac: over the wallpaper and its icons, under every window, on every Space, and left where
/// it is when you show the desktop. The system's own level for the icons, and one over it.
#[cfg(target_os = "macos")]
fn lie_on_desktop<R: Runtime>(window: &WebviewWindow<R>) {
    use objc2::msg_send;
    use objc2::runtime::AnyObject;
    /// kCGDesktopIconWindowLevel + 1.
    const LEVEL: isize = -2_147_483_602;
    /// canJoinAllSpaces, stationary, ignoresCycle, fullScreenNone.
    const BEHAVIOR: usize = (1 << 0) | (1 << 4) | (1 << 6) | (1 << 9);
    let Ok(ptr) = window.ns_window() else {
        return;
    };
    let ns = ptr.cast::<AnyObject>();
    if ns.is_null() {
        return;
    }
    // SAFETY: `ns` is this window's live NSWindow, and this runs on the main thread.
    unsafe {
        let _: () = msg_send![ns, setCollectionBehavior: BEHAVIOR];
        let _: () = msg_send![ns, setLevel: LEVEL];
        let _: () = msg_send![ns, setHidesOnDeactivate: false];
        // ⌘H hides Beluga, not what lies on your desktop.
        let _: () = msg_send![ns, setCanHide: false];
    }
}

/// A tile's window, made where it belongs.
fn open<R: Runtime>(app: &AppHandle<R>, tile: &Placed) -> tauri::Result<()> {
    let label = label_of(&tile.id);
    if app.get_webview_window(&label).is_some() {
        return Ok(());
    }
    let (w, h) = size_of(tile.wide);
    let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App("desktile.html".into()))
        .title("Beluga tile")
        .inner_size(w, h)
        .position(tile.x, tile.y)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .closable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_bottom(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        // Never the key window: it is there to look at.
        .focusable(false)
        .visible(false);
    #[cfg(target_os = "macos")]
    let builder = builder.accept_first_mouse(true);
    // WebView2 started as every Beluga window starts it (src/media_access.rs).
    let builder = builder.additional_browser_args(crate::media_access::WEBVIEW2_ARGS);
    let window = crate::menu::without_menu_bar(app, builder).build()?;
    #[cfg(target_os = "macos")]
    {
        let on = window.clone();
        let _ = app.run_on_main_thread(move || {
            lie_on_desktop(&on);
            crate::popup::never_activate(&on);
        });
    }
    crate::menu::drop_menu_bar(&window);
    let handle = app.clone();
    let id = tile.id.clone();
    window.on_window_event(move |e| {
        if let tauri::WindowEvent::Moved(_) = e {
            moved(&handle, &id);
        }
    });
    crate::popup::show_quietly(&window);
    Ok(())
}

/// It was dragged: kept now, written down a moment after it stops.
fn moved<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let Some(window) = app.get_webview_window(&label_of(id)) else {
        return;
    };
    let Ok(pos) = window.outer_position() else {
        return;
    };
    let pos = pos.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
    let changed = with(app, |all| {
        let Some(p) = all.iter_mut().find(|p| p.id == id) else {
            return false;
        };
        let changed = (p.x - pos.x).abs() > 0.5 || (p.y - pos.y).abs() > 0.5;
        (p.x, p.y) = (pos.x, pos.y);
        changed
    });
    if changed != Some(true) {
        return;
    }
    let Some(state) = app.try_state::<DeskTilesState>() else {
        return;
    };
    let this = state.moves.fetch_add(1, Ordering::Relaxed) + 1;
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        let latest = app
            .try_state::<DeskTilesState>()
            .is_some_and(|s| s.moves.load(Ordering::Relaxed) == this);
        if latest {
            save(&app);
        }
    });
}

/// As the dashboards say now: a window for each tile that belongs here, in the spot it was left or
/// the first free one, and none for the others. On start, and when the snapshot changes (widgets.rs).
pub fn refresh<R: Runtime>(app: &AppHandle<R>) {
    // Not readable just now (it is being written, or there is none yet): all stays as it is.
    let Some(snapshot) = snapshot() else { return };
    let wanted = wanted(&snapshot);
    let here = areas(app);
    let ids: Vec<&String> = wanted.iter().map(|(id, _)| id).collect();
    let shown: Vec<Placed> = with(app, |all| {
        let mut shown: Vec<Placed> = Vec::new();
        for (id, wide) in &wanted {
            let was = all.iter().find(|p| p.id == *id).cloned();
            let kept = was.clone().filter(|p| on_a_screen(&here, p));
            let tile = kept.unwrap_or_else(|| {
                let wide = was.map_or(*wide, |p| p.wide);
                let others: Vec<Placed> = all
                    .iter()
                    .filter(|p| p.id != *id && ids.contains(&&p.id))
                    .cloned()
                    .collect();
                let (x, y) = here
                    .first()
                    .map_or((80.0, 80.0), |a| free_spot(*a, &others, wide));
                Placed {
                    id: id.clone(),
                    x,
                    y,
                    wide,
                }
            });
            all.retain(|p| p.id != *id);
            all.push(tile.clone());
            shown.push(tile);
        }
        let over = all.len().saturating_sub(KEPT);
        all.drain(..over);
        shown
    })
    .unwrap_or_default();
    let labels: Vec<String> = shown.iter().map(|p| label_of(&p.id)).collect();
    for (label, window) in app.webview_windows() {
        if label.starts_with(PREFIX) && !labels.contains(&label) {
            let _ = window.destroy();
        }
    }
    let mut made = false;
    for p in &shown {
        if app.get_webview_window(&label_of(&p.id)).is_none() {
            made |= open(app, p).is_ok();
        } else {
            tell(app, &snapshot, p);
        }
    }
    if made {
        save(app);
    }
}

fn tell<R: Runtime>(app: &AppHandle<R>, snapshot: &serde_json::Value, p: &Placed) {
    let shown = Shown {
        tile: words_of(snapshot, &p.id),
        wide: p.wide,
    };
    let _ = app.emit_to(label_of(&p.id), "desk-tile", shown);
}

/// The tiles you left on the desktop, back where they were. On a thread of its own: making a window
/// waits for the main one.
pub fn start<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || refresh(&app));
}

/// Which tile a window is.
fn tile_of<R: Runtime>(app: &AppHandle<R>, window: &WebviewWindow<R>) -> Option<Placed> {
    with(app, |all| {
        all.iter()
            .find(|p| label_of(&p.id) == window.label())
            .cloned()
    })
    .flatten()
}

/// Take this tile off the desktop: it goes from sight now, and the dashboard is told, by the main
/// window, that it doesn't belong here anymore (it stays on the dashboard).
#[tauri::command]
pub fn desk_tile_remove(app: AppHandle, window: WebviewWindow) {
    let Some(p) = tile_of(&app, &window) else {
        return;
    };
    crate::popup::hide_quietly(&window);
    let _ = app.emit_to("main", "desk-tile-off", p.id);
}

/// What this window shows (asked once its page has loaded).
#[tauri::command]
pub fn desk_tile_state(app: AppHandle, window: WebviewWindow) -> Option<Shown> {
    let p = tile_of(&app, &window)?;
    Some(Shown {
        tile: snapshot().and_then(|s| words_of(&s, &p.id)),
        wide: p.wide,
    })
}

/// Small or wide.
#[tauri::command]
pub fn desk_tile_size(app: AppHandle, window: WebviewWindow, wide: bool) {
    let Some(p) = tile_of(&app, &window) else {
        return;
    };
    let (was, _) = size_of(p.wide);
    let (w, h) = size_of(wide);
    // On the right half of its screen it grows to the left, so it never runs off.
    let right = areas(&app)
        .iter()
        .find(|a| p.x >= a.x && p.x < a.x + a.w)
        .is_some_and(|a| p.x + was / 2.0 > a.x + a.w / 2.0);
    let x = if right { p.x + was - w } else { p.x };
    with(&app, |all| {
        if let Some(q) = all.iter_mut().find(|q| q.id == p.id) {
            (q.x, q.wide) = (x, wide);
        }
    });
    let _ = window.set_size(LogicalSize::new(w, h));
    let _ = window.set_position(LogicalPosition::new(x, p.y));
    save(&app);
    if let Some(s) = snapshot() {
        tell(&app, &s, &Placed { x, wide, ..p });
    }
}

/// You're dragging it: the system moves it with the pointer, and it stays where you leave it.
#[tauri::command]
pub fn desk_tile_drag(window: WebviewWindow) {
    let _ = window.start_dragging();
}

/// A click: Beluga comes forward on its dashboard, with the tile marked.
#[tauri::command]
pub fn desk_tile_open(app: AppHandle, window: WebviewWindow) {
    let Some(p) = tile_of(&app, &window) else {
        return;
    };
    crate::focus_main(&app);
    let url = snapshot()
        .and_then(|s| words_of(&s, &p.id))
        .and_then(|t| t.get("url").and_then(|u| u.as_str()).map(str::to_owned))
        .unwrap_or_else(|| "beluga://sentinel".into());
    let _ = app.emit("deep-link", url);
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Area = Area {
        x: 0.0,
        y: 25.0,
        w: 1440.0,
        h: 800.0,
    };

    fn at(id: &str, (x, y): (f64, f64), wide: bool) -> Placed {
        Placed {
            id: id.into(),
            x,
            y,
            wide,
        }
    }

    #[test]
    fn two_tiles_never_share_a_window() {
        assert_eq!(label_of("a/b"), "desk-tile-a_2f_b");
        assert_ne!(label_of("a/b"), label_of("a-b"));
        assert!(label_of("dash/tile 1é")
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'));
    }

    #[test]
    fn the_first_goes_top_right_and_the_next_under_it_never_over_it() {
        let first = at("1", free_spot(AREA, &[], false), false);
        assert!(first.x + size_of(false).0 <= AREA.w && first.x > AREA.w / 2.0);
        let mut placed = vec![first.clone()];
        for i in 2..=8 {
            let p = at(&i.to_string(), free_spot(AREA, &placed, i % 2 == 0), i % 2 == 0);
            assert!(on_a_screen(&[AREA], &p));
            for q in &placed {
                let ((pw, ph), (qw, qh)) = (size_of(p.wide), size_of(q.wide));
                let over = p.x + pw - ROOM > q.x + ROOM
                    && p.x + ROOM < q.x + qw - ROOM
                    && p.y + ph - ROOM > q.y + ROOM
                    && p.y + ROOM < q.y + qh - ROOM;
                assert!(!over, "{p:?} over {q:?}");
            }
            placed.push(p);
        }
        assert!(placed[1].y > first.y);
    }

    #[test]
    fn a_tile_left_on_a_screen_that_is_gone_is_not_on_one() {
        assert!(on_a_screen(&[AREA], &at("1", (100.0, 100.0), false)));
        assert!(!on_a_screen(&[AREA], &at("1", (2000.0, 100.0), false)));
    }

    #[test]
    fn only_tiles_a_dashboard_wants_there_lie_on_the_desktop() {
        let snap = serde_json::json!({ "tiles": [
            { "id": "a/1", "kind": "number", "desktop": true },
            { "id": "a/2", "kind": "chart" },
            { "id": "a/3", "kind": "text", "desktop": true },
        ] });
        assert_eq!(wanted(&snap), vec![("a/1".to_owned(), false), ("a/3".to_owned(), true)]);
        assert!(wanted(&serde_json::json!({})).is_empty());
    }

    #[test]
    fn a_tiles_words_come_by_its_id() {
        let snap = serde_json::json!({ "version": 1, "tiles": [{ "id": "a/1", "title": "One" }, { "id": "a/2", "title": "Two" }] });
        assert_eq!(words_of(&snap, "a/2").unwrap()["title"], "Two");
        assert!(words_of(&snap, "a/3").is_none());
        assert!(words_of(&serde_json::json!({}), "a/1").is_none());
    }
}
