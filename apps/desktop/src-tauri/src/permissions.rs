//! What the app's pages may use of the computer: the answers to the webview's permission requests,
//! and whether the system itself lets the app have the microphone, camera and location.
//!
//! The person is asked by the web app (`permissionGate.ts`), in the app's own style, before it
//! touches any of them. So requests from the app's pages are granted here, and never left to the
//! webview: WebView2 would show Edge's prompt for "localhost".

use serde::{Deserialize, Serialize};
use tauri::webview::{PermissionKind, PermissionResponse};

use crate::rt::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// The person's answer for one permission.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    Ask,
    Allow,
    Block,
}

/// macOS asks itself when an app first uses the camera or microphone, and asking twice is silly.
const FIRST_CHOICE: Choice = if cfg!(target_os = "macos") {
    Choice::Allow
} else {
    Choice::Ask
};

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Permissions {
    pub microphone: Choice,
    pub camera: Choice,
    pub location: Choice,
}

impl Default for Permissions {
    fn default() -> Self {
        Self {
            microphone: FIRST_CHOICE,
            camera: FIRST_CHOICE,
            location: FIRST_CHOICE,
        }
    }
}

#[derive(Deserialize, Default, Debug)]
#[serde(default)]
pub struct PermissionsPatch {
    microphone: Option<Choice>,
    camera: Option<Choice>,
    location: Option<Choice>,
}

impl Permissions {
    pub fn apply(&mut self, patch: &PermissionsPatch) {
        self.microphone = patch.microphone.unwrap_or(self.microphone);
        self.camera = patch.camera.unwrap_or(self.camera);
        self.location = patch.location.unwrap_or(self.location);
    }
}

/// The answer to a webview's request. Only the app's own pages may ask: a page that somehow loaded
/// elsewhere gets nothing.
pub fn answer(kind: PermissionKind, app_page: bool) -> PermissionResponse {
    if !app_page {
        return PermissionResponse::Deny;
    }
    match kind {
        // Notifications and autoplay too: refused, message sounds stay silent and the switch for
        // notifications can't be turned on
        PermissionKind::Microphone
        | PermissionKind::Camera
        | PermissionKind::DisplayCapture
        | PermissionKind::Geolocation
        | PermissionKind::Notifications
        | PermissionKind::Autoplay
        // "Paste" in the message box's menu
        | PermissionKind::ClipboardRead
        | PermissionKind::AutomaticDownloads => PermissionResponse::Allow,
        // Kinds newer than wry knows, such as reaching a call server on the local network
        PermissionKind::Other if cfg!(windows) => PermissionResponse::Allow,
        // Nothing in the app uses the rest
        _ if cfg!(windows) => PermissionResponse::Deny,
        _ => PermissionResponse::Default,
    }
}

/// The CEF runtime's kinds, answered as [`answer`] answers Wry's: the app's own
/// pages — already asked by `permissionGate` — get media, location, notifications,
/// clipboard reads and multiple downloads, and local network reaches the call
/// server the person configured (Wry's `Other` on Windows). The CEF policy has
/// no "default" verdict and no autoplay kind, so everything else denies. The
/// caller (`start_cef`) applies the same origin and main-window gate first.
#[cfg(target_os = "linux")]
pub fn answer_cef(kind: tauri_runtime_cef::PermissionKind) -> tauri_runtime_cef::Verdict {
    use tauri_runtime_cef::{PermissionKind, Verdict};
    match kind {
        PermissionKind::Microphone
        | PermissionKind::Camera
        | PermissionKind::ScreenCapture
        | PermissionKind::Geolocation
        | PermissionKind::Notifications
        | PermissionKind::ClipboardRead
        | PermissionKind::MultipleDownloads
        | PermissionKind::LocalNetwork => Verdict::Allow,
        _ => Verdict::Deny,
    }
}

#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Device {
    Microphone,
    Camera,
    Location,
}

/// Whether the system keeps the app from using a device, whatever was chosen in the app.
#[derive(Serialize, Clone, Copy, Debug, Default)]
pub struct SystemBlocks {
    microphone: bool,
    camera: bool,
    location: bool,
}

#[tauri::command]
pub fn system_permission_blocks() -> SystemBlocks {
    SystemBlocks {
        microphone: system::blocks(Device::Microphone),
        camera: system::blocks(Device::Camera),
        location: system::blocks(Device::Location),
    }
}

