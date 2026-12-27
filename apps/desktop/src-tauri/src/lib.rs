#![recursion_limit = "256"]

mod activity;
#[cfg(windows)]
mod audio_session;
mod badge;
mod browser_call;
#[cfg(target_os = "linux")]
mod cef_migration;
mod clipboard;
mod dev;
mod downloads;
mod global_keys;
mod keep_awake;
mod keyfile;
mod links;
mod logs;
mod loopback;
mod media_server;
mod media_stream;
mod permissions;
mod popout;
mod rpc;
mod rt;
mod screen_share;
mod screenshare;
mod settings;
mod shell;
mod time_format;
mod toast;
mod tray;
mod update;
#[cfg(target_os = "linux")]
mod video_frame;

use std::sync::Mutex;

use tauri::{window::Color, AppHandle, Manager, Runtime, Url, WebviewWindowBuilder};

use crate::rt::{Rt, WebviewWindow};
#[cfg(debug_assertions)]
use tauri_plugin_single_instance as _;
use tauri_plugin_window_state::WindowExt as _;

pub const MAIN_WINDOW: &str = "main";

/// Where the window's size and place are kept. A dev build gets a file of its own, or it would
/// open exactly over the installed app's window.
const WINDOW_STATE_FILE: &str = if cfg!(debug_assertions) {
    ".window-state.dev.json"
} else {
    ".window-state.json"
};

/// The autostart entry passes this flag, so "start minimised" only applies to a start at login
const AUTOSTART_FLAG: &str = "--autostart";

/// The directory account stores live in (`StoreConfig.location` is relative to it): app data, or
/// its `dev` child for a development build, so dev stores do not mix with the installed app's.
fn store_dir<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<std::path::PathBuf> {
    let data = app.path().app_data_dir()?;
    Ok(if cfg!(debug_assertions) {
        data.join("dev")
    } else {
        data
    })
}

/// The store directory names the web app makes: `mudrix-<uuid>`, and `wizardchat-<uuid>` for
/// accounts migrated from before the rename. Anything else (`.`, `..`, a path, ...) is refused.
fn is_store_location(location: &str) -> bool {
    ["mudrix-", "wizardchat-"]
        .iter()
        .any(|prefix| location.strip_prefix(prefix).is_some_and(is_uuid))
}

