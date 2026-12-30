#![recursion_limit = "256"]

mod activity;
#[cfg(windows)]
mod audio_session;
mod badge;
mod browser_call;
#[cfg(target_os = "linux")]
mod cef_migration;
#[cfg(target_os = "linux")]
mod cef_quiet;
mod clipboard;
mod dev;
mod downloads;
mod flatpak_update;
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
#[cfg(target_os = "linux")]
mod sandbox;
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

/// Linux app id: must match `tauri.conf.json` and the Flatpak/desktop entry
/// (Wayland pairs the surface app id with the desktop entry by name).
#[cfg(target_os = "linux")]
const APP_ID: &str = "chat.mudrix.desktop";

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
        // Only unminimize a minimized window. On native Wayland the runtime
        // implements unminimize as a CEF restore, which also leaves the
        // maximized state, so showing a restored maximized window used to
        // undo its maximize at every explicit launch. A hidden (tray) or
        // visible window must keep its maximized state here.
        if window.is_minimized().unwrap_or(false) {
            let _ = window.unminimize();
        }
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

/// Chromium command-line args for CEF on Linux (see `rt.rs` for the runtime
/// selection); non-Linux keeps Wry.
#[cfg(target_os = "linux")]
fn chromium_args() -> Vec<(String, Option<String>)> {
    // No sandbox-helper selection here: Chromium's native sandbox (user
    // namespaces) is the default, and this app never points Chromium at a
    // setuid helper or turns the sandbox off. Flatpak uses Zypak's mimic
    // strategy instead (packaging/flatpak); other layouts rely on user
    // namespaces and fail closed where they are unavailable (sandbox.rs says
    // why, and the deb's AppArmor profile allows them on Ubuntu).

    // KWin describes its outputs as gamma 2.2, and Chromium's Wayland color
    // management then converts every page color to that curve, which lifts dark
    // themes (#101010 is shown as #171717). Without it surfaces stay untagged
    // sRGB, as on XWayland and in WebKitGTK. The runtime merges this into CEF's
    // own disabled features.
    let mut features = vec!["WaylandWpColorManagerV1"];
    features.extend(cef_quiet::FEATURES);
    let mut args = vec![("--disable-features".to_owned(), Some(features.join(",")))];
    args.extend(cef_quiet::args());
    // Inside the Flatpak sandbox Chromium reaches webcams only through the
    // PipeWire camera portal (upstream `ec3651f0e`); without the feature the
    // page sees no camera at all. The portal still asks the person per use,
    // and the sandbox is untouched.
    if std::path::Path::new("/.flatpak-info").exists() {
        args.push((
            "--enable-features".into(),
            Some("WebRtcPipeWireCamera".into()),
        ));
        return args;
    }
    // QA only: packaged fault-injection drives the real frontend over CDP with the
    // port named here. Unset in every shipped configuration.
    if let Ok(port) = std::env::var("MUDRIX_CEF_REMOTE_DEBUGGING_PORT") {
        if !port.is_empty() {
            args.push(("--remote-debugging-port".into(), Some(port)));
        }
    }
    args
}

#[cfg(target_os = "linux")]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LinuxBackend {
    Wayland,
    X11,
}

/// Backend from the persisted setting + session env (pure, for tests).
///
/// Without the frameless-capable build (`wayland_frameless` cfg, set only for
/// the custom CEF pin that carries the fix): custom styles (anything but
/// System) use X11 whenever `DISPLAY` exists (XWayland counts); with no
/// `DISPLAY` they are forced onto native Wayland for that launch only
/// (saved preference untouched, drawn buttons suppressed by the page
/// marker). System prefers native Wayland when offered, unless
/// `MUDRIX_WAYLAND=0` with a `DISPLAY`. `MUDRIX_WAYLAND` never overrides a
/// custom preference.
///
/// With the frameless fix both styles use native Wayland whenever it is
/// offered; `MUDRIX_WAYLAND=0` with a `DISPLAY` still forces the X11 escape,
/// and no `WAYLAND_DISPLAY` at all falls back to X11.
#[cfg(target_os = "linux")]
fn select_backend(
    system_frame: bool,
    mudrix_wayland: Option<&str>,
    wayland_display: bool,
    display: bool,
    wayland_frameless: bool,
) -> LinuxBackend {
    if wayland_frameless {
        if mudrix_wayland == Some("0") && display {
            LinuxBackend::X11
        } else if wayland_display {
            LinuxBackend::Wayland
        } else {
            LinuxBackend::X11
        }
    } else if wayland_display && (!display || (system_frame && mudrix_wayland != Some("0"))) {
        LinuxBackend::Wayland
    } else {
        LinuxBackend::X11
    }
}

