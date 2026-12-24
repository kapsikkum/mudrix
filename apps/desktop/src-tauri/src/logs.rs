//! The app's log file (`mudrix.log` in the system's log folder for the app): the core's lines,
//! the web app's warnings and errors, and a way to open the folder for a bug report

use std::path::PathBuf;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

const LOG_NAME: &str = "mudrix";

fn log_dir<R: Runtime>(app: &AppHandle<R>) -> Result<PathBuf, String> {
    app.path().app_log_dir().map_err(|e| e.to_string())
}

/// Shows the log file in the file manager, or opens its folder when there is no file yet
#[tauri::command]
pub fn open_log_dir<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let dir = log_dir(&app)?;
    let file = dir.join(format!("{LOG_NAME}.log"));
    if file.exists() {
        return app
            .opener()
            .reveal_item_in_dir(file)
            .map_err(|e| e.to_string());
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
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
