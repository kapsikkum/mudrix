//! Which Tauri runtime a build links, in the upstream (`4b4829151`) style: one alias,
//! so modules name `crate::rt::AppHandle` / `crate::rt::WebviewWindow` instead of the
//! concrete Wry types.
//!
//! Prototype branch `spike/linux-cef-startup` (#312): selection is by target OS, exactly
//! like upstream — Linux links `tauri-runtime-cef`, every other OS links Wry. There is
//! deliberately no Cargo feature for this: the workspace check runs
//! `cargo clippy --workspace --all-targets --all-features`, which would enable a
//! `cef-linux` feature in every OS's build and drag the CEF download into the plain
//! check job, and a wry-on-by-default feature cannot be turned off by `--all-features`
//! (features only add). Target-OS selection has neither problem and is the shape
//! upstream shipped. Replacing it with an opt-in feature is a production-branch
//! decision, not this prototype's.

#[cfg(target_os = "linux")]
pub type Rt = tauri_runtime_cef::CefRuntime<tauri::EventLoopMessage>;
#[cfg(not(target_os = "linux"))]
pub type Rt = tauri::Wry;

pub type AppHandle = tauri::AppHandle<Rt>;
pub type WebviewWindow = tauri::WebviewWindow<Rt>;
// Unconditional, unlike upstream: Mudrix's clipboard command names `Window` on macOS too.
pub type Window = tauri::Window<Rt>;
