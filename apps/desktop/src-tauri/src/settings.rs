//! Desktop-shell settings, stored as JSON in the app config dir (`desktop.json`).
//!
//! These live natively (not in the web app's localStorage) because the shell needs
//! them before the webview has loaded: whether closing hides to the tray, and
//! whether to stay hidden after an autostart.

use crate::permissions::{Permissions, PermissionsPatch};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// Which window buttons the app draws. `Auto` is the platform's own style (Windows and KDE's,
/// resolved by the web app).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum WindowControls {
    #[default]
    Auto,
    /// No drawn buttons: the window manager's own frame.
    System,
    Windows,
    Kde,
    Mac,
}

// macOS keeps its native traffic lights, so only the other platforms ask what to draw
#[cfg(not(target_os = "macos"))]
impl WindowControls {
    /// Whether the window keeps the system's frame (and so its buttons)
    pub fn native_frame(self) -> bool {
        match self {
            Self::System => true,
            Self::Auto | Self::Windows | Self::Kde | Self::Mac => false,
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct DesktopSettings {
    /// Closing the window hides it to the tray instead of quitting.
    pub keep_running_in_background: bool,
    /// Start when the user logs in (mirrors the OS autostart entry).
    pub launch_at_login: bool,
    /// When started at login, stay in the tray.
    pub start_minimized: bool,
    /// Tray "Mute notifications".
    pub notifications_muted: bool,
    /// The style of the window's minimize, maximize and close buttons.
    pub window_controls: WindowControls,
    /// Keep the app's windows out of screenshots, recordings and screen shares (Windows only).
    pub block_screen_capture: bool,
    /// Check the `-next` pre-release feed as well as the stable one. Native (not only the web
    /// page's localStorage) because the background update poll reads it before any page exists.
    pub include_prereleases: bool,
    /// What the person lets the app use.
    pub permissions: Permissions,
}

impl Default for DesktopSettings {
    fn default() -> Self {
        Self {
            keep_running_in_background: true,
            launch_at_login: false,
            start_minimized: false,
            notifications_muted: false,
            window_controls: WindowControls::Auto,
            block_screen_capture: false,
            include_prereleases: false,
            permissions: Permissions::default(),
        }
    }
}

#[derive(Deserialize, Default, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct SettingsPatch {
    pub keep_running_in_background: Option<bool>,
    pub launch_at_login: Option<bool>,
    pub start_minimized: Option<bool>,
    pub notifications_muted: Option<bool>,
    pub window_controls: Option<WindowControls>,
    pub block_screen_capture: Option<bool>,
    pub include_prereleases: Option<bool>,
    pub permissions: PermissionsPatch,
}

impl DesktopSettings {
    pub fn apply(&mut self, patch: &SettingsPatch) {
        if let Some(v) = patch.keep_running_in_background {
            self.keep_running_in_background = v;
        }
        if let Some(v) = patch.launch_at_login {
            self.launch_at_login = v;
        }
        if let Some(v) = patch.start_minimized {
            self.start_minimized = v;
        }
        if let Some(v) = patch.notifications_muted {
            self.notifications_muted = v;
        }
        if let Some(v) = patch.window_controls {
            self.window_controls = v;
        }
        if let Some(v) = patch.block_screen_capture {
            self.block_screen_capture = v;
        }
        if let Some(v) = patch.include_prereleases {
            self.include_prereleases = v;
        }
        self.permissions.apply(&patch.permissions);
    }
}

pub struct SettingsState(pub Mutex<DesktopSettings>);

fn file(app: &crate::rt::AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("desktop.json"))
}

pub fn load(app: &crate::rt::AppHandle) -> DesktopSettings {
    file(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save(app: &crate::rt::AppHandle, settings: &DesktopSettings) {
    let Some(path) = file(app) else { return };
    if let Some(dir) = path.parent() {
        if let Err(e) = std::fs::create_dir_all(dir) {
            eprintln!("[desktop] could not create the settings directory: {e}");
            return;
        }
    }
    let Ok(json) = serde_json::to_string_pretty(settings) else {
        eprintln!("[desktop] could not serialise the desktop settings");
        return;
    };
    // Write beside the real file and rename over it: a torn in-place write would leave invalid
    // JSON behind, and `load` would silently reset every setting to its default
    let tmp = path.with_file_name("desktop.json.tmp");
    if let Err(e) = std::fs::write(&tmp, json) {
        eprintln!("[desktop] could not write the settings file: {e}");
        return;
    }
    if let Err(e) = std::fs::rename(&tmp, &path) {
        eprintln!("[desktop] could not replace the settings file: {e}");
        let _ = std::fs::remove_file(&tmp);
    }
}

pub fn get(app: &crate::rt::AppHandle) -> DesktopSettings {
    app.state::<SettingsState>().0.lock().unwrap().clone()
}

/// Like `get`, for code generic over the runtime: `None` before the settings are loaded
pub fn get_if_ready<R: tauri::Runtime>(app: &AppHandle<R>) -> Option<DesktopSettings> {
    let state = app.try_state::<SettingsState>()?;
    let settings = state.0.lock().ok()?.clone();
    Some(settings)
}

#[cfg(test)]
mod tests {
    use super::{DesktopSettings, SettingsPatch};

    #[test]
    fn prereleases_default_off_and_patch_turns_them_on() {
        // The background poll must not follow `-next` builds until the user opts in.
        let mut settings = DesktopSettings::default();
        assert!(!settings.include_prereleases);
        settings.apply(&SettingsPatch {
            include_prereleases: Some(true),
            ..Default::default()
        });
        assert!(settings.include_prereleases);
        settings.apply(&SettingsPatch {
            include_prereleases: Some(false),
            ..Default::default()
        });
        assert!(!settings.include_prereleases);
    }

    #[test]
    fn a_settings_file_without_the_field_reads_as_off() {
        // Files written before the field existed must load (serde `default` on the struct).
        let settings: DesktopSettings =
            serde_json::from_str(r#"{"keepRunningInBackground":true}"#).unwrap();
        assert!(!settings.include_prereleases);
        assert!(settings.keep_running_in_background);
        let settings: DesktopSettings =
            serde_json::from_str(r#"{"includePrereleases":true}"#).unwrap();
        assert!(settings.include_prereleases);
    }
}

/// Apply a patch, persist it and return the new settings. Side effects (autostart
/// entry, tray check mark) are the caller's business, see `shell::apply_settings`.
pub fn update(app: &crate::rt::AppHandle, patch: &SettingsPatch) -> DesktopSettings {
    let state = app.state::<SettingsState>();
    let mut guard = state.0.lock().unwrap();
    guard.apply(patch);
    save(app, &guard);
    guard.clone()
}
