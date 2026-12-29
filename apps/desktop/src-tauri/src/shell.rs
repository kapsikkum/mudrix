//! The window and its settings: showing, hiding to the tray, remembered geometry, the persisted
//! shell settings (keep running, launch at login, start minimised) and the unread badge command.

use std::sync::atomic::{AtomicBool, Ordering};

#[cfg(not(target_os = "macos"))]
use tauri::WebviewWindow;
use tauri::{AppHandle, Emitter, Manager, Runtime};
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_window_state::{AppHandleExt as _, StateFlags};

#[cfg(not(target_os = "macos"))]
use crate::settings::WindowControls;
use crate::settings::{self, DesktopSettings, SettingsPatch};
use crate::{tray, MAIN_WINDOW};

/// Whether the main window was last reported as fullscreen (`fullscreen-changed`).
#[derive(Default)]
pub struct FullscreenState(AtomicBool);

/// What gets remembered (and restored) of the window
pub fn window_state_flags() -> StateFlags {
    // Native Wayland: the compositor places windows, there are no global
    // client coordinates, and the CEF runtime reports (0, 0) for the window
    // position. Persisting POSITION there would overwrite a usable X11
    // position with (0, 0) and restore would invent that corner later, so
    // position is neither saved nor restored on that backend. Size and
    // maximized/fullscreen are compositor-honoured requests and stay.
    #[cfg(target_os = "linux")]
    let include_position = !crate::wayland_window();
    #[cfg(not(target_os = "linux"))]
    let include_position = true;
    state_flags(include_position)
}

fn state_flags(include_position: bool) -> StateFlags {
    let mut flags = StateFlags::SIZE | StateFlags::MAXIMIZED | StateFlags::FULLSCREEN;
    if include_position {
        flags |= StateFlags::POSITION;
    }
    flags
}

/// Tells the main window when it enters or leaves fullscreen (the web app drops the macOS
/// traffic-light padding while it is). Called on resizes, which is when fullscreen changes.
pub fn check_fullscreen<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    if app
        .state::<FullscreenState>()
        .0
        .swap(fullscreen, Ordering::SeqCst)
        != fullscreen
    {
        let _ = app.emit_to(MAIN_WINDOW, "fullscreen-changed", fullscreen);
    }
}

/// Hides to the tray, remembering the window geometry first
pub fn hide_main_window<R: Runtime>(app: &AppHandle<R>) {
    let _ = app.save_window_state(window_state_flags());
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.hide();
        // Some window systems (Wayland) keep reporting the hidden window as focused, so the web
        // app is told it is gone rather than left to ask
        let _ = app.emit_to(MAIN_WINDOW, "desktop://window-hidden", ());
    }
}

/// Gives the main window the system's frame, or none when the app draws its own window buttons.
/// macOS keeps its native traffic lights under the overlay title bar whatever the setting says.
#[cfg(not(target_os = "macos"))]
pub fn apply_window_frame<R: Runtime>(window: &WebviewWindow<R>, controls: WindowControls) {
    // Native Wayland: the frame (system or custom) settles when the window is
    // created and never changes in this process; a settings change applies
    // on the next restart. X11 keeps the live switch below.
    #[cfg(target_os = "linux")]
    if crate::wayland_window() {
        return;
    }
    let native = controls.native_frame();
    if window.is_decorated().ok() == Some(native) {
        return;
    }
    // No GTK titlebar swap under CEF (`gtk_window()` always fails there).
    let _ = window.set_decorations(native);
}

/// Clicking the tray can take the focus first, so this goes by the window order instead
#[cfg(windows)]
fn is_in_front<R: Runtime>(window: &tauri::WebviewWindow<R>) -> bool {
    use windows::{
        core::BOOL,
        Win32::{
            Foundation::{HWND, LPARAM, RECT},
            Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED},
            UI::WindowsAndMessaging::{
                EnumWindows, GetWindowLongW, GetWindowRect, IsIconic, IsWindowVisible, GWL_EXSTYLE,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
            },
        },
    };

    unsafe extern "system" fn find_front(window: HWND, front: LPARAM) -> BOOL {
        let skipped = (WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE).0;
        let mut cloaked = 0u32;
        let mut rect = RECT::default();
        unsafe {
            if !IsWindowVisible(window).as_bool()
                || IsIconic(window).as_bool()
                || GetWindowLongW(window, GWL_EXSTYLE) as u32 & skipped != 0
            {
                return true.into();
            }
            let _ = DwmGetWindowAttribute(
                window,
                DWMWA_CLOAKED,
                (&raw mut cloaked).cast(),
                size_of::<u32>() as u32,
            );
            let _ = GetWindowRect(window, &mut rect);
            if cloaked != 0 || rect.right <= rect.left || rect.bottom <= rect.top {
                return true.into();
            }
            *(front.0 as *mut HWND) = window;
        }
        false.into()
    }

    let mut front = HWND::default();
    let _ = unsafe { EnumWindows(Some(find_front), LPARAM(&raw mut front as isize)) };
    window.hwnd().is_ok_and(|own| own.0 == front.0)
}

