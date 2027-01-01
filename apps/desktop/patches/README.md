# Temporary tauri-runtime-cef patches

Build-time-only patches to the pinned `tauri-runtime-cef` revision, applied by
`scripts/wayland-appid-patch.mjs` (wired in `scripts/run-tauri.mjs`) to a temp copy
injected through a Cargo `paths` override. Nothing is vendored and `Cargo.lock`
never changes. Each patch auto-skips when the pinned source already carries the
equivalent upstream fix (marker check in the generator, then reverse-apply) and
fails with a drift hint when it no longer applies. Delete a patch file and its
generator hook once the pin includes an upstream revision carrying the fix.

| Patch                              | Fixes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Upstream equivalent to wait for                                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `wayland-appid.patch`              | cef-rs 158 drops the Wayland app id when returning `LinuxWindowProperties` (`CefString::from(&str)` is `Clear`-owned; only `Borrowed` converts back). Builds the raw UTF-16 string directly.                                                                                                                                                                                                                                                                                                     | App-id assignment accepting the owned string, or a `Borrowed` conversion for `Clear` strings.                    |
| `wayland-frameless.patch`          | Native Wayland has no drag-region forwarding or bounds/resize reporting, so a frameless custom window cannot be dragged or resized. Mirrors the X11 behaviour.                                                                                                                                                                                                                                                                                                                                   | `on_draggable_regions_changed` → `set_draggable_regions` plus `Resized` on bounds change in the Wayland backend. |
| `wayland-drag-drop.patch` (#477)   | The Wayland webview build forced `drag_drop_handler_enabled = false` (which also drops the bridge init script) and the Wayland app discarded every `DragDropScriptEvent`, so files dropped into the timeline never attached. Keeps the caller's setting and emits the drops as window events, as the X11 runtime does.                                                                                                                                                                           | Wayland build honouring the attribute and forwarding script drag-drop events.                                    |
| `cef-popup-schemes.patch` (#476)   | A native CEF popup browser has its own id, so the per-browser custom-scheme registry misses it and a `tauri://` popup page never loads. Carries the registry into the client/life-span handler and registers the opener's schemes for popup browsers (removed on close).                                                                                                                                                                                                                         | Popup browsers inheriting the opener's scheme handlers.                                                          |
| `wayland-window-state.patch`       | Native Wayland treated `set_size` as a no-op (saved size never restored, current size frozen at creation) and `unminimize` as an unconditional CEF `restore()`, which also leaves maximized state — so every explicit launch undid a restored maximize. Resizes the native window in place (compositor-chosen origin kept; position stays unsupported), answers size queries from the native window, guards unminimize to actually-minimized windows, and forwards only real fullscreen changes. | `SetSize` resizing the native window, live size queries, and a minimized-only unminimize in the Wayland backend. |
| `wayland-window-icon.patch` (#525) | The native Wayland window never received the Tauri window icon (`window_icon` unused at creation, `WindowMessage::SetIcon` dropped), so CEF kept sending Chromium's own icon through `xdg_toplevel_icon_v1` and KDE showed Chromium in the taskbar. Carries the icon in `WindowConfig` and sets it as the CEF window and app icon on creation and on `set_icon`.                                                                                                                                 | Wayland window creation applying `window_icon` and `SetIcon` via `set_window_icon` / `set_window_app_icon`.      |

## Not patched here: native-Wayland multi-window (#478)

The pinned runtime's Wayland app holds exactly one window
(`src/wayland/mod.rs`: `window: Option<WaylandWindow>`; `create_window` returns
`Error::CreateWindow` once set, `create_webview` always errors, and
`src/wayland/window.rs` closes popup browser views). Every secondary window —
call pop-out, screen-share bar, share picker — therefore fails on native
Wayland. Real support means redesigning that app around a window map (message
routing, scheme-entry cleanup, close/exit bookkeeping all key off the single
field today) plus a popup window for `on_popup_browser_view_created`; that is
an upstream-shaped change, not a maintainable build-time patch, so it is not
forced here.

App-side handling until then:

- Call pop-out: on X11 the shell's popup policy (`popout_popup_allowed` in
  `src-tauri/src/lib.rs`) allows only the call page as a native CEF popup;
  on native Wayland the policy denies and the page hides the pop-out button
  (`canOpenCallPopoutWindow`).
- Screen-share bar: the shell skips creation on native Wayland (one log line);
  stop sharing from the call window.
- Share picker: the command brings the main window forward and fails on native
  Wayland, and the web app falls back to its in-page picker there (so the
  picker is visible even when started from the global shortcut over another
  app or while hidden in the tray).
- Escape hatch: `MUDRIX_WAYLAND=0` with `DISPLAY` present selects the X11
  backend, which supports all windows.