/// The canonical UUID `crypto.randomUUID()` makes (version 4, RFC 4122 variant).
fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => *b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
        && bytes[14] == b'4'
        && matches!(bytes[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
}

/// Deletes the database directory of a signed-out account (`StoreConfig.location`)
#[tauri::command]
fn core_delete_store(app: crate::rt::AppHandle, location: String) -> Result<(), String> {
    if !is_store_location(&location) {
        return Err("invalid store location".into());
    }
    let path = store_dir(&app).map_err(|e| e.to_string())?.join(&location);
    match std::fs::remove_dir_all(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// The origins the app's own pages come from: Tauri's custom protocol in a built app, and Vite's
/// server when this is a dev build. Nothing outside them may load in a webview.
fn is_app_url(url: &Url) -> bool {
    let production = if cfg!(windows) {
        url.scheme() == "http" && url.host_str() == Some("tauri.localhost") && url.port().is_none()
    } else {
        url.scheme() == "tauri" && url.host_str() == Some("localhost") && url.port().is_none()
    };
    let dev = cfg!(debug_assertions)
        && url.scheme() == "http"
        && url.host_str() == Some("localhost")
        && url.port() == Some(5190);
    production || dev
}

/// Whether a webview may navigate to `url`: the app's own origins, plus `about:blank`, the empty
/// page the call popout is built on before it loads its app page.
pub(crate) fn may_navigate(url: &Url) -> bool {
    is_app_url(url) || url.as_str() == "about:blank"
}

/// The navigation guard for every webview, including the call popout and the screen share bar,
/// which are built in their own modules.
struct NavigationGuard;

impl<R: Runtime> tauri::plugin::Plugin<R> for NavigationGuard {
    fn name(&self) -> &'static str {
        "mudrix-navigation"
    }

    fn on_navigation(&mut self, _webview: &tauri::Webview<R>, url: &Url) -> bool {
        may_navigate(url)
    }
}

/// The theme's background behind the web app, so resizing and reloading don't flash another colour
#[tauri::command]
fn set_background_color(window: WebviewWindow, color: Color) {
    let _ = window.set_background_color(Some(color));
}

/// Restarts the whole shell: the recovery path when the webview is stuck and a page reload is
/// not enough. The store and settings live on disk, so nothing is lost.
#[tauri::command]
fn restart_app(app: crate::rt::AppHandle) {
    app.restart();
}

/// Bumped on every focus, so a hide scheduled by a fullscreen close is dropped when the user
/// comes back before the delay runs out
static HIDE_AFTER_FULLSCREEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub(crate) fn focus_main<R: Runtime>(app: &AppHandle<R>) {
    HIDE_AFTER_FULLSCREEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// Closing the main window hides it to the tray when "keep running in the background" is on
/// (macOS always keeps the app running when the window closes, like other Mac apps)
fn hide_on_close<R: Runtime>(window: &tauri::Window<R>, event: &tauri::WindowEvent) {
    let tauri::WindowEvent::CloseRequested { api, .. } = event else {
        return;
    };
    if window.label() != MAIN_WINDOW {
        return;
    }
    let keep = cfg!(target_os = "macos")
        || settings::get_if_ready(window.app_handle()).is_none_or(|s| s.keep_running_in_background);
    if !keep {
        return;
    }
    api.prevent_close();
    let app = window.app_handle().clone();
    if window.is_fullscreen().unwrap_or(false) {
        // A fullscreen window that hides leaves a black space behind: leave fullscreen first
        let _ = window.set_fullscreen(false);
        let generation =
            HIDE_AFTER_FULLSCREEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(800));
            if HIDE_AFTER_FULLSCREEN.load(std::sync::atomic::Ordering::SeqCst) == generation {
                shell::hide_main_window(&app);
            }
        });
    } else {
        shell::hide_main_window(&app);
    }
}

#[cfg(all(debug_assertions, windows))]
fn webview_data_folder() -> &'static str {
    // A `tauri dev` session and a built debug installer are both debug builds. They must not share
    // WebView2's user data folder: the second one then fails to create its webview with
    // ERROR_INVALID_STATE. Installed debug builds keep the old folder so they do not lose data.
    if crate::dev::IS_DEV {
        "dev-webview-dev"
    } else {
        "dev-webview"
    }
}

// WebKitGTK before 2.52 aborts the whole app when an element goes fullscreen
#[cfg(any())]
fn disable_broken_fullscreen(window: &crate::rt::WebviewWindow) -> tauri::Result<()> {
    let version = unsafe {
        use webkit2gtk::ffi::{webkit_get_major_version, webkit_get_minor_version};
        (webkit_get_major_version(), webkit_get_minor_version())
    };
    if version >= (2, 52) {
        return Ok(());
    }
    window.with_webview(|webview| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        if let Some(settings) = webview.inner().settings() {
            settings.set_enable_fullscreen(false);
        }
    })
}

// WebKitGTK ships with WebRTC and getUserMedia turned off, so calls could not connect. This turns
// them on. The WebKitGTK build has to have WebRTC compiled in, which not every distribution or
// Flatpak runtime does; without it the web app still says that calls need WebRTC.
// `reload`: the page already loaded without them, and only a reload lets it see them.
#[cfg(any())]
pub(crate) fn enable_calls(window: &crate::rt::WebviewWindow, reload: bool) -> tauri::Result<()> {
    window.with_webview(move |webview| {
        use webkit2gtk::{SettingsExt, WebViewExt};
        let view = webview.inner();
        if let Some(settings) = view.settings() {
            if !settings.enables_webrtc() || !settings.enables_media_stream() {
                settings.set_enable_webrtc(true);
                settings.set_enable_media_stream(true);
                if reload {
                    view.reload();
                }
            }
        }
    })
}

