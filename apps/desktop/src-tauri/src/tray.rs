//! System tray: icon variants, tooltip, menu (Open / Mute notifications / Quit) and
//! the unread badge (tray icon, Windows taskbar overlay, macOS dock badge).

use crate::{settings, shell, MAIN_WINDOW};
use serde::Deserialize;
use std::cell::Cell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;

use crate::rt::{AppHandle, Rt};

const TRAY_ID: &str = "main";

/// Themed app icon (PNG) chosen in the web UI; replaces the plain tray icon when set.
static THEMED_ICON: Mutex<Option<Vec<u8>>> = Mutex::new(None);

/// The last unread counts from `set_unread`, so changing the themed icon can re-derive the
/// tray icon instead of overwriting an unread/mention icon with the plain one
static UNREAD: Mutex<(u32, u32)> = Mutex::new((0, 0));

/// The icon bytes last given to the tray. `set_unread` fires on every count change (a burst
/// while the first sync lands), and on Linux each `set_icon` rewrites the icon PNG the panel
/// reads by path; replacing it that often can make the panel drop the item when it reads
/// during a rewrite. Only an actual variant change touches the tray icon.
static SHOWN_ICON: Mutex<Option<Vec<u8>>> = Mutex::new(None);

const ICON_NORMAL: &[u8] = include_bytes!("../icons/tray/tray.png");
const ICON_UNREAD: &[u8] = include_bytes!("../icons/tray/tray-unread.png");
const ICON_MENTION: &[u8] = include_bytes!("../icons/tray/tray-mention.png");

/// The menu and tooltip texts. The web app sends them in its language (`set_tray_labels`);
/// `{name}` stands for the app's name and `{count}` for a number.
#[derive(Clone, Deserialize)]
pub struct TrayLabels {
    open: String,
    mute: String,
    quit: String,
    unread: String,
    mentions: String,
}

impl Default for TrayLabels {
    fn default() -> Self {
        Self {
            open: "Open {name}".into(),
            mute: "Mute notifications".into(),
            quit: "Quit {name}".into(),
            unread: "{count} unread".into(),
            mentions: "{count} with mentions".into(),
        }
    }
}

impl TrayLabels {
    fn tooltip(&self, name: &str, total: u32, highlight: u32) -> String {
        let count = |label: &str, n: u32| label.replace("{count}", &n.to_string());
        let mut counts = Vec::new();
        if total > 0 {
            counts.push(count(&self.unread, total));
        }
        if highlight > 0 {
            counts.push(count(&self.mentions, highlight));
        }
        if counts.is_empty() {
            name.to_owned()
        } else {
            format!("{name} - {}", counts.join(", "))
        }
    }
}

static LABELS: Mutex<Option<TrayLabels>> = Mutex::new(None);

fn labels() -> TrayLabels {
    LABELS
        .lock()
        .ok()
        .and_then(|labels| labels.clone())
        .unwrap_or_default()
}

