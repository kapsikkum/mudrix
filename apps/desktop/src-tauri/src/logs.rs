//! The app's log file (`mudrix.log` in the system's log folder for the app): the core's lines,
//! the web app's warnings and errors, and a way to open the folder for a bug report

use std::path::PathBuf;

use tauri::{AppHandle, Manager, Runtime};

const LOG_NAME: &str = "mudrix";

fn log_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_log_dir().map_err(|e| e.to_string())
}

/// Shows the log file in the file manager. With no file yet it is created empty, so there is
/// something to select and the folder opens even in a Flatpak, where the portal only takes a file.
#[tauri::command]
pub async fn open_log_dir<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let dir = log_dir(&app)?;
    let file = dir.join(format!("{LOG_NAME}.log"));
    let target = file.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&dir)?;
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&target)
            .map(drop)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    crate::reveal::reveal(file).await
}

/// The line a finished main-page load logs under `mudrix::web`, or `None` when this
/// load event is not the main page finishing: the Ubuntu sandbox job waits for this
/// marker (in the release build's stderr, which carries the same layer as the file)
/// as proof a page actually ran in the sandbox.
fn page_loaded_message(label: &str, finished: bool) -> Option<&'static str> {
    (finished && label == crate::MAIN_WINDOW).then_some("web page loaded")
}

/// Page-load hook for the builder: logs the `mudrix::web` marker above when the main
/// page finishes loading, in every profile.
pub fn on_page_load<R: Runtime>(
    webview: &tauri::Webview<R>,
    payload: &tauri::webview::PageLoadPayload<'_>,
) {
    if let Some(line) = page_loaded_message(
        webview.label(),
        payload.event() == tauri::webview::PageLoadEvent::Finished,
    ) {
        tracing::info!(target: "mudrix::web", "{line}");
    }
}

/// A warning or error from the web app's console, at most 4000 characters
#[tauri::command]
pub fn write_web_log(error: bool, line: String) {
    let line: String = line.chars().take(4000).collect();
    if error {
        tracing::error!(target: "mudrix::web", "{line}");
    } else {
        tracing::warn!(target: "mudrix::web", "{line}");
    }
}

pub fn setup<R: Runtime>(app: &AppHandle<R>) {
    let started = log_dir(app).and_then(|dir| {
        mudrix_core::logging::start_log_file(&dir, LOG_NAME).map_err(|e| e.to_string())
    });
    if let Err(error) = started {
        eprintln!("couldn't start the log file: {error}");
        return;
    }
    let info = app.package_info();
    tracing::info!(target: "mudrix", "{} {}", info.name, info.version);
}

#[cfg(test)]
mod tests {
    use super::page_loaded_message;
    use crate::MAIN_WINDOW;

    #[test]
    fn only_a_finished_main_page_load_logs_the_web_marker() {
        assert_eq!(
            page_loaded_message(MAIN_WINDOW, true),
            Some("web page loaded")
        );
        // A load that merely started has run no page yet.
        assert_eq!(page_loaded_message(MAIN_WINDOW, false), None);
        // Popouts and helper windows finishing must not speak for the main page.
        assert_eq!(page_loaded_message("popout", true), None);
    }
}