// GTK reads the font DPI from the desktop's settings schemas. Without them it stays at -1, which
// WebKit takes as the page's scale: everything ends up outside the window and it looks empty.
#[cfg(target_os = "linux")]
fn ensure_font_dpi() {
    use gtk::prelude::GtkSettingsExt;
    // In 1024ths of a dot per inch
    const DEFAULT_DPI: i32 = 96 * 1024;
    if let Some(settings) = gtk::Settings::default() {
        if settings.gtk_xft_dpi() <= 0 {
            settings.set_gtk_xft_dpi(DEFAULT_DPI);
        }
    }
}

// WebKit's watchdog kills a hung web process after ~10 s; nothing would put a page back on screen
#[cfg(any())]
fn recover_dead_web_process(window: &crate::rt::WebviewWindow) -> tauri::Result<()> {
    use std::sync::{
        atomic::{AtomicU32, Ordering},
        Arc,
    };
    window.with_webview(move |webview| {
        use webkit2gtk::{LoadEvent, WebViewExt};
        let view = webview.inner();
        // Terminations since the page last finished loading. A page that dies while loading
        // never reaches `Finished`, so the count keeps growing and the reloads stop.
        let deaths = Arc::new(AtomicU32::new(0));
        {
            let deaths = Arc::clone(&deaths);
            view.connect_web_process_terminated(move |view, reason| {
                let deaths = deaths.fetch_add(1, Ordering::Relaxed) + 1;
                eprintln!("webview: web process terminated ({reason:?}), {deaths} in a row");
                if deaths > 3 {
                    eprintln!("webview: web process keeps dying, leaving the page alone");
                    return;
                }
                view.reload();
            });
        }
        view.connect_load_changed(move |_, event| {
            if event == LoadEvent::Finished {
                deaths.store(0, Ordering::Relaxed);
            }
        });
    })
}

/// CEF startup for the Linux prototype branch (#312), ported from upstream `start_cef`
/// (`4b4829151`, fixes through `ec3651f0e`). This branch links CEF on Linux
/// unconditionally (upstream-style selection, see `rt.rs`); non-Linux keeps Wry.
#[cfg(target_os = "linux")]
fn chromium_args() -> Vec<(String, Option<String>)> {
    use std::os::unix::fs::MetadataExt;
    // Setuid helper staged beside the binary, or under `lib/mudrix` in a tarball install
    // (the deb/rpm postinst owns it; packaging is a later spike step). Process-local env
    // only: nothing on the host changes. No helper, no Chromium flags: no sandbox
    // weakening anywhere in this prototype, so CEF fails closed where neither the helper
    // nor user namespaces exist — startup blocker to measure in CI, never hidden here.
    let helper = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.canonicalize().ok())
        .into_iter()
        .flat_map(|exe| {
            [
                exe.parent().map(|dir| dir.join("chrome-sandbox")),
                exe.parent()
                    .and_then(|dir| dir.parent())
                    .map(|dir| dir.join("lib/mudrix/chrome-sandbox")),
            ]
        })
        .flatten()
        .find(|path| {
            std::fs::metadata(path).is_ok_and(|meta| meta.uid() == 0 && meta.mode() & 0o4000 != 0)
        });
    if let Some(helper) = helper {
        std::env::set_var("CHROME_DEVEL_SANDBOX", helper);
    }
    Vec::new()
}

#[cfg(target_os = "linux")]
fn wayland_window() -> bool {
    let flatpak_wayland = std::path::Path::new("/.flatpak-info").exists()
        && std::env::var_os("WAYLAND_DISPLAY").is_some_and(|display| !display.is_empty());
    flatpak_wayland || std::env::var("MUDRIX_WAYLAND").is_ok_and(|value| value == "1")
}

