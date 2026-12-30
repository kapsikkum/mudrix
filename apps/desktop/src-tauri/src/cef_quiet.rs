//! Keeps Chromium (CEF on Linux) from contacting Google on its own for features the app doesn't
//! use: translation, search, Safe Browsing, the account check, component updates and the spell
//! check dictionary. The app checks spelling itself (`apps/web/src/util/spellcheck`).

use std::io::{Error, ErrorKind, Write as _};
use std::os::unix::fs::{DirBuilderExt as _, OpenOptionsExt as _};
use std::path::Path;

use base64::Engine as _;
use serde_json::{json, Value};
use sha2::Digest as _;

use crate::cef_migration::{app_data_path, cef_cache_path};

/// Chromium features that contact Google in the background
pub(crate) const FEATURES: [&str; 6] = [
    "AimEnabled",
    "AimServerRequestOnStartupEnabled",
    "NetworkTimeServiceQuerying",
    "PreconnectToSearch",
    "TranslateRankerEnforcement",
    "TranslateRankerQuery",
];

pub(crate) fn args() -> Vec<(String, Option<String>)> {
    vec![
        // Nothing turns off the Google account check, but Chromium refuses to connect to this port
        ("--gaia-url".into(), Some("http://127.0.0.1:9".into())),
        ("--disable-component-update".into(), None),
    ]
}

/// Turns off what only the profile's preferences can: Safe Browsing and the spell check
/// dictionary. Runs in the main process, after the single-instance hand-over (a running instance
/// owns its profile) and before CEF starts and reads them.
pub(crate) fn prepare_profiles() {
    let Some(cache) = cef_cache_path() else {
        return;
    };
    let window = app_data_path().map(|data| window_profile(&data));
    for profile in std::iter::once("Default".to_owned()).chain(window) {
        if let Err(error) = write_preferences(&cache.join(profile)) {
            eprintln!("could not write the Chromium preferences: {error}");
        }
    }
}

/// The profile tauri-runtime-cef derives from the data directory Tauri gives the window
fn window_profile(data: &Path) -> String {
    let hash = sha2::Sha256::digest(data.as_os_str().as_encoded_bytes());
    let name = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&hash[..16]);
    format!("Profile-{name}")
}

/// Sets `section.key` to false; whether that changed anything
fn turn_off(preferences: &mut Value, section: &str, key: &str) -> bool {
    let Some(preferences) = preferences.as_object_mut() else {
        return false;
    };
    let section = preferences.entry(section).or_insert_with(|| json!({}));
    if !section.is_object() {
        *section = json!({});
    }
    if section[key] == false {
        return false;
    }
    section[key] = false.into();
    true
}

fn write_preferences(profile: &Path) -> std::io::Result<()> {
    let path = profile.join("Preferences");
    let mut preferences = match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes)?,
        Err(error) if error.kind() == ErrorKind::NotFound => json!({}),
        Err(error) => return Err(error),
    };
    if !preferences.is_object() {
        return Err(Error::from(ErrorKind::InvalidData));
    }
    let changed = [
        ("safebrowsing", "enabled"),
        ("safebrowsing", "enhanced"),
        ("browser", "enable_spellchecking"),
    ]
    .map(|(section, key)| turn_off(&mut preferences, section, key));
    if !changed.contains(&true) {
        return Ok(());
    }
    // The modes Chromium gives its own profile
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(profile)?;
    let temporary = profile.join(format!("Preferences.{}.tmp", std::process::id()));
    let written = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&temporary)
        .and_then(|mut file| file.write_all(&serde_json::to_vec(&preferences)?))
        .and_then(|()| std::fs::rename(&temporary, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    written
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("mudrix-quiet-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    fn stored(profile: &Path) -> Value {
        serde_json::from_slice(&std::fs::read(profile.join("Preferences")).unwrap()).unwrap()
    }

    #[test]
    fn a_fresh_profile_starts_quiet() {
        let profile = profile("fresh");
        write_preferences(&profile).unwrap();
        assert_eq!(
            stored(&profile),
            json!({
                "safebrowsing": { "enabled": false, "enhanced": false },
                "browser": { "enable_spellchecking": false },
            })
        );
        let _ = std::fs::remove_dir_all(profile);
    }

    #[test]
    fn an_existing_profile_keeps_its_other_preferences() {
        let profile = profile("existing");
        std::fs::create_dir_all(&profile).unwrap();
        let before = json!({
            "safebrowsing": { "enabled": true, "other": 1 },
            "browser": { "window_placement": { "left": 4 } },
            "intl": { "accept_languages": "en" },
        });
        std::fs::write(profile.join("Preferences"), before.to_string()).unwrap();
        write_preferences(&profile).unwrap();
        let after = stored(&profile);
        assert_eq!(after["safebrowsing"]["enabled"], false);
        assert_eq!(after["safebrowsing"]["other"], 1);
        assert_eq!(after["browser"]["enable_spellchecking"], false);
        assert_eq!(after["browser"]["window_placement"]["left"], 4);
        assert_eq!(after["intl"], before["intl"]);
        let _ = std::fs::remove_dir_all(profile);
    }

    #[test]
    fn unreadable_preferences_are_left_alone() {
        let profile = profile("unreadable");
        std::fs::create_dir_all(&profile).unwrap();
        for content in ["not json", "[]"] {
            std::fs::write(profile.join("Preferences"), content).unwrap();
            assert!(write_preferences(&profile).is_err());
            let kept = std::fs::read_to_string(profile.join("Preferences")).unwrap();
            assert_eq!(kept, content);
        }
        let _ = std::fs::remove_dir_all(profile);
    }

    #[test]
    fn the_window_profile_is_a_hash_of_the_data_directory() {
        let name = window_profile(Path::new("/home/me/.local/share/chat.mudrix.desktop"));
        assert_eq!(name, "Profile-WXdMbVz7avOUtH_53PmjHg");
    }
}