/// Handles kept so the menu can follow the "muted" setting and the app's language.
pub struct TrayMenu {
    open: MenuItem<Rt>,
    mute: CheckMenuItem<Rt>,
    quit: MenuItem<Rt>,
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let name = crate::dev::name(app);
    let muted = settings::get(app).notifications_muted;
    let labels = labels();
    let open_label = labels.open.replace("{name}", &name);
    let quit_label = labels.quit.replace("{name}", &name);
    let open = MenuItem::with_id(app, "open", open_label, true, None::<&str>)?;
    let mute = CheckMenuItem::with_id(app, "mute", &labels.mute, true, muted, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &mute, &separator, &quit])?;

    let icon = crate::dev::window_icon()
        .unwrap_or_else(|| Image::from_bytes(ICON_NORMAL).expect("bundled tray icon"));

    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(name)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => shell::show_main_window(app),
            "mute" => {
                // The check mark has already flipped; persist whatever it shows now.
                if let Some(menu) = app.try_state::<TrayMenu>() {
                    let checked = menu.mute.is_checked().unwrap_or(false);
                    shell::apply_settings(
                        app,
                        &settings::SettingsPatch {
                            notifications_muted: Some(checked),
                            ..Default::default()
                        },
                    );
                }
            }
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event({
            let pressed = AtomicBool::new(false);
            move |tray, event| {
                let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state,
                    ..
                } = event
                else {
                    return;
                };
                if matches!(button_state, MouseButtonState::Down) {
                    pressed.store(true, Ordering::Relaxed);
                    return;
                }
                // The second release of a double click comes without a press
                if cfg!(windows) && !pressed.swap(false, Ordering::Relaxed) {
                    return;
                }
                shell::toggle_main_window(tray.app_handle());
            }
        });

    // On Linux the tray icon is a PNG on disk that the indicator loads by name. Keep it in the
    // app cache dir: under `$XDG_RUNTIME_DIR` or `/tmp` (when unset) a tmp cleanup deletes the file
    // and the icon vanishes from the bar until the next icon update.
    #[cfg(target_os = "linux")]
    let tray = match app.path().app_cache_dir() {
        Ok(dir) => tray.temp_dir_path(dir.join("tray-icon")),
        Err(_) => tray,
    };

    tray.build(app)?;

    // The build already shows this icon; record it so the first unread update does not
    // rewrite the same bytes (dev builds show their own window icon instead).
    if crate::dev::window_icon().is_none() {
        if let Ok(mut shown) = SHOWN_ICON.lock() {
            *shown = Some(ICON_NORMAL.to_vec());
        }
    }

    app.manage(TrayMenu { open, mute, quit });
    Ok(())
}

/// Reflect the persisted "muted" setting in the menu (when changed from the web UI).
pub fn sync_mute(app: &AppHandle, muted: bool) {
    if let Some(menu) = app.try_state::<TrayMenu>() {
        let _ = menu.mute.set_checked(muted);
    }
}

/// Runs a redraw, and once more when another one is asked for while it runs
#[derive(Default)]
struct Redraw {
    running: Cell<bool>,
    again: Cell<bool>,
}

impl Redraw {
    fn run(&self, draw: impl Fn()) {
        if self.running.replace(true) {
            self.again.set(true);
            return;
        }
        struct Running<'a>(&'a Cell<bool>);
        impl Drop for Running<'_> {
            fn drop(&mut self) {
                self.0.set(false);
            }
        }
        let _running = Running(&self.running);
        loop {
            self.again.set(false);
            draw();
            if !self.again.get() {
                break;
            }
        }
    }
}

thread_local! {
    static REDRAW: Redraw = Redraw::default();
}

/// Brings the tray's icon and tooltip in line with the state above. `tray-icon` panics when it is changed while a
/// change is still running, which happened during a page reload, so every change goes through [`Redraw`].
fn refresh(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || REDRAW.with(|redraw| redraw.run(|| draw(&handle))));
}

/// Mention and unread icons win, then the themed icon, then the plain one
fn draw(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let (total, highlight) = UNREAD.lock().map(|state| *state).unwrap_or((0, 0));
    let themed = THEMED_ICON.lock().ok().and_then(|t| t.clone());
    let bytes: &[u8] = if highlight > 0 {
        ICON_MENTION
    } else if total > 0 {
        ICON_UNREAD
    } else {
        themed.as_deref().unwrap_or(ICON_NORMAL)
    };
    let unchanged = matches!(SHOWN_ICON.lock(), Ok(last) if last.as_deref() == Some(bytes));
    if !unchanged {
        if let Ok(icon) = Image::from_bytes(bytes) {
            if tray.set_icon(Some(icon)).is_ok() {
                if let Ok(mut shown) = SHOWN_ICON.lock() {
                    *shown = Some(bytes.to_vec());
                }
            }
        }
    }
    let _ = tray.set_tooltip(Some(labels().tooltip(
        &crate::dev::name(app),
        total,
        highlight,
    )));
}