/// Whether a CEF popup may open as a native window (pure, for tests): only
/// the call popout page, only from the main window, only on the app's own
/// origins. The caller additionally excludes native Wayland, whose runtime
/// is single-window and closes popups (#478), so allowing the popup there
/// would only churn a window that dies at once.
#[cfg(target_os = "linux")]
fn popout_popup_allowed(label: &str, url: &str) -> bool {
    if label != MAIN_WINDOW {
        return false;
    }
    Url::parse(url).is_ok_and(|url| url.path() == "/desktop/call-window.html" && is_app_url(&url))
}

/// Whether the window is created with server decorations (pure, for tests).
/// A frameless-capable build honours the setting (`System` only); without
/// the fix a native Wayland window is always decorated.
#[cfg(target_os = "linux")]
fn linux_decorations(system_frame: bool, wayland: bool, wayland_frameless: bool) -> bool {
    if wayland_frameless {
        system_frame
    } else {
        system_frame || wayland
    }
}

/// The frame a native Wayland launch actually starts with (pure, for tests):
/// `custom` only when the frameless fix is in the build and the setting is
/// not System; every other native launch starts with the system frame.
#[cfg(target_os = "linux")]
fn wayland_startup_frame(system_frame: bool, wayland_frameless: bool) -> &'static str {
    if wayland_frameless && !system_frame {
        "custom"
    } else {
        "system"
    }
}

/// `desktop.json` under the same config dir Tauri uses (`$XDG_CONFIG_HOME`
/// or `$HOME/.config`, plus the identifier; dev builds have no suffix on
/// Linux, Flatpak inherits the sandbox `XDG_CONFIG_HOME`).
#[cfg(target_os = "linux")]
fn desktop_config_path() -> Option<std::path::PathBuf> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(|h| std::path::PathBuf::from(h).join(".config"))
        })?;
    Some(base.join(APP_ID).join("desktop.json"))
}

#[cfg(target_os = "linux")]
fn persisted_system_frame() -> bool {
    desktop_config_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<settings::DesktopSettings>(&s).ok())
        .is_some_and(|s| matches!(s.window_controls, settings::WindowControls::System))
}

/// CEF passes its selected Ozone platform to helpers. Never let a later
/// settings change switch GTK to a different backend in this process.
#[cfg(target_os = "linux")]
fn chosen_backend() -> LinuxBackend {
    use std::sync::OnceLock;
    static CACHE: OnceLock<LinuxBackend> = OnceLock::new();
    *CACHE.get_or_init(|| {
        if std::env::args().any(|arg| arg.starts_with("--type=")) {
            for arg in std::env::args() {
                match arg.as_str() {
                    "--ozone-platform=wayland" => return LinuxBackend::Wayland,
                    "--ozone-platform=x11" => return LinuxBackend::X11,
                    _ => {}
                }
            }
        }
        let present = |name: &str| std::env::var_os(name).is_some_and(|v| !v.is_empty());
        select_backend(
            persisted_system_frame(),
            std::env::var("MUDRIX_WAYLAND").ok().as_deref(),
            present("WAYLAND_DISPLAY"),
            present("DISPLAY"),
            cfg!(wayland_frameless),
        )
    })
}

#[cfg(target_os = "linux")]
fn wayland_window() -> bool {
    chosen_backend() == LinuxBackend::Wayland
}

