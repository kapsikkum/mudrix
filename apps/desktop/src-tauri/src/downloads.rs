//! Saving downloads: webview `<a download>` links do nothing in the shell (and several of them
//! in a row make WebView2 ask to "download multiple files"), so the web app hands the bytes over
//! (`window.desktopAPI.saveDownload` for one file, `saveFiles` for a save-all action) and they
//! are written to disk here.

use base64::Engine as _;
use tauri::Manager;

use crate::rt::AppHandle;
use tauri_plugin_dialog::DialogExt;

/// Keeps a file name safe to create: no directories, no characters Windows rejects.
fn sanitize_file_name(raw: &str) -> String {
    let name: String = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '|' | '?' | '*' => '_',
            c if c.is_control() || is_invisible_format(c) => '_',
            c => c,
        })
        .collect();
    let name = name.trim().trim_matches('.').to_string();
    let name = if is_reserved_device_name(&name) {
        format!("_{name}")
    } else {
        name
    };
    // Windows drops trailing spaces and dots, so don't leave any.
    let name = name.trim_end_matches([' ', '.']).to_string();
    if name.is_empty() {
        "download".to_string()
    } else {
        name
    }
}

/// Characters that draw nothing or reorder what is drawn (right-to-left overrides and isolates, zero-width
/// and joiner characters, the byte order mark): in a file name they can make `evil.exe` read as another
/// name with another extension.
fn is_invisible_format(c: char) -> bool {
    matches!(c,
        '\u{200B}'..='\u{200F}'
        | '\u{202A}'..='\u{202E}'
        | '\u{2060}'..='\u{2064}'
        | '\u{2066}'..='\u{206F}'
        | '\u{FEFF}')
}

/// `CON`, `NUL`, `COM1`... are devices on Windows, with or without an extension.
fn is_reserved_device_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end();
    let upper = stem.to_ascii_uppercase();
    matches!(upper.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ((upper.starts_with("COM") || upper.starts_with("LPT"))
            && upper.len() == 4
            && matches!(upper.as_bytes()[3], b'1'..=b'9'))
}

/// Mark the file as downloaded from the internet (Mark of the Web) so SmartScreen and Office
/// protections apply. Best effort; filesystems without alternate data streams just fail.
#[cfg(windows)]
fn mark_downloaded(path: &std::path::Path) {
    let mut stream = path.as_os_str().to_os_string();
    stream.push(":Zone.Identifier");
    let _ = std::fs::write(stream, "[ZoneTransfer]RNZoneId=3RN".replace("RN", "\r\n"));
}

/// Longest file name most filesystems take, in bytes, less room for a ` (999)`.
const MAX_NAME_BYTES: usize = 255 - 6;

/// Splits a name so a number can go before its extension, and cuts it to what a filesystem takes.
fn stem_and_extension(name: &str) -> (&str, Option<&str>) {
    let path = std::path::Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("download");
    // A longer "extension" is a sentence with a dot in it, not a file type
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.len() <= 32);
    let stem = if extension.is_some() { stem } else { name };
    let room = MAX_NAME_BYTES - extension.map_or(0, |e| e.len() + 1);
    let mut end = stem.len().min(room);
    while !stem.is_char_boundary(end) {
        end -= 1;
    }
    (&stem[..end], extension)
}

