//! The Tauri runtime this build links, in the upstream style: one alias, so desktop
//! code names `crate::rt::AppHandle` / `crate::rt::WebviewWindow` instead of the
//! concrete Wry types. Today every platform links Wry; the alias exists so a future
//! runtime variant does not have to touch every signature at once.

pub type Rt = tauri::Wry;

pub type AppHandle = tauri::AppHandle<Rt>;
pub type WebviewWindow = tauri::WebviewWindow<Rt>;
// Unconditional, unlike upstream: Mudrix's clipboard command names `Window` on macOS too.
pub type Window = tauri::Window<Rt>;