#[cfg(target_os = "linux")]
fn start_cef() -> bool {
    use tauri_runtime_cef::{CefConfig, LinuxWindowing};
    let wayland = wayland_window();
    let is_helper = std::env::args().any(|arg| arg.starts_with("--type="));
    tauri_runtime_cef::configure(CefConfig {
        identifier: "chat.mudrix.desktop".into(),
        // Own profile namespace: never the WebKitGTK profile. Path choice only —
        // this runs before the single-instance hand-over, so it must not mutate
        // anything: a populated legacy cache profile stays authoritative and
        // untouched (another instance may hold it), fresh profiles start under
        // persistent XDG data (see cef_migration::resolve_cef_path). Helper
        // processes compute the identical path. The account registry itself is
        // imported separately by cef_migration, once.
        cache_path: cef_migration::cef_cache_path(),
        // No custom media scheme: Mudrix serves timeline media over its loopback HTTP
        // server (media_server.rs), which Chromium plays as-is.
        custom_schemes: ["tauri", "ipc", "asset"].map(String::from).into(),
        deep_link_schemes: vec!["chat.mudrix.desktop".into()],
        command_line_args: chromium_args(),
        linux_windowing: if wayland {
            LinuxWindowing::Wayland
        } else {
            LinuxWindowing::X11
        },
        ..Default::default()
    });
    if is_helper {
        tauri_runtime_cef::run_cef_helper_process();
        return false;
    }
    tauri_runtime_cef::set_popup_policy(|_| false);
    tauri_runtime_cef::set_permission_policy(|request, responder| {
        use tauri_runtime_cef::{DenyReason, PermissionKind, Verdict};
        let local = request
            .origin
            .as_ref()
            .is_some_and(|origin| origin.is_app_local());
        if request.webview_label != "main" || !local {
            return responder.deny(DenyReason::InvalidOrigin);
        }
        let verdicts = request
            .kinds
            .iter()
            .map(|kind| match kind {
                PermissionKind::Microphone
                | PermissionKind::Camera
                | PermissionKind::ScreenCapture
                | PermissionKind::Geolocation => Verdict::Allow,
                _ => Verdict::Deny,
            })
            .collect();
        responder.decide(verdicts)
    });
    true
}

/// Second launch on Linux: hand args to the running instance over D-Bus before CEF
/// starts. The single-instance plugin would do this too, but only once CEF runs, and
/// CEF refuses to start while another instance holds its cache (upstream `7a012cfe3`).
/// Names follow the plugin's default for our identifier
/// (`chat.mudrix.desktop.SingleInstance`, path derived by replacing `.` with `/`).
#[cfg(target_os = "linux")]
fn hand_over_to_running_app() -> bool {
    let args: Vec<String> = std::env::args_os()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    zbus::blocking::connection::Builder::session()
        .and_then(|builder| {
            builder
                .method_timeout(std::time::Duration::from_secs(5))
                .build()
        })
        .and_then(|bus| {
            bus.call_method(
                Some("chat.mudrix.desktop.SingleInstance"),
                "/chat/mudrix/desktop/SingleInstance",
                Some("org.SingleInstance.DBus"),
                "ExecuteCallback",
                &(args, cwd.to_string_lossy().as_ref()),
            )
        })
        .is_ok()
}