/// Linux/macOS expose no Tauri Z-order query: the window is in front when it holds keyboard
/// focus (the key/active window), so a visible but unfocused window is raised instead of hidden.
#[cfg(not(windows))]
fn is_in_front<R: Runtime>(window: &tauri::WebviewWindow<R>) -> bool {
    window.is_focused().unwrap_or(false)
}

/// What a tray click does with the main window.
#[derive(Debug, PartialEq, Eq)]
enum ToggleAction {
    Hide,
    Focus,
}

/// Hide only a window that is both showing (visible, not minimized) and already in front; a
/// hidden, minimized or backgrounded window comes to the front instead.
fn toggle_action(showing: bool, in_front: bool) -> ToggleAction {
    if showing && in_front {
        ToggleAction::Hide
    } else {
        ToggleAction::Focus
    }
}

pub fn toggle_main_window<R: Runtime>(app: &AppHandle<R>) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let showing = window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false);
    // Behind another window it comes to the front instead
    match toggle_action(showing, showing && is_in_front(&window)) {
        ToggleAction::Hide => hide_main_window(app),
        ToggleAction::Focus => crate::focus_main(app),
    }
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) {
    crate::focus_main(app);
}

/// Saves a settings patch and applies its side effects (autostart entry, tray menu), then tells
/// the web app
pub fn apply_settings(app: &crate::rt::AppHandle, patch: &SettingsPatch) -> DesktopSettings {
    if let Some(enable) = patch.launch_at_login {
        let autolaunch = app.autolaunch();
        let result = if enable {
            autolaunch.enable()
        } else {
            autolaunch.disable()
        };
        if let Err(e) = result {
            eprintln!("[desktop] could not change the autostart entry: {e}");
        }
    }
    let mut updated = settings::update(app, patch);
    #[cfg(not(target_os = "macos"))]
    if patch.window_controls.is_some() {
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            apply_window_frame(&window, updated.window_controls);
        }
    }
    #[cfg(windows)]
    if let Some(block) = patch.block_screen_capture {
        for window in app.webview_windows().values() {
            if let Err(e) = window.set_content_protected(block) {
                eprintln!("[desktop] could not change screen capture of a window: {e}");
            }
        }
    }
    sync_autostart(app, &mut updated);
    tray::sync_mute(app, updated.notifications_muted);
    let _ = app.emit("desktop://settings-changed", updated.clone());
    updated
}

/// The user may have removed the autostart entry in the OS settings: the OS wins
fn sync_autostart(app: &crate::rt::AppHandle, current: &mut DesktopSettings) {
    if let Ok(actual) = app.autolaunch().is_enabled() {
        if actual != current.launch_at_login {
            *current = settings::update(
                app,
                &SettingsPatch {
                    launch_at_login: Some(actual),
                    ..Default::default()
                },
            );
        }
    }
}

#[tauri::command]
pub fn get_desktop_settings(app: crate::rt::AppHandle) -> DesktopSettings {
    let mut current = settings::get(&app);
    sync_autostart(&app, &mut current);
    current
}

#[tauri::command]
pub fn set_desktop_settings(app: crate::rt::AppHandle, patch: SettingsPatch) -> DesktopSettings {
    apply_settings(&app, &patch)
}

/// Unread messages and rooms with a mention: tray icon and tooltip, taskbar overlay, dock badge
#[tauri::command]
pub fn set_unread_count(app: crate::rt::AppHandle, total: u32, highlight: u32) {
    tray::set_unread(&app, total, highlight);
}

#[cfg(test)]
mod tests {
    use super::{state_flags, toggle_action, ToggleAction};
    use tauri_plugin_window_state::StateFlags;

    #[test]
    fn native_wayland_never_persists_position_but_keeps_size_and_states() {
        let flags = state_flags(false);
        assert!(!flags.contains(StateFlags::POSITION));
        assert!(flags.contains(StateFlags::SIZE));
        assert!(flags.contains(StateFlags::MAXIMIZED));
        assert!(flags.contains(StateFlags::FULLSCREEN));
    }

    #[test]
    fn x11_and_other_platforms_keep_position_restore() {
        let flags = state_flags(true);
        assert!(flags.contains(StateFlags::POSITION));
        assert!(flags.contains(StateFlags::SIZE));
        assert!(flags.contains(StateFlags::MAXIMIZED));
        assert!(flags.contains(StateFlags::FULLSCREEN));
    }

    #[test]
    fn tray_toggle_hides_only_a_showing_window_in_front() {
        assert_eq!(toggle_action(true, true), ToggleAction::Hide);
    }

    #[test]
    fn tray_toggle_raises_a_visible_backgrounded_window() {
        // #517: visible behind another app (not focused/in front) on Linux/macOS must come
        // to the front, not be hidden.
        assert_eq!(toggle_action(true, false), ToggleAction::Focus);
    }

    #[test]
    fn tray_toggle_focuses_a_hidden_or_minimized_window() {
        // Callers pass `showing = visible && !minimized`, so both land here as `false`.
        assert_eq!(toggle_action(false, true), ToggleAction::Focus);
        assert_eq!(toggle_action(false, false), ToggleAction::Focus);
    }
}