#[cfg(target_os = "linux")]
fn start_cef() -> bool {
    use tauri_runtime_cef::{CefConfig, LinuxWindowing};
    let wayland = wayland_window();
    let is_helper = std::env::args().any(|arg| arg.starts_with("--type="));
    tauri_runtime_cef::configure(CefConfig {
        identifier: APP_ID.into(),
        // Own profile namespace: never the WebKitGTK profile. Path choice only —
        // this runs before the single-instance hand-over, so it must not mutate
        // anything: a populated legacy cache profile stays authoritative and
        // untouched (another instance may hold it), fresh profiles start under
        // persistent XDG data (see cef_migration::resolve_cef_path). Debug builds
        // resolve to dev/cef instead and never read the release profiles (see
        // cef_migration::cef_profile_path), mirroring store_dir. Helper
        // processes compute the identical path. The account registry itself is
        // imported separately by cef_migration, once.
        cache_path: cef_migration::cef_cache_path(),
        // No custom media scheme: Mudrix serves timeline media over its loopback HTTP
        // server (media_server.rs), which Chromium plays as-is.
        custom_schemes: ["tauri", "ipc", "asset"].map(String::from).into(),
        deep_link_schemes: vec![APP_ID.into()],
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
    // Popups are denied except the call popout page, and only off native
    // Wayland (single-window runtime, see `popout_popup_allowed`). The
    // cef-popup-schemes runtime patch registers the app schemes for the
    // popup browser, whose id the per-browser registry would otherwise
    // miss; without it the popup page would not load (#476).
    let allow_native_popup = !wayland;
    tauri_runtime_cef::set_popup_policy(move |request| {
        allow_native_popup && popout_popup_allowed(request.webview_label, request.url)
    });
    tauri_runtime_cef::set_permission_policy(|request, responder| {
        use tauri_runtime_cef::DenyReason;
        let local = request
            .origin
            .as_ref()
            .is_some_and(|origin| origin.is_app_local());
        if request.webview_label != "main" || !local || request.is_main_frame == Some(false) {
            return responder.deny(DenyReason::InvalidOrigin);
        }
        // The shell is a backstop. The app still prompts for media/location,
        // and Chromium and the OS keep their source pickers and device checks.
        let verdicts = request
            .kinds
            .iter()
            .map(|kind| permissions::answer_cef(*kind))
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
    if !start_cef() || (!dev::IS_DEV && hand_over_to_running_app()) {
        return;
    }
    #[cfg(target_os = "linux")]
    if let Some(blocked) = sandbox::blocked() {
        sandbox::explain(blocked);
        std::process::exit(1);
    }
    #[cfg(target_os = "linux")]
    cef_quiet::prepare_profiles();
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
        .manage(flatpak_update::FlatpakUpdateState::default())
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
        // A finished main-page load logs `mudrix::web` (see `logs::on_page_load`): the
        // marker the sandbox job greps for, in every profile's stderr and log file.
        .on_page_load(logs::on_page_load)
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
                // Without the frameless fix CEF on Wayland always requests server
                // decorations, so a native launch gets the system frame there; with
                // it the setting decides at creation. The markers (init script,
                // before page code) tell the page which frame the window started
                // with, since a native frame never changes until restart.
                #[cfg(all(not(target_os = "macos"), not(target_os = "linux")))]
                let window = window.decorations(loaded.window_controls.native_frame());
                #[cfg(target_os = "linux")]
                let window = window.decorations(linux_decorations(
                    loaded.window_controls.native_frame(),
                    wayland_window(),
                    cfg!(wayland_frameless),
                ));
                #[cfg(target_os = "linux")]
                let window = if wayland_window() {
                    let frame = wayland_startup_frame(
                        loaded.window_controls.native_frame(),
                        cfg!(wayland_frameless),
                    );
                    window.initialization_script(format!(
                        "window.__MUDRIX_WAYLAND__ = true; window.__MUDRIX_WAYLAND_FRAME__ = {frame:?};"
                    ))
                } else {
                    window
                };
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
                // No CEF equivalents are installed for the old WebKitGTK hooks:
                // Chromium needs no WebRTC/fullscreen enablement, and the pinned
                // runtime's render-process-terminated handler is wired only on
                // macOS/iOS, so a renderer recovery hook cannot be attached on
                // Linux yet. Dead `cfg(any())` copies were removed with it.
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
            flatpak_update::start(app.handle().clone());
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
            flatpak_update::flatpak_update_state,
            flatpak_update::flatpak_update_install,
            flatpak_update::flatpak_update_check,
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

#[cfg(all(test, target_os = "linux"))]
mod backend_selection_tests {
    use super::{
        linux_decorations, popout_popup_allowed, select_backend, wayland_startup_frame,
        LinuxBackend,
    };

    #[test]
    fn custom_styles_use_x11_whenever_a_display_exists() {
        // X11 session, Wayland+XWayland, and Flatpak (unconditional x11
        // socket) all carry DISPLAY: custom never goes native there.
        assert_eq!(
            select_backend(false, None, false, true, false),
            LinuxBackend::X11
        );
        assert_eq!(
            select_backend(false, None, true, true, false),
            LinuxBackend::X11
        );
    }

    #[test]
    fn custom_on_pure_wayland_is_forced_native_for_that_launch_only() {
        assert_eq!(
            select_backend(false, None, true, false, false),
            LinuxBackend::Wayland
        );
        // No display server at all: X11 attempt (nothing can connect).
        assert_eq!(
            select_backend(false, None, false, false, false),
            LinuxBackend::X11
        );
    }

    #[test]
    fn mudrix_wayland_never_overrides_a_custom_preference() {
        assert_eq!(
            select_backend(false, Some("1"), true, true, false),
            LinuxBackend::X11
        );
        assert_eq!(
            select_backend(false, Some("1"), true, false, false),
            LinuxBackend::Wayland
        );
        assert_eq!(
            select_backend(false, Some("0"), true, true, false),
            LinuxBackend::X11
        );
    }

    #[test]
    fn system_prefers_native_wayland_when_offered() {
        assert_eq!(
            select_backend(true, None, true, true, false),
            LinuxBackend::Wayland
        );
        assert_eq!(
            select_backend(true, None, true, false, false),
            LinuxBackend::Wayland
        );
        assert_eq!(
            select_backend(true, None, false, true, false),
            LinuxBackend::X11
        );
        assert_eq!(
            select_backend(true, Some("1"), false, true, false),
            LinuxBackend::X11
        );
    }

    #[test]
    fn mudrix_wayland_0_moves_system_to_x11_only_where_a_display_exists() {
        assert_eq!(
            select_backend(true, Some("0"), true, true, false),
            LinuxBackend::X11
        );
        assert_eq!(
            select_backend(true, Some("0"), true, false, false),
            LinuxBackend::Wayland
        );
        assert_eq!(
            select_backend(true, Some("0"), false, true, false),
            LinuxBackend::X11
        );
    }

    #[test]
    fn unknown_values_are_unset() {
        assert_eq!(
            select_backend(true, Some("yes"), true, false, false),
            LinuxBackend::Wayland
        );
        assert_eq!(
            select_backend(false, Some(""), true, true, false),
            LinuxBackend::X11
        );
        assert_eq!(
            select_backend(true, Some("true"), false, true, false),
            LinuxBackend::X11
        );
    }

    #[test]
    fn frameless_builds_use_native_wayland_for_both_styles_when_offered() {
        // Custom with a DISPLAY (XWayland available) no longer escapes to X11.
        assert_eq!(
            select_backend(false, None, true, true, true),
            LinuxBackend::Wayland
        );
        assert_eq!(
            select_backend(false, None, true, false, true),
            LinuxBackend::Wayland
        );
        assert_eq!(
            select_backend(true, None, true, true, true),
            LinuxBackend::Wayland
        );
        assert_eq!(
            select_backend(true, Some("1"), true, false, true),
            LinuxBackend::Wayland
        );
    }

    #[test]
    fn frameless_builds_keep_the_x11_escape_and_fallback() {
        // MUDRIX_WAYLAND=0 with a DISPLAY forces X11 for either style.
        assert_eq!(
            select_backend(false, Some("0"), true, true, true),
            LinuxBackend::X11
        );
        assert_eq!(
            select_backend(true, Some("0"), true, true, true),
            LinuxBackend::X11
        );
        // No DISPLAY to escape to: native Wayland is the only launch that works.
        assert_eq!(
            select_backend(false, Some("0"), true, false, true),
            LinuxBackend::Wayland
        );
        // No Wayland offered at all: X11 attempt for either style.
        assert_eq!(
            select_backend(false, None, false, true, true),
            LinuxBackend::X11
        );
        assert_eq!(
            select_backend(true, None, false, false, true),
            LinuxBackend::X11
        );
    }

    #[test]
    fn decorations_follow_the_fix_and_the_setting() {
        // Frameless-capable: System keeps decorations, custom styles do not,
        // on either backend.
        assert!(linux_decorations(true, true, true));
        assert!(!linux_decorations(false, true, true));
        assert!(linux_decorations(true, false, true));
        assert!(!linux_decorations(false, false, true));
        // Without the fix a native Wayland launch is always decorated;
        // X11 still follows the setting live.
        assert!(linux_decorations(false, true, false));
        assert!(linux_decorations(true, true, false));
        assert!(!linux_decorations(false, false, false));
    }

    #[test]
    fn only_the_call_popout_page_from_the_main_window_may_popup() {
        assert!(popout_popup_allowed(
            "main",
            "tauri://localhost/desktop/call-window.html"
        ));
        // The Vite dev origin counts only in debug builds (see is_app_url).
        assert_eq!(
            popout_popup_allowed("main", "http://localhost:5190/desktop/call-window.html"),
            cfg!(debug_assertions)
        );
        for (label, url) in [
            // Another webview asking is not the call popout.
            ("share-picker", "tauri://localhost/desktop/call-window.html"),
            // The right path on a foreign origin is not our page.
            ("main", "https://example.com/desktop/call-window.html"),
            ("main", "http://localhost:5180/desktop/call-window.html"),
            (
                "main",
                "http://tauri.localhost.evil.com/desktop/call-window.html",
            ),
            // App origin, wrong page.
            ("main", "tauri://localhost/desktop/screenshare-bar.html"),
            ("main", "tauri://localhost/desktop/call-window.html/extra"),
            ("main", "tauri://localhost/"),
            ("main", "about:blank"),
            ("main", "not a url"),
            ("main", ""),
        ] {
            assert!(
                !popout_popup_allowed(label, url),
                "{label} {url:?} must be refused"
            );
        }
    }

    #[test]
    fn startup_frame_is_custom_only_for_frameless_custom_launches() {
        assert_eq!(wayland_startup_frame(false, true), "custom");
        assert_eq!(wayland_startup_frame(true, true), "system");
        assert_eq!(wayland_startup_frame(false, false), "system");
        assert_eq!(wayland_startup_frame(true, false), "system");
    }
}

#[cfg(all(test, target_os = "linux"))]
mod app_id_pairing_tests {
    use super::APP_ID;

    /// Tauri identifier, CEF app id, Flatpak manifest, desktop entry and
    /// metainfo must all name the same app (Wayland pairs by name).
    #[test]
    fn the_tauri_flatpak_and_desktop_entry_ids_agree() {
        let tauri_conf = include_str!("../tauri.conf.json");
        assert!(
            tauri_conf.contains(&format!(r#""identifier": "{APP_ID}""#)),
            "tauri.conf.json identifier must be {APP_ID}"
        );

        let manifest = include_str!("../../../../packaging/flatpak/chat.mudrix.desktop-cef.yml");
        assert!(
            manifest.contains(&format!("app-id: {APP_ID}")),
            "Flatpak app-id must be {APP_ID}"
        );

        let desktop_entry =
            include_str!("../../../../packaging/flatpak/chat.mudrix.desktop.desktop");
        assert!(
            desktop_entry.contains(&format!("Exec={APP_ID} ")),
            "Flatpak Exec must run the {APP_ID} wrapper"
        );
        assert!(
            desktop_entry.contains(&format!("Icon={APP_ID}")),
            "Flatpak Icon must be {APP_ID}"
        );

        let metainfo =
            include_str!("../../../../packaging/flatpak/chat.mudrix.desktop.metainfo.xml");
        assert!(
            metainfo.contains(&format!("<id>{APP_ID}</id>")),
            "metainfo id must be {APP_ID}"
        );
        assert!(
            metainfo.contains(&format!("{APP_ID}.desktop")),
            "metainfo launchable must be {APP_ID}.desktop"
        );
    }
}
