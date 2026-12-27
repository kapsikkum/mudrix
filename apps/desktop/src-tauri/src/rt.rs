//! Which Tauri runtime a build links, in the upstream (`4b4829151`) style: one alias,
//! so modules name `crate::rt::AppHandle` / `crate::rt::WebviewWindow` instead of the
//! concrete Wry types.
//!
//! Linux links `tauri-runtime-cef`; other platforms link Wry. Selecting by target
//! rather than additive Cargo features keeps `--all-features` builds unambiguous.

#[cfg(target_os = "linux")]
pub type Rt = tauri_runtime_cef::CefRuntime<tauri::EventLoopMessage>;
#[cfg(not(target_os = "linux"))]
pub type Rt = tauri::Wry;

pub type AppHandle = tauri::AppHandle<Rt>;
pub type WebviewWindow = tauri::WebviewWindow<Rt>;
// Unconditional, unlike upstream: Mudrix's clipboard command names `Window` on macOS too.
pub type Window = tauri::Window<Rt>;
