//! System tray: icon variants, tooltip, menu (Open / Mute notifications / Quit) and
//! the unread badge (tray icon, Windows taskbar overlay, macOS dock badge).

use crate::{settings, shell, MAIN_WINDOW};
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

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

/// Handle kept so the settings code can reflect "muted" in the menu.
pub struct TrayMenu {
    mute: CheckMenuItem<Wry>,
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let name = crate::dev::name(app);
    let muted = settings::get(app).notifications_muted;
    let open = MenuItem::with_id(app, "open", format!("Open {name}"), true, None::<&str>)?;
    let mute =
        CheckMenuItem::with_id(app, "mute", "Mute notifications", true, muted, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", format!("Quit {name}"), true, None::<&str>)?;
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
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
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

    app.manage(TrayMenu { mute });
    Ok(())
}

/// Reflect the persisted "muted" setting in the menu (when changed from the web UI).
pub fn sync_mute(app: &AppHandle, muted: bool) {
    if let Some(menu) = app.try_state::<TrayMenu>() {
        let _ = menu.mute.set_checked(muted);
    }
}

/// The tray icon for these counts: mention/unread variants win, then the themed icon, then plain
fn set_tray_icon(app: &AppHandle, total: u32, highlight: u32) {
    let mention = highlight > 0;
    let unread = total > 0 || mention;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let themed = THEMED_ICON.lock().ok().and_then(|t| t.clone());
        let bytes: &[u8] = if mention {
            ICON_MENTION
        } else if unread {
            ICON_UNREAD
        } else if let Some(t) = themed.as_deref() {
            t
        } else {
            ICON_NORMAL
        };
        let unchanged = matches!(SHOWN_ICON.lock(), Ok(last) if last.as_deref() == Some(bytes));
        if unchanged {
            return;
        }
        if let Ok(icon) = Image::from_bytes(bytes) {
            if tray.set_icon(Some(icon)).is_ok() {
                if let Ok(mut shown) = SHOWN_ICON.lock() {
                    *shown = Some(bytes.to_vec());
                }
            }
        }
    }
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

    set_tray_icon(app, total, highlight);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let name = crate::dev::name(app);
        let tooltip = match (unread, mention) {
            (false, _) => name,
            (true, false) => format!("{name} - {total} unread"),
            (true, true) if total > 0 => {
                format!("{name} - {total} unread, {highlight} with mentions")
            }
            (true, true) => format!("{name} - {highlight} with mentions"),
        };
        let _ = tray.set_tooltip(Some(tooltip));
    }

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
    let (total, highlight) = UNREAD.lock().map(|state| *state).unwrap_or((0, 0));
    set_tray_icon(app, total, highlight);
}

#[tauri::command]
pub fn set_app_icon(app: AppHandle, png: Option<Vec<u8>>) {
    set_themed_icon(&app, png);
}
