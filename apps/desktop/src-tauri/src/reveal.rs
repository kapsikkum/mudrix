//! "Show in folder": opens the file manager with a file selected. The opener plugin's own Linux
//! code asks `org.freedesktop.FileManager1` (not reachable in a Flatpak) and then the OpenURI
//! portal with the interface and service names swapped and a URI where the portal wants a file
//! descriptor, so inside a Flatpak it never works. This goes to the portal properly there.

use std::path::{Path, PathBuf};

/// Selects `path` in the file manager. Only shows files: it never opens or runs them.
pub async fn reveal(path: PathBuf) -> Result<(), String> {
    let path = tauri::async_runtime::spawn_blocking(move || existing_file(&path))
        .await
        .map_err(|e| e.to_string())??;
    reveal_file(path).await
}

/// The canonical path of a regular file that still exists
fn existing_file(path: &Path) -> Result<PathBuf, String> {
    let path = std::fs::canonicalize(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "that file no longer exists".to_string(),
        _ => e.to_string(),
    })?;
    if !path.is_file() {
        return Err("that is not a file".into());
    }
    Ok(path)
}

#[cfg(not(target_os = "linux"))]
async fn reveal_file(path: PathBuf) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || tauri_plugin_opener::reveal_item_in_dir(path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
async fn reveal_file(path: PathBuf) -> Result<(), String> {
    if Path::new("/.flatpak-info").exists() {
        return portal_reveal(&path).await;
    }
    let target = path.clone();
    let first = tauri::async_runtime::spawn_blocking(move || {
        tauri_plugin_opener::reveal_item_in_dir(target)
    })
    .await
    .map_err(|e| e.to_string())?;
    let Err(first) = first else {
        return Ok(());
    };
    let Err(second) = portal_reveal(&path).await else {
        return Ok(());
    };
    // No file manager takes the request: at least show the folder
    let Some(parent) = path.parent().map(Path::to_path_buf) else {
        return Err(first.to_string());
    };
    tauri::async_runtime::spawn_blocking(move || {
        tauri_plugin_opener::open_path(parent, None::<&str>)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("{first}; {second}; {e}"))
}

/// Asks the OpenURI portal to show the file's folder with the file selected. It takes a file
/// descriptor of the file itself, which it resolves to a path outside the sandbox.
#[cfg(target_os = "linux")]
async fn portal_reveal(path: &Path) -> Result<(), String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let request = ashpd::desktop::open_uri::OpenDirectoryRequest::default()
        .send(&file)
        .await
        .map_err(|e| e.to_string())?;
    request.response().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::existing_file;

    #[test]
    fn only_files_that_exist_are_revealed() {
        let dir = std::env::temp_dir().join(format!("mudrix-reveal-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        std::fs::write(&file, b"x").unwrap();
        assert!(existing_file(&file).is_ok());
        assert_eq!(
            existing_file(&dir.join("gone.txt")).unwrap_err(),
            "that file no longer exists"
        );
        assert_eq!(existing_file(&dir).unwrap_err(), "that is not a file");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