pub fn run() {
    #[cfg(target_os = "linux")]
    if !start_cef() || hand_over_to_running_app() {
        return;
    }
    #[cfg(all(debug_assertions, windows))]
    if std::env::var_os("WEBVIEW2_USER_DATA_FOLDER").is_none() {
        if let Ok(local_data) = std::env::var("LOCALAPPDATA") {
            let dev_webview = std::path::PathBuf::from(local_data)
                .join("chat.mudrix.desktop")
                .join(webview_data_folder());
            let _ = std::fs::create_dir_all(&dev_webview);
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", dev_webview);
        }
    }

    #[allow(unused_mut)]
    let mut builder = tauri::Builder::<Rt>::default();
    // Shipped installers are debug-profile builds (unsigned), so gate on the dev session, not
    // the profile: a `tauri dev` run may sit next to the installed app, an installer may not
    if !dev::IS_DEV {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main(app)
        }));
    }

    // Under CEF on Linux, permission verdicts come from tauri-runtime-cef's policy in
    // `start_cef` (upstream wires the Wry hook only off-Linux); every other build keeps
    // the Wry hook, which answers from the app's own pages only.
    #[cfg(not(target_os = "linux"))]
    let builder = builder.on_permission_request(|webview, kind| {
        permissions::answer(kind, webview.url().is_ok_and(|url| is_app_url(&url)))
    });

    let app = builder
        // Only the app's own pages may navigate, in every window (see the builder below too)
        .plugin(NavigationGuard)
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filename(WINDOW_STATE_FILE)
                .with_state_flags(shell::window_state_flags())
                .with_denylist(&[
                    screenshare::BAR_WINDOW,
                    popout::POPOUT_WINDOW,
                    screen_share::PICKER_WINDOW,
                ])
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_FLAG]),
        ))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(rpc::Core::new())
        .manage(keyfile::KeyFiles::default())
        .manage(clipboard::DroppedPaths::default())
        .manage(shell::FullscreenState::default())
        .manage(links::Pending::default())
        .manage(links::Shown::default())
        .manage(global_keys::GlobalKeys::default())
        .manage(keep_awake::KeepAwake::default())
        .manage(std::sync::Arc::new(update::PendingUpdate::default()))
        .manage(screen_share::Capture::default())
        .manage(media_stream::Streams::default())
        .manage(browser_call::BrowserCall::default())
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW {
                return;
            }
            hide_on_close(window, event);
            if matches!(
                event,
                tauri::WindowEvent::Resized(_) | tauri::WindowEvent::ScaleFactorChanged { .. }
            ) {
                shell::check_fullscreen(window.app_handle());
            }
            // Native drops the OS hands the window itself (X11) arrive here; the
            // CEF handler's drops arrive as webview events below. Either way the
            // paths of the last main-window drop are remembered, so the page may
            // read only files the user actually dropped (`read_file_paths`).
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                if let Some(dropped) = window.app_handle().try_state::<clipboard::DroppedPaths>() {
                    dropped.set(paths);
                }
            }
            if matches!(event, tauri::WindowEvent::Destroyed) {
                screenshare::close_bar(window.app_handle());
                popout::close_popout(window.app_handle());
                // The webview is gone: nothing may keep capturing or holding the display awake
                if let Some(capture) = window.app_handle().try_state::<screen_share::Capture>() {
                    capture.stop_background();
                }
                if let Some(keep_awake) = window.app_handle().try_state::<keep_awake::KeepAwake>() {
                    keep_awake.clear();
                }
            }
        })
        .on_webview_event(|webview, event| {
            // CEF on Linux reports native drops as webview events; remember the
            // main window's dropped paths for `read_file_paths` (see above).
            if webview.label() == MAIN_WINDOW {
                if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) =
                    event
                {
                    if let Some(dropped) = webview.try_state::<clipboard::DroppedPaths>() {
                        dropped.set(paths);
                    }
                }
            }
        })
        .setup(|app| {
            logs::setup(app.handle());
            // CEF only (staged #312): GTK on Wayland next to CEF on XWayland crashes on
            // monitor/scale changes (upstream `c73b85d9b`); keep GTK on CEF's backend.
            #[cfg(target_os = "linux")]
            {
                if !wayland_window() {
                    gtk::gdk::set_allowed_backends("x11");
                }
                gtk::init()?;
                tauri_runtime_cef::install_x_error_handlers();
            }
            // Account stores (`StoreConfig.location`) are relative paths: keep them in app data
            let data = store_dir(app.handle())?;
            std::fs::create_dir_all(&data)?;
            std::env::set_current_dir(&data)?;

            #[cfg(target_os = "linux")]
            ensure_font_dpi();
            // Read first: the window's frame is chosen when it is built, because a Wayland
            // compositor settles server-side decorations when the window is first mapped
            #[cfg(target_os = "linux")]
            app.manage(media_server::start(app.handle().clone())?);
            #[cfg(not(target_os = "linux"))]
            app.manage(media_server::Server { port: 0 });
            let loaded = settings::load(app.handle());
            let start_hidden =
                loaded.start_minimized && std::env::args().any(|a| a == AUTOSTART_FLAG);
            if let Some(config) = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == MAIN_WINDOW)
            {
                let window =
                    WebviewWindowBuilder::from_config(app, config)?.on_navigation(may_navigate);
                let popout_handle = app.handle().clone();
                let window = window.on_new_window(move |url, features| {
                    popout::on_new_window(&popout_handle, url, features)
                });
                // The app draws its own title bar and, unless the setting asks for the system's
                // frame, the window buttons too. macOS keeps its native traffic lights.
                #[cfg(not(target_os = "macos"))]
                let window = window.decorations(loaded.window_controls.native_frame());
                #[cfg(windows)]
                let window = window.content_protected(loaded.block_screen_capture);
                // Linux (CEF) keeps Tauri's drag-and-drop handler: the CEF runtime
                // collects the dropped files' native paths itself and reports them
                // as drag-drop events (see `on_webview_event` below), which the
                // page reads through `read_file_paths`. Other shells turn the
                // handler off and use DOM `File` drops.
                #[cfg(not(target_os = "linux"))]
                let window = window.disable_drag_drop_handler();
                #[cfg(all(debug_assertions, windows))]
                let window = window
                    .data_directory(app.path().app_local_data_dir()?.join(webview_data_folder()));
                window.build()?;
            }
            app.manage(settings::SettingsState(Mutex::new(loaded)));
            #[cfg(windows)]
            toast::init(app.handle());
            tray::build(app.handle())?;
            activity::init(app.handle());
            // The window starts hidden (no flash): place it, then show it unless this is a start
            // at login that should stay in the tray
            if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
                // WebView2 may run its browser process outside this app's process tree; the
                // screen share's loopback capture has to exclude it by its own ID
                #[cfg(windows)]
                screen_share::track_webview(&window);
                #[cfg(any())]
                disable_broken_fullscreen(&window)?;
                #[cfg(any())]
                recover_dead_web_process(&window)?;
                #[cfg(any())]
                enable_calls(&window, true)?;
                if let Some(icon) = dev::window_icon() {
                    let _ = window.set_icon(icon);
                }
                if dev::IS_DEV {
                    let _ = window.set_title(&dev::name(app.handle()));
                }
                let _ = window.restore_state(shell::window_state_flags());
                if !start_hidden {
                    focus_main(app.handle());
                }
            }
            // Name the webview's audio in the volume mixer after the app, not after
            // msedgewebview2.exe; starts after `track_webview` so it knows the browser process
            #[cfg(windows)]
            audio_session::start(app.package_info().name.clone());
            links::setup(app.handle());
            update::start(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            rpc::rpc_connect,
            rpc::rpc_call,
            rpc::rpc_release,
            rpc::rpc_cancel,
            core_delete_store,
            #[cfg(target_os = "linux")]
            cef_migration::cef_migration_status,
            #[cfg(target_os = "linux")]
            cef_migration::cef_migration_import,
            #[cfg(target_os = "linux")]
            cef_migration::cef_migration_mark_done,
            logs::open_log_dir,
            logs::write_web_log,
            media_stream::media_stream_open,
            media_stream::media_stream_close,
            #[cfg(target_os = "linux")]
            video_frame::video_frame_of,
            #[cfg(target_os = "linux")]
            video_frame::video_frame,
            clipboard::clipboard_files,
            clipboard::read_file_paths,
            set_background_color,
            loopback::loopback_listen,
            loopback::loopback_wait,
            loopback::loopback_cancel,
            downloads::save_download,
            downloads::save_files,
            keyfile::pick_key_file_to_save,
            keyfile::pick_key_file_to_open,
            shell::get_desktop_settings,
            shell::set_desktop_settings,
            shell::set_unread_count,
            links::show_notification,
            links::close_notifications,
            links::take_pending_room,
            links::take_deep_link,
            global_keys::global_key_set,
            global_keys::global_keys_permission,
            global_keys::system_shortcuts,
            keep_awake::keep_awake,
            time_format::system_uses_12_hour,
            popout::hide_call_popout,
            restart_app,
            update::update_ready,
            update::update_pending,
            update::update_state,
            update::update_mode,
            activity::set_activity_detection,
            activity::get_activity,
            activity::list_running_programs,
            activity::game_detection,
            permissions::system_permission_blocks,
            permissions::open_system_permission,
            update::check_for_update,
            update::install_update,
            screen_share::screen_capture_supported,
            screen_share::desktop_sources,
            screen_share::start_screen_capture,
            screen_share::set_screen_capture_quality,
            screen_share::open_screen_capture_settings,
            screen_share::stop_screen_capture,
            screen_share::open_share_picker,
            browser_call::browser_call_open,
            browser_call::browser_call_send,
            browser_call::browser_call_close,
            screenshare::show_screen_share_bar,
            screenshare::hide_screen_share_bar,
            screenshare::screen_share_bar_stop,
            screenshare::screen_share_bar_return,
            tray::set_app_icon,
            tray::set_tray_labels,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Mudrix");
    app.run(|_app, _event| {
        // The Dock icon brings the hidden window back
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } = _event
        {
            focus_main(_app);
        }
    });
}

