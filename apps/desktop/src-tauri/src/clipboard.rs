//! WebKitGTK often hides pasted images and copied files from the page, so Linux reads them natively

use std::{collections::HashSet, path::PathBuf, sync::Mutex};

use serde::Serialize;

#[derive(Serialize)]
pub struct ClipboardFile {
    name: String,
    mime: String,
    data: String,
}

#[tauri::command]
pub async fn clipboard_files(app: crate::rt::AppHandle) -> Result<Vec<ClipboardFile>, String> {
    #[cfg(target_os = "linux")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            let _ = tx.send(linux::read());
        })
        .map_err(|e| e.to_string())?;
        let clip = rx.await.map_err(|e| e.to_string())?;
        tokio::task::spawn_blocking(move || linux::files(clip))
            .await
            .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

/// The paths of the last drop. The page may only ask for files the person dropped on the window,
/// never for a path of its own choosing.
#[derive(Default)]
pub struct DroppedPaths(Mutex<HashSet<PathBuf>>);

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
impl DroppedPaths {
    pub fn set(&self, paths: &[PathBuf]) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = paths.iter().cloned().collect();
    }

    fn only_dropped(&self, paths: Vec<String>) -> Vec<PathBuf> {
        let dropped = self.0.lock().unwrap_or_else(|e| e.into_inner());
        paths
            .into_iter()
            .map(PathBuf::from)
            .filter(|path| dropped.contains(path))
            .collect()
    }
}

/// Files dropped from the desktop on Linux, which reach the page only as `file://` paths.
/// Files are only dropped on the main window, so other windows (like the share picker) can't read them.
#[tauri::command]
pub async fn read_file_paths(
    window: crate::rt::Window,
    dropped: tauri::State<'_, DroppedPaths>,
    paths: Vec<String>,
) -> Result<Vec<ClipboardFile>, String> {
    if window.label() != crate::MAIN_WINDOW {
        return Err("only the main window can read dropped files".into());
    }
    #[cfg(target_os = "linux")]
    {
        let paths = dropped.only_dropped(paths);
        tokio::task::spawn_blocking(move || {
            let files = linux::files(linux::Clip::Paths(paths))?;
            if files.is_empty() {
                return Err("no readable files in this drop; try the attachment picker".into());
            }
            Ok(files)
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (dropped, paths);
        Ok(Vec::new())
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::io::Read;

    use base64::Engine;
    use gtk::gio::prelude::FileExt;

    use super::ClipboardFile;

    const MAX_FILES: usize = 20;
    const MAX_BYTES: u64 = 200 * 1024 * 1024;
    /// Everything one paste may carry, so a handful of large files cannot exhaust memory
    const MAX_TOTAL_BYTES: u64 = 256 * 1024 * 1024;

    /// Only ordinary files: no symlinks, devices, or kernel pseudo-files
    fn readable_file(path: &std::path::Path) -> Option<()> {
        for prefix in ["/proc", "/sys", "/dev"] {
            if path.starts_with(prefix) {
                return None;
            }
        }
        let meta = std::fs::symlink_metadata(path).ok()?;
        if !meta.file_type().is_file() || meta.file_type().is_symlink() {
            return None;
        }
        Some(())
    }

    pub enum Clip {
        Paths(Vec<std::path::PathBuf>),
        Png(Vec<u8>),
        Empty,
    }

    pub fn read() -> Clip {
        let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
        if clipboard.wait_is_uris_available() {
            let paths: Vec<_> = clipboard
                .wait_for_uris()
                .iter()
                .filter_map(|uri| gtk::gio::File::for_uri(uri).path())
                .filter(|path| path.is_file())
                .take(MAX_FILES)
                .collect();
            if !paths.is_empty() {
                return Clip::Paths(paths);
            }
        }
        if clipboard.wait_is_image_available() {
            if let Some(png) = clipboard
                .wait_for_image()
                .and_then(|image| image.save_to_bufferv("png", &[]).ok())
            {
                return Clip::Png(png);
            }
        }
        Clip::Empty
    }

    pub fn files(clip: Clip) -> Result<Vec<ClipboardFile>, String> {
        let encode = |data: &[u8]| base64::engine::general_purpose::STANDARD.encode(data);
        Ok(match clip {
            Clip::Empty => Vec::new(),
            // A pasted image carries no file name or size of its own, so the same budget applies
            // here as to a pasted file: a larger one is refused before it is copied and encoded.
            Clip::Png(png) if png.len() as u64 > MAX_BYTES => {
                return Err(format!(
                    "the pasted image is {} MiB; the limit is {} MiB",
                    png.len() / (1024 * 1024),
                    MAX_BYTES / (1024 * 1024)
                ));
            }
            Clip::Png(png) => vec![ClipboardFile {
                name: "image.png".into(),
                mime: "image/png".into(),
                data: encode(&png),
            }],
            Clip::Paths(paths) => {
                let mut total = 0u64;
                paths
                    .into_iter()
                    .filter_map(|path| {
                        readable_file(&path)?;
                        let file = std::fs::File::open(&path).ok()?;
                        let meta = file.metadata().ok()?;
                        if !meta.is_file() || meta.len() > MAX_BYTES {
                            return None;
                        }
                        let remaining = MAX_TOTAL_BYTES.saturating_sub(total);
                        if meta.len() > remaining {
                            return None;
                        }
                        let mut data = Vec::new();
                        file.take(meta.len().saturating_add(1))
                            .read_to_end(&mut data)
                            .ok()?;
                        if data.len() as u64 > meta.len() {
                            return None;
                        }
                        total = total.saturating_add(data.len() as u64);
                        let (content_type, _) = gtk::gio::content_type_guess(Some(&path), &data);
                        let mime = gtk::gio::content_type_get_mime_type(&content_type)
                            .map(|m| m.to_string())
                            .unwrap_or_else(|| "application/octet-stream".into());
                        Some(ClipboardFile {
                            name: path.file_name()?.to_string_lossy().into_owned(),
                            mime,
                            data: encode(&data),
                        })
                    })
                    .collect()
            }
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_last_drop_is_readable() {
        let dropped = DroppedPaths::default();
        let ask = |path: &str| dropped.only_dropped(vec![path.into()]);
        assert!(ask("/home/me/.ssh/id_ed25519").is_empty());
        dropped.set(&["/home/me/cat.png".into()]);
        assert_eq!(ask("/home/me/cat.png"), [PathBuf::from("/home/me/cat.png")]);
        assert!(ask("/home/me/.ssh/id_ed25519").is_empty());
        dropped.set(&["/home/me/dog.png".into()]);
        assert!(ask("/home/me/cat.png").is_empty());
    }
}