/// Opens the page of the system's settings where a device is allowed.
#[tauri::command]
pub fn open_system_permission(app: AppHandle, device: Device) -> Result<(), String> {
    let Some(page) = system::settings_page(device) else {
        return Ok(());
    };
    app.opener()
        .open_url(page, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(windows)]
mod system {
    use super::Device;
    use windows::core::{w, HSTRING};
    use windows::Win32::System::Registry::{
        RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
    };

    const STORE: &str =
        r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore";

    /// Settings > Privacy has three switches that matter: for the whole computer, for this user,
    /// and "Let desktop apps access", which covers every app that isn't from the Store.
    pub fn blocks(device: Device) -> bool {
        let name = match device {
            Device::Microphone => "microphone",
            Device::Camera => "webcam",
            Device::Location => "location",
        };
        let key = format!(r"{STORE}\{name}");
        denied(HKEY_LOCAL_MACHINE, &key)
            || denied(HKEY_CURRENT_USER, &key)
            || denied(HKEY_CURRENT_USER, &format!(r"{key}\NonPackaged"))
    }

    fn denied(root: HKEY, key: &str) -> bool {
        let mut value = [0u16; 16];
        let mut size = std::mem::size_of_val(&value) as u32;
        let read = unsafe {
            RegGetValueW(
                root,
                &HSTRING::from(key),
                w!("Value"),
                RRF_RT_REG_SZ,
                None,
                Some(value.as_mut_ptr().cast()),
                Some(&mut size),
            )
        };
        read.is_ok()
            && String::from_utf16_lossy(&value)
                .trim_end_matches('\0')
                .eq_ignore_ascii_case("deny")
    }

    pub fn settings_page(device: Device) -> Option<&'static str> {
        Some(match device {
            Device::Microphone => "ms-settings:privacy-microphone",
            Device::Camera => "ms-settings:privacy-webcam",
            Device::Location => "ms-settings:privacy-location",
        })
    }
}

#[cfg(target_os = "macos")]
mod system {
    use super::Device;
    use objc2_av_foundation::{
        AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio, AVMediaTypeVideo,
    };

    pub fn blocks(device: Device) -> bool {
        let media = match device {
            Device::Microphone => unsafe { AVMediaTypeAudio },
            Device::Camera => unsafe { AVMediaTypeVideo },
            Device::Location => return false,
        };
        media.is_some_and(|media| {
            let status = unsafe { AVCaptureDevice::authorizationStatusForMediaType(media) };
            status == AVAuthorizationStatus::Denied || status == AVAuthorizationStatus::Restricted
        })
    }

    pub fn settings_page(device: Device) -> Option<&'static str> {
        Some(match device {
            Device::Microphone => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
            }
            Device::Camera => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera"
            }
            Device::Location => return None,
        })
    }
}

/// Linux has no such switches for programs outside the store formats.
#[cfg(not(any(windows, target_os = "macos")))]
mod system {
    use super::Device;

    pub fn blocks(_device: Device) -> bool {
        false
    }

    pub fn settings_page(_device: Device) -> Option<&'static str> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_foreign_page_gets_nothing() {
        for kind in [
            PermissionKind::Microphone,
            PermissionKind::ClipboardRead,
            PermissionKind::Other,
        ] {
            assert_eq!(answer(kind, false), PermissionResponse::Deny);
        }
    }

    #[test]
    fn the_app_never_leaves_its_own_requests_to_the_webview() {
        for kind in [
            PermissionKind::Microphone,
            PermissionKind::Camera,
            PermissionKind::Geolocation,
            PermissionKind::ClipboardRead,
            PermissionKind::AutomaticDownloads,
        ] {
            assert_eq!(answer(kind, true), PermissionResponse::Allow);
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn cef_answers_match_the_wry_answers() {
        use tauri_runtime_cef::{PermissionKind, Verdict};
        for kind in [
            PermissionKind::Microphone,
            PermissionKind::Camera,
            PermissionKind::ScreenCapture,
            PermissionKind::Geolocation,
            PermissionKind::Notifications,
            PermissionKind::ClipboardRead,
            PermissionKind::MultipleDownloads,
            PermissionKind::LocalNetwork,
        ] {
            assert_eq!(answer_cef(kind), Verdict::Allow, "{kind:?} must be allowed");
        }
        for kind in [
            PermissionKind::MidiSysex,
            PermissionKind::FileSystemAccess,
            PermissionKind::Sensors,
            PermissionKind::Unknown(0xffff),
        ] {
            assert_eq!(answer_cef(kind), Verdict::Deny, "{kind:?} must be denied");
        }
    }

    #[test]
    fn a_patch_changes_only_what_it_names() {
        let mut permissions = Permissions {
            microphone: Choice::Ask,
            camera: Choice::Block,
            location: Choice::Ask,
        };
        let patch = serde_json::from_str(r#"{"microphone":"allow"}"#).unwrap();
        permissions.apply(&patch);
        assert_eq!(permissions.microphone, Choice::Allow);
        assert_eq!(permissions.camera, Choice::Block);
        assert_eq!(permissions.location, Choice::Ask);
    }
}