#[cfg(test)]
mod navigation_tests {
    use super::is_app_url;
    use tauri::Url;

    fn url(value: &str) -> Url {
        Url::parse(value).expect("a valid test url")
    }

    #[test]
    fn the_app_origin_is_allowed() {
        if cfg!(windows) {
            assert!(is_app_url(&url("http://tauri.localhost/index.html")));
        } else {
            assert!(is_app_url(&url("tauri://localhost/index.html")));
        }
        // The Vite dev server is allowed in debug builds only.
        assert_eq!(
            is_app_url(&url("http://localhost:5190/")),
            cfg!(debug_assertions)
        );
    }

    #[test]
    fn other_origins_are_refused() {
        for value in [
            "https://example.com/",
            "http://localhost:5180/",
            "http://localhost:5191/",
            "http://tauri.localhost.evil.com/index.html",
            "http://localhost.evil.com:5190/",
            "file:///etc/passwd",
        ] {
            assert!(!is_app_url(&url(value)), "{value} must be refused");
        }
    }
}

#[cfg(test)]
mod store_location_tests {
    use super::is_store_location;

    const UUID: &str = "123e4567-e89b-42d3-a456-426614174000";

    #[test]
    fn the_web_apps_store_names_are_accepted() {
        assert!(is_store_location(&format!("mudrix-{UUID}")));
        // Accounts migrated from before the rename keep their old store names.
        assert!(is_store_location(&format!("wizardchat-{UUID}")));
    }

    #[test]
    fn dot_parent_and_paths_are_refused() {
        for location in [
            "",
            ".",
            "..",
            "../..",
            "mudrix-..",
            "mudrix-",
            "/mudrix-123e4567-e89b-42d3-a456-426614174000",
            "mudrix-123e4567-e89b-42d3-a456-426614174000/..",
            "mudrix-123e4567-e89b-42d3-a456-426614174000\\..",
            "C:\\mudrix-123e4567-e89b-42d3-a456-426614174000",
            "other-123e4567-e89b-42d3-a456-426614174000",
            "mudrix-not-a-uuid",
        ] {
            assert!(!is_store_location(location), "{location:?} must be refused");
        }
    }

    #[test]
    fn a_store_name_is_a_version_4_uuid() {
        assert!(!is_store_location(&format!(
            "mudrix-{}",
            UUID.replace("-42d3-", "-12d3-")
        )));
        assert!(!is_store_location(&format!(
            "mudrix-{}",
            UUID.replace("a456", "0456")
        )));
    }
}
