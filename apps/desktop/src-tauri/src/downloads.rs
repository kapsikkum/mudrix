//! Saving downloads: webview `<a download>` links do nothing in the shell (and several of them
//! in a row make WebView2 ask to "download multiple files"), so the shell writes them to disk
//! here: `save_download` for bytes the web app already has, `save_media` for a file the core
//! downloads itself, so a big one never crosses the webview.

use tauri::Manager;

use crate::{rpc, rt::AppHandle};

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

/// Writes a whole file; it may be asked to more than once
type Contents<'a> = dyn Fn(&mut std::fs::File) -> std::io::Result<()> + 'a;

/// Writes `bytes` as `name`, `name (1).ext`, `name (2).ext`..., whichever is still free. The
/// bytes go to a hidden `.part` file first and get their final name only when complete, so a
/// half-written file is never visible under it. Nothing that exists (or appears meanwhile) is
/// overwritten or followed.
fn write_new(
    dir: &std::path::Path,
    name: &str,
    write: &Contents,
) -> std::io::Result<std::path::PathBuf> {
    let temp = write_temp(dir, write)?;
    let result = claim_name(dir, name, &temp, write);
    let _ = std::fs::remove_file(&temp);
    result
}

/// Writes a file's contents to a new hidden file in `dir` that no other file shares a name with.
fn write_temp(dir: &std::path::Path, write: &Contents) -> std::io::Result<std::path::PathBuf> {
    use std::io::{ErrorKind, Write};
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    loop {
        let path = dir.join(format!(
            ".mudrix-{}-{}.part",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let mut file = match std::fs::File::create_new(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        if let Err(e) = write(&mut file).and_then(|()| file.flush()) {
            drop(file);
            let _ = std::fs::remove_file(&path);
            return Err(e);
        }
        return Ok(path);
    }
}

/// Gives the finished `temp` file its final name by hard-linking it, which fails instead of
/// replacing a file that exists. On a filesystem without hard links the bytes are written under
/// the name directly, which is then briefly visible half written.
fn claim_name(
    dir: &std::path::Path,
    name: &str,
    temp: &std::path::Path,
    write: &Contents,
) -> std::io::Result<std::path::PathBuf> {
    use std::io::{Error, ErrorKind};
    let (stem, extension) = stem_and_extension(name);
    let extension = extension.map_or(String::new(), |e| format!(".{e}"));
    let mut linking = true;
    for n in 0..1000 {
        let path = dir.join(match n {
            0 => format!("{stem}{extension}"),
            n => format!("{stem} ({n}){extension}"),
        });
        if linking {
            match std::fs::hard_link(temp, &path) {
                Ok(()) => {
                    #[cfg(windows)]
                    mark_downloaded(&path);
                    return Ok(path);
                }
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(_) => linking = false,
            }
        }
        let mut file = match std::fs::File::create_new(&path) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        };
        if let Err(e) = write(&mut file) {
            let _ = std::fs::remove_file(&path);
            return Err(e);
        }
        #[cfg(windows)]
        mark_downloaded(&path);
        return Ok(path);
    }
    Err(Error::from(ErrorKind::AlreadyExists))
}

/// The user's Downloads folder, created when it is missing.
fn downloads_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = match app.path().download_dir() {
        Ok(dir) => dir,
        // Linux only knows it from xdg-user-dirs, which not every system has set up. A Flatpak
        // then can't reach the folder either: one made here would vanish with the sandbox.
        Err(e) => app
            .path()
            .home_dir()
            .ok()
            .map(|home| home.join("Downloads"))
            .filter(|dir| dir.is_dir() || !std::path::Path::new("/.flatpak-info").exists())
            .ok_or_else(|| format!("no downloads folder: {e}"))?,
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Writes a file into the Downloads folder off the async threads and returns where it went.
async fn save_to_downloads(
    app: &AppHandle,
    file_name: String,
    write: impl Fn(&mut std::fs::File) -> std::io::Result<()> + Send + 'static,
) -> Result<String, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = downloads_dir(&app)?;
        let path =
            write_new(&dir, &sanitize_file_name(&file_name), &write).map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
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
    let bytes = bytes.clone();
    save_to_downloads(&app, percent_decode(raw_name), move |file| {
        std::io::Write::write_all(file, &bytes)
    })
    .await
}

/// Downloads a message's media in the core and saves it into the Downloads folder, so the bytes
/// never go through the webview. `token` is the caller's, unique per download: the
/// `cancelMediaDownload` call with it ends this one with the error `cancelled`. Progress goes
/// to `on_progress` as `{ received, total }`. Returns the path it was saved to.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn save_media(
    app: AppHandle,
    core: tauri::State<'_, rpc::Core>,
    client: u64,
    source: serde_json::Value,
    filename: String,
    size: Option<u64>,
    token: String,
    on_progress: tauri::ipc::Channel<mudrix_core::DownloadProgress>,
) -> Result<String, String> {
    let client = core.client(client).ok_or("this client was released")?;
    // Before the download, which may be a big one
    downloads_dir(&app)?;
    let media = client
        .download_media_to_disk(
            source,
            size,
            &token,
            &crate::media_stream::buffer_dir(&app)?,
            |progress| {
                let _ = on_progress.send(progress);
            },
        )
        .await
        .map_err(|e| e.to_string())?;
    save_to_downloads(&app, filename, move |file| media.copy_to(file)).await
}

/// Shows a saved file in the file manager, selected. Only reveals: it never opens the file.
#[tauri::command]
pub async fn reveal_file(path: String) -> Result<(), String> {
    crate::reveal::reveal(path.into()).await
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

    fn contents(bytes: &'static [u8]) -> impl Fn(&mut std::fs::File) -> std::io::Result<()> {
        move |file| std::io::Write::write_all(file, bytes)
    }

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
        let first = write_new(&dir, "a.txt", &contents(b"one")).unwrap();
        let second = write_new(&dir, "a.txt", &contents(b"two")).unwrap();
        assert_eq!(first, dir.join("a.txt"));
        assert_eq!(second, dir.join("a (1).txt"));
        assert_eq!(std::fs::read(&first).unwrap(), b"one");
        #[cfg(unix)]
        {
            // A dangling link is not free to write through
            std::os::unix::fs::symlink(dir.join("elsewhere"), dir.join("b.txt")).unwrap();
            assert_eq!(
                write_new(&dir, "b.txt", &contents(b"x")).unwrap(),
                dir.join("b (1).txt")
            );
            assert!(!dir.join("elsewhere").exists());
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn scratch_dir(label: &str) -> std::path::PathBuf {
        let dir =
            std::env::temp_dir().join(format!("mudrix-downloads-{label}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn names(dir: &std::path::Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn no_temporary_file_is_left_behind() {
        let dir = scratch_dir("temp");
        write_new(&dir, "a.txt", &contents(b"one")).unwrap();
        write_new(&dir, "a.txt", &contents(b"two")).unwrap();
        write_new(&dir, "a.txt", &contents(b"three")).unwrap();
        assert_eq!(names(&dir), ["a (1).txt", "a (2).txt", "a.txt"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_failed_save_leaves_nothing() {
        let dir = scratch_dir("failed");
        let missing = dir.join("missing");
        assert!(write_new(&missing, "a.txt", &contents(b"one")).is_err());
        assert!(!missing.exists());
        // Every name taken: the temporary file still goes
        for n in 0..1000 {
            let name = if n == 0 {
                "a.txt".to_string()
            } else {
                format!("a ({n}).txt")
            };
            std::fs::write(dir.join(name), b"old").unwrap();
        }
        assert!(write_new(&dir, "a.txt", &contents(b"new")).is_err());
        assert!(names(&dir).iter().all(|name| !name.ends_with(".part")));
        assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"old");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn numbering_skips_names_in_use_and_keeps_their_content() {
        let dir = scratch_dir("numbering");
        std::fs::write(dir.join("a.txt"), b"mine").unwrap();
        std::fs::write(dir.join("a (1).txt"), b"mine too").unwrap();
        let saved = write_new(&dir, "a.txt", &contents(b"new")).unwrap();
        assert_eq!(saved, dir.join("a (2).txt"));
        assert_eq!(std::fs::read(&saved).unwrap(), b"new");
        assert_eq!(std::fs::read(dir.join("a.txt")).unwrap(), b"mine");
        assert_eq!(std::fs::read(dir.join("a (1).txt")).unwrap(), b"mine too");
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