/// Writes `bytes` as `name`, `name (1).ext`, `name (2).ext`..., whichever is still free. The file
/// is created anew, so nothing that exists (or appears meanwhile) is overwritten or followed.
fn write_new(
    dir: &std::path::Path,
    name: &str,
    bytes: &[u8],
) -> std::io::Result<std::path::PathBuf> {
    use std::io::{Error, ErrorKind, Write};
    let (stem, extension) = stem_and_extension(name);
    let extension = extension.map_or(String::new(), |e| format!(".{e}"));
    for n in 0..1000 {
        let path = dir.join(match n {
            0 => format!("{stem}{extension}"),
            n => format!("{stem} ({n}){extension}"),
        });
        let mut file = match std::fs::File::create_new(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        if let Err(e) = file.write_all(bytes) {
            let _ = std::fs::remove_file(&path);
            return Err(e);
        }
        #[cfg(windows)]
        mark_downloaded(&path);
        return Ok(path);
    }
    Err(Error::from(ErrorKind::AlreadyExists))
}

/// Saves a downloaded attachment into the user's Downloads folder (webview `<a download>` links
/// do nothing in the desktop shell). The body is the raw file; the name comes in the
/// `x-filename` header (URL-encoded). Returns the path it was saved to.
#[tauri::command]
pub async fn save_download(
    app: AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file as a raw body".into());
    };
    let raw_name = request
        .headers()
        .get("x-filename")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("download");
    let decoded = percent_decode(raw_name);
    let dir = app
        .path()
        .download_dir()
        .map_err(|e| format!("no downloads folder: {e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = write_new(&dir, &sanitize_file_name(&decoded), bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// One file of a save-all action: the name to save it under and its bytes, base64 (the IPC is
/// JSON).
#[derive(serde::Deserialize)]
pub struct SaveFile {
    pub filename: String,
    /// Standard base64, padding included.
    pub data: String,
}

/// Saves several files from one action (a whole gallery, say). Asks once for a folder and writes
/// them all there, so the shell never has to open a dialog per file. Returns the saved paths, or
/// `None` when the user cancelled the folder dialog.
#[tauri::command]
pub async fn save_files(
    app: AppHandle,
    files: Vec<SaveFile>,
) -> Result<Option<Vec<String>>, String> {
    if files.is_empty() {
        return Ok(Some(Vec::new()));
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.send(path);
    });
    let Some(folder) = rx.await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let dir = folder.into_path().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut saved = Vec::with_capacity(files.len());
    for file in files {
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(file.data.as_bytes())
            .map_err(|e| format!("bad file data: {e}"))?;
        let path = write_new(&dir, &sanitize_file_name(&file.filename), &bytes)
            .map_err(|e| e.to_string())?;
        saved.push(path.to_string_lossy().into_owned());
    }
    Ok(Some(saved))
}

/// Minimal `%XX` decoder for the file name header (invalid sequences are kept as they are).
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod download_tests {
    use super::*;

    #[test]
    fn file_names_are_made_safe() {
        assert_eq!(sanitize_file_name(r"..\..\evil.exe"), "evil.exe");
        assert_eq!(sanitize_file_name("a/b:c?.txt"), "b_c_.txt");
        assert_eq!(sanitize_file_name("   "), "download");
        assert_eq!(sanitize_file_name("..."), "download");
    }

    #[test]
    fn windows_device_names_are_prefixed() {
        assert_eq!(sanitize_file_name("CON"), "_CON");
        assert_eq!(sanitize_file_name("nul.txt"), "_nul.txt");
        assert_eq!(sanitize_file_name("Com1.tar.gz"), "_Com1.tar.gz");
        assert_eq!(sanitize_file_name("lpt9"), "_lpt9");
        assert_eq!(sanitize_file_name("COM0"), "COM0");
        assert_eq!(sanitize_file_name("console.txt"), "console.txt");
        assert_eq!(sanitize_file_name("aux .txt"), "_aux .txt");
    }

    #[test]
    fn trailing_spaces_and_dots_are_removed() {
        assert_eq!(sanitize_file_name("report. . "), "report");
        assert_eq!(sanitize_file_name("a.txt "), "a.txt");
    }

    #[test]
    fn a_long_name_is_cut_before_its_extension() {
        let name = format!("{}.png", "ä".repeat(300));
        let (stem, extension) = stem_and_extension(&name);
        assert_eq!(extension, Some("png"));
        assert!(stem.len() + 4 <= MAX_NAME_BYTES);
        assert!(stem.chars().all(|c| c == 'ä'));
        let sentence = format!("v1.{}", "x".repeat(60));
        assert_eq!(stem_and_extension(&sentence), (sentence.as_str(), None));
    }

    #[test]
    fn an_existing_file_is_never_overwritten() {
        let dir = std::env::temp_dir().join(format!("mudrix-downloads-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let first = write_new(&dir, "a.txt", b"one").unwrap();
        let second = write_new(&dir, "a.txt", b"two").unwrap();
        assert_eq!(first, dir.join("a.txt"));
        assert_eq!(second, dir.join("a (1).txt"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        #[cfg(unix)]
        {
            // A dangling link is not free to write through
            std::os::unix::fs::symlink(dir.join("elsewhere"), dir.join("b.txt")).unwrap();
            assert_eq!(
                write_new(&dir, "b.txt", b"x").unwrap(),
                dir.join("b (1).txt")
            );
            assert!(!dir.join("elsewhere").exists());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn header_names_are_percent_decoded() {
        assert_eq!(
            percent_decode("New%20Text%20Document.txt"),
            "New Text Document.txt"
        );
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%E3%81%82.txt"), "あ.txt");
    }
}