/// Update every unread indicator. `total` is the unread message count, `highlight` the
/// number of rooms with a mention (0 = plain unread).
pub fn set_unread(app: &AppHandle, total: u32, highlight: u32) {
    if let Ok(mut unread_state) = UNREAD.lock() {
        *unread_state = (total, highlight);
    }
    let mention = highlight > 0;
    let unread = total > 0 || mention;
    let shown = if total > 0 { total } else { highlight };

    refresh(app);

    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    #[cfg(windows)]
    {
        if unread {
            let rgba = crate::badge::overlay_rgba(shown, mention);
            let image = Image::new_owned(rgba, crate::badge::SIZE, crate::badge::SIZE);
            let _ = window.set_overlay_icon(Some(image));
        } else {
            let _ = window.set_overlay_icon(None);
        }
    }
    #[cfg(not(windows))]
    {
        // macOS dock badge (on Linux only some launchers honour this).
        let _ = window.set_badge_count(if unread { Some(i64::from(shown)) } else { None });
    }
}

/// Apply (or, with `None`, reset) the themed app icon on the window and the idle tray icon.
pub fn set_themed_icon(app: &AppHandle, png: Option<Vec<u8>>) {
    let image = png.as_deref().and_then(|b| Image::from_bytes(b).ok());
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let icon = image
            .clone()
            .or_else(crate::dev::window_icon)
            .or_else(|| app.default_window_icon().cloned());
        if let Some(icon) = icon {
            let _ = window.set_icon(icon);
        }
    }
    if let Ok(mut themed) = THEMED_ICON.lock() {
        *themed = png.filter(|_| image.is_some());
    }
    // Re-derive from the last unread counts: an unread/mention icon must survive an icon change
    refresh(app);
}

#[tauri::command]
pub fn set_app_icon(app: AppHandle, png: Option<Vec<u8>>) {
    set_themed_icon(&app, png);
}

/// The menu and tooltip in the web app's language
#[tauri::command]
pub fn set_tray_labels(app: AppHandle, labels: TrayLabels) {
    let name = crate::dev::name(&app);
    if let Some(menu) = app.try_state::<TrayMenu>() {
        let _ = menu.open.set_text(labels.open.replace("{name}", &name));
        let _ = menu.mute.set_text(&labels.mute);
        let _ = menu.quit.set_text(labels.quit.replace("{name}", &name));
    }
    if let Ok(mut current) = LABELS.lock() {
        *current = Some(labels);
    }
    refresh(&app);
}

#[cfg(test)]
mod tests {
    use super::{Redraw, TrayLabels};
    use std::cell::Cell;

    #[test]
    fn a_redraw_asked_for_during_a_redraw_runs_after_it() {
        let redraw = Redraw::default();
        let (depth, rounds) = (Cell::new(0), Cell::new(0));
        redraw.run(|| {
            depth.set(depth.get() + 1);
            assert_eq!(depth.get(), 1);
            rounds.set(rounds.get() + 1);
            if rounds.get() == 1 {
                redraw.run(|| panic!("ran inside the first one"));
            }
            depth.set(depth.get() - 1);
        });
        assert_eq!(rounds.get(), 2);
        redraw.run(|| rounds.set(rounds.get() + 1));
        assert_eq!(rounds.get(), 3);
    }

    #[test]
    fn a_panic_during_a_redraw_resets_running() {
        let redraw = Redraw::default();
        let panicked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            redraw.run(|| {
                redraw.run(|| panic!("ran inside the panicking one"));
                panic!("draw failed");
            });
        }));
        assert!(panicked.is_err());
        assert!(!redraw.running.get());
        let rounds = Cell::new(0);
        redraw.run(|| rounds.set(rounds.get() + 1));
        assert_eq!(rounds.get(), 1);
    }

    #[test]
    fn the_tooltip_names_only_what_is_there() {
        let labels = TrayLabels::default();
        assert_eq!(labels.tooltip("Mudrix", 0, 0), "Mudrix");
        assert_eq!(labels.tooltip("Mudrix", 3, 0), "Mudrix - 3 unread");
        assert_eq!(labels.tooltip("Mudrix", 0, 2), "Mudrix - 2 with mentions");
        assert_eq!(
            labels.tooltip("Mudrix", 3, 2),
            "Mudrix - 3 unread, 2 with mentions"
        );
    }
}
