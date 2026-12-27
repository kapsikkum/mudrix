//! What tells a dev session (`tauri dev`) from a built app, so the two do not group together on the taskbar
//! or share a toast identity: its own app id, a name that says "Dev" and an icon with a badge on it. Built
//! installers are unchanged, even the unsigned debug-profile ones CI publishes for testing.

use crate::rt::AppHandle;
use tauri::image::Image;

/// `tauri dev` runs without Tauri's `custom-protocol` feature; a `tauri build --debug` installer has it.
pub const IS_DEV: bool = tauri::is_dev();

const WINDOW_ICON: &[u8] = include_bytes!("../icons/dev/icon.png");
#[cfg(windows)]
pub const TOAST_ICON: &[u8] = include_bytes!("../icons/dev/128x128.png");

/// The icon for the window and taskbar, or `None` in a release build.
pub fn window_icon() -> Option<Image<'static>> {
    IS_DEV
        .then(|| Image::from_bytes(WINDOW_ICON).ok())
        .flatten()
}

/// The app's name where it is shown to people (toasts, the tray tooltip).
pub fn name(app: &AppHandle) -> String {
    let name = app
        .config()
        .product_name
        .clone()
        .unwrap_or_else(|| "Mudrix".into());
    if IS_DEV {
        format!("{name} Dev")
    } else {
        name
    }
}

/// The Windows AppUserModelID, which is what the taskbar groups windows (and toasts) by.
#[cfg(windows)]
pub fn app_id(identifier: &str) -> String {
    if IS_DEV {
        format!("{identifier}.dev")
    } else {
        identifier.to_owned()
    }
}
