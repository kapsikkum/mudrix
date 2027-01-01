//! What brings the user to a place in the app from outside: `chat.mudrix.desktop://` and `matrix:`
//! links and clicks on notifications. The target waits here until the web app takes it, so it isn't lost
//! while the app is still loading.

use std::collections::HashMap;
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, Runtime, State, Url};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_notification::NotificationExt;

const SCHEME: &str = "chat.mudrix.desktop";

#[derive(Default)]
pub struct Pending {
    room: Mutex<Option<String>>,
    link: Mutex<Option<String>>,
}

/// The routes a deep link may open. Anything else (including `/` and `/welcome/...`) stays out.
const ROUTES: [&str; 5] = ["/r/", "/dm/", "/room/", "/space/", "/settings/"];

/// Whether `path` is one route the app's router knows: a single leading slash, no `//` (which a
/// browser reads as another host), no backslashes, control characters or `.`/`..` segments, and
/// one of [`ROUTES`]' prefixes.
fn is_app_route(path: &str) -> bool {
    path.starts_with('/')
        && !path.contains("//")
        && !path.contains('\\')
        && !path.chars().any(char::is_control)
        && path
            .split('/')
            .all(|segment| segment != "." && segment != "..")
        && ROUTES.iter().any(|route| path.starts_with(route))
}

/// Percent-decodes `value` (the web app sends the friend's id percent-encoded); a malformed
/// escape or non-UTF-8 result is unsafe.
fn percent_decode(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Whether a decoded friend-request value is a safe Matrix user id: `@local:domain` with both
/// parts present and nothing (whitespace, controls, `/`, `?`, `#`, `&`, …) that could leave the
/// query or smuggle in another parameter.
fn is_safe_friend_request(value: &str) -> bool {
    let Some(user) = percent_decode(value) else {
        return false;
    };
    let Some(rest) = user.strip_prefix('@') else {
        return false;
    };
    let Some((local, domain)) = rest.split_once(':') else {
        return false;
    };
    !user.is_empty()
        && user.len() <= 255
        && !local.is_empty()
        && !domain.is_empty()
        && !user.chars().any(|c| {
            c.is_control()
                || c.is_whitespace()
                || matches!(
                    c,
                    '"' | '\'' | '<' | '>' | '\\' | '/' | '?' | '#' | '&' | '`'
                )
        })
}

/// The routes a notification may open: the deep-link routes of [`is_app_route`], plus the root
/// with a lone safe `friendRequest` query, which a friend-request notification sends so a tap
/// opens the sender's profile over Home. Deep links keep [`is_app_route`]'s stricter set.
fn is_notification_route(path: &str) -> bool {
    if is_app_route(path) {
        return true;
    }
    let Some(value) = path.strip_prefix("/?friendRequest=") else {
        return false;
    };
    !value.is_empty()
        && !value.chars().any(|c| {
            c.is_control() || c.is_whitespace() || matches!(c, '/' | '\\' | '?' | '#' | '&')
        })
        && is_safe_friend_request(value)
}

/// The app path of a link: `chat.mudrix.desktop://app/r/...` and `chat.mudrix.desktop:/r/...` open
/// `/r/...`; a link to any other route is ignored. `matrix:` links stay as they are.
fn app_path(url: &Url) -> Option<String> {
    if url.scheme() == "matrix" {
        return Some(url.to_string());
    }
    if url.scheme() != SCHEME {
        return None;
    }
    let mut path = match url.host_str() {
        Some(host) if host != "app" && !host.is_empty() => format!("/{host}{}", url.path()),
        _ => url.path().to_owned(),
    };
    if !path.starts_with('/') {
        path.insert(0, '/');
    }
    if !is_app_route(&path) {
        return None;
    }
    if let Some(query) = url.query() {
        path = format!("{path}?{query}");
    }
    if let Some(fragment) = url.fragment() {
        path = format!("{path}#{fragment}");
    }
    Some(path)
}

fn open_link<R: Runtime>(app: &AppHandle<R>, url: &Url) {
    let Some(path) = app_path(url) else {
        return;
    };
    *app.state::<Pending>().link.lock().unwrap() = Some(path);
    crate::focus_main(app);
    let _ = app.emit("deep-link", ());
}

pub(crate) fn open_room<R: Runtime>(app: &AppHandle<R>, room: String) {
    *app.state::<Pending>().room.lock().unwrap() = Some(room);
    crate::focus_main(app);
    let _ = app.emit("open-room", ());
}

pub fn setup<R: Runtime>(app: &AppHandle<R>) {
    let deep_link = app.deep_link();
    // Installers register the scheme; this also covers AppImages and development builds. Not
    // `matrix`, as this makes the app the default on every start, even when the user prefers
    // another Matrix client.
    #[cfg(any(windows, target_os = "linux"))]
    let _ = deep_link.register(SCHEME);
    let handle = app.clone();
    deep_link.on_open_url(move |event| {
        for url in event.urls() {
            open_link(&handle, &url);
        }
    });
    if let Ok(Some(urls)) = deep_link.get_current() {
        for url in urls {
            open_link(app, &url);
        }
    }

    #[cfg(target_os = "linux")]
    if in_flatpak() {
        portal::init(app);
        return;
    }

    let handle = app.clone();
    let _ = app.notification().on_action(move |performed| {
        if performed.action_id() != "tap" {
            return;
        }
        let room = performed
            .notification()
            .and_then(|n| n.extra().get("roomUrl"))
            .and_then(|url| url.as_str())
            .filter(|url| is_notification_route(url));
        match room {
            Some(room) => open_room(&handle, room.to_owned()),
            None => crate::focus_main(&handle),
        }
    });
}

/// Whether this process runs inside Flatpak (`FLATPAK_ID` is set by the sandbox).
#[cfg(target_os = "linux")]
fn in_flatpak() -> bool {
    std::env::var_os("FLATPAK_ID").is_some()
}

/// Avatar files kept for Linux notifications; older ones are deleted past this.
#[cfg(target_os = "linux")]
const AVATAR_CACHE_MAX: usize = 64;

/// The sender's avatar (PNG bytes from the web app) as a local file for freedesktop notifications,
/// named by content so repeat senders reuse the cached file.
#[cfg(target_os = "linux")]
fn write_avatar_to_dir(dir: &std::path::Path, png: &[u8]) -> Option<String> {
    if !png.starts_with(&[0x89, b'P', b'N', b'G']) {
        return None;
    }
    std::fs::create_dir_all(dir).ok()?;
    // FNV-1a over the bytes: stable across processes, unlike DefaultHasher (per-process keys),
    // whose filenames no later run would ever reuse
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in png {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let path = dir.join(format!("{hash:016x}.png"));
    if path.exists() {
        // Touch the mtime (rewriting the same bytes) so pruning by age keeps hot avatars
        let _ = std::fs::write(&path, png);
    } else {
        std::fs::write(&path, png).ok()?;
        prune_avatars(dir, AVATAR_CACHE_MAX);
    }
    Some(path.to_string_lossy().into_owned())
}

#[cfg(target_os = "linux")]
fn prune_avatars(dir: &std::path::Path, max: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<_> = entries
        .flatten()
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    if files.len() <= max {
        return;
    }
    files.sort();
    for (_, path) in &files[..files.len() - max] {
        let _ = std::fs::remove_file(path);
    }
}

#[cfg(target_os = "linux")]
fn avatar_file<R: Runtime>(app: &AppHandle<R>, png: &[u8]) -> Option<String> {
    let dir = app
        .path()
        .app_cache_dir()
        .ok()?
        .join("notification")
        .join("avatars");
    write_avatar_to_dir(&dir, png)
}

/// The themed notification icon, a file of the web app, as a file the notification server can read
#[cfg(target_os = "linux")]
fn icon_file<R: Runtime>(app: &AppHandle<R>, icon: &str) -> Option<String> {
    let name = icon
        .rsplit('/')
        .next()
        .filter(|name| name.ends_with(".svg") || name.ends_with(".png"))?;
    let path = app
        .path()
        .app_cache_dir()
        .ok()?
        .join("notification")
        .join(name);
    let asset = app.asset_resolver().get(icon.to_owned())?;
    if std::fs::read(&path).ok().as_deref() != Some(asset.bytes()) {
        std::fs::create_dir_all(path.parent()?).ok()?;
        std::fs::write(&path, asset.bytes()).ok()?;
    }
    Some(path.to_string_lossy().into_owned())
}

/// The themed notification icon bytes from the web app assets, for the Notification portal.
#[cfg(target_os = "linux")]
fn icon_bytes<R: Runtime>(app: &AppHandle<R>, icon: &str) -> Option<Vec<u8>> {
    let _ = icon
        .rsplit('/')
        .next()
        .filter(|name| name.ends_with(".svg") || name.ends_with(".png"))?;
    let asset = app.asset_resolver().get(icon.to_owned())?;
    Some(asset.bytes().to_vec())
}

#[cfg(target_os = "linux")]
mod portal {
    use std::sync::atomic::{AtomicU64, Ordering};

    use ashpd::desktop::{
        notification::{Notification, NotificationProxy},
        Icon,
    };
    use futures_util::StreamExt;
    use tauri::{AppHandle, Runtime};
    use tokio::sync::OnceCell;

    static PROXY: OnceCell<Option<NotificationProxy>> = OnceCell::const_new();
    static LISTENER: OnceCell<()> = OnceCell::const_new();
    static NEXT_UNTAGGED: AtomicU64 = AtomicU64::new(1);

    pub(super) fn notification_id(id: i32) -> String {
        format!("mudrix-{id}")
    }

    pub(super) fn next_untagged_id() -> String {
        let n = NEXT_UNTAGGED.fetch_add(1, Ordering::Relaxed);
        format!("mudrix-untagged-{n}")
    }

    async fn proxy<R: Runtime>(app: &AppHandle<R>) -> Option<&'static NotificationProxy> {
        let proxy = PROXY
            .get_or_init(|| async {
                NotificationProxy::new()
                    .await
                    .inspect_err(|e| eprintln!("no notification portal: {e}"))
                    .ok()
            })
            .await
            .as_ref()?;
        LISTENER
            .get_or_init(|| async {
                match proxy.receive_action_invoked().await {
                    Ok(mut actions) => {
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move {
                            while let Some(action) = actions.next().await {
                                if action.name() != "tap" {
                                    continue;
                                }
                                let room = action
                                    .parameter()
                                    .first()
                                    .and_then(|param| param.downcast_ref::<ashpd::wire::Str>().ok())
                                    .map(|url| url.as_str().to_owned())
                                    .filter(|url| super::is_notification_route(url));
                                match room {
                                    Some(room) => super::open_room(&app, room),
                                    None => crate::focus_main(&app),
                                }
                            }
                        });
                    }
                    Err(e) => eprintln!("notification portal actions unavailable: {e}"),
                }
            })
            .await;
        Some(proxy)
    }

    pub(super) fn init<R: Runtime>(app: &AppHandle<R>) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = proxy(&app).await;
        });
    }

    pub(super) fn show<R: Runtime>(
        app: &AppHandle<R>,
        id: String,
        title: String,
        body: String,
        icon_bytes: Option<Vec<u8>>,
        room_url: Option<String>,
    ) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let Some(proxy) = proxy(&app).await else {
                return;
            };
            let mut notification = Notification::new(&title)
                .body(body.as_str())
                .default_action("tap");
            if let Some(room_url) = room_url.as_deref() {
                notification = notification.default_action_target(room_url);
            }
            if let Some(icon) = icon_bytes.and_then(|bytes| portal_icon(bytes, proxy.version())) {
                notification = notification.icon(icon);
            }
            if let Err(e) = proxy.add_notification(&id, notification).await {
                eprintln!("notification portal: {e}");
            }
        });
    }

    pub(super) fn remove(ids: Vec<i32>) {
        tauri::async_runtime::spawn(async move {
            let Some(proxy) = PROXY.get().and_then(Option::as_ref) else {
                return;
            };
            for id in ids {
                let _ = proxy.remove_notification(&notification_id(id)).await;
            }
        });
    }

    /// Portal v2 deprecated `bytes` in favour of a sealed memfd file descriptor.
    fn portal_icon(bytes: Vec<u8>, version: u32) -> Option<Icon> {
        if version >= 2 {
            sealed_memfd(&bytes).map(Icon::FileDescriptor)
        } else {
            Some(Icon::Bytes(bytes))
        }
    }

    fn sealed_memfd(bytes: &[u8]) -> Option<std::os::fd::OwnedFd> {
        use std::io::{Seek, SeekFrom, Write};
        use std::os::fd::FromRawFd;
        // SAFETY: static NUL-terminated name and valid Linux memfd flags; negative return is
        // rejected before wrapping the descriptor in `File`.
        let fd = unsafe {
            libc::memfd_create(
                c"mudrix-notification-icon".as_ptr(),
                libc::MFD_CLOEXEC | libc::MFD_ALLOW_SEALING,
            )
        };
        if fd < 0 {
            return None;
        }
        // SAFETY: `fd` is a freshly created, uniquely owned file descriptor.
        let mut file = unsafe { std::fs::File::from_raw_fd(fd) };
        file.write_all(bytes).ok()?;
        file.seek(SeekFrom::Start(0)).ok()?;
        let seals =
            libc::F_SEAL_SEAL | libc::F_SEAL_SHRINK | libc::F_SEAL_GROW | libc::F_SEAL_WRITE;
        // SAFETY: `fd` remains open and owned by `file` during this call.
        if unsafe { libc::fcntl(fd, libc::F_ADD_SEALS, seals) } < 0 {
            return None;
        }
        Some(file.into())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn portal_ids_are_distinct_and_tagged() {
            assert_eq!(notification_id(42), "mudrix-42");
            let first = next_untagged_id();
            let second = next_untagged_id();
            assert!(first.starts_with("mudrix-untagged-"));
            assert_ne!(first, second);
        }

        #[test]
        fn sealed_memfd_preserves_bytes_and_rewinds() {
            use std::io::Read;
            let data = b"\x89PNG\r\n\x1a\nhello";
            let fd = sealed_memfd(data).expect("sealed memfd");
            let mut file = std::fs::File::from(fd);
            let mut read_back = Vec::new();
            file.read_to_end(&mut read_back).unwrap();
            assert_eq!(read_back, data);
        }
    }
}

/// The notifications shown under each tag the web app gives (one per room), by plugin id, so
/// reading the room can take them down again.
#[derive(Default)]
pub struct Shown(Mutex<ShownIds>);

#[derive(Default)]
struct ShownIds {
    next: i32,
    by_tag: HashMap<String, Vec<i32>>,
}

/// Ids kept per tag; a room nobody reads must not grow the list forever, and the server will
/// long have dropped its oldest notifications anyway.
const SHOWN_PER_TAG_MAX: usize = 32;

impl ShownIds {
    /// A fresh id for a notification shown under `tag`.
    fn record(&mut self, tag: &str) -> i32 {
        self.next = self.next.wrapping_add(1).max(1);
        let id = self.next;
        let ids = self.by_tag.entry(tag.to_owned()).or_default();
        ids.push(id);
        if ids.len() > SHOWN_PER_TAG_MAX {
            ids.remove(0);
        }
        id
    }

    fn take(&mut self, tag: &str) -> Vec<i32> {
        self.by_tag.remove(tag).unwrap_or_default()
    }
}

/// A message notification; clicking it focuses the window and opens `room_url`. `tag` groups it
/// for `close_notifications`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn show_notification(
    app: crate::rt::AppHandle,
    shown: State<'_, Shown>,
    title: String,
    body: String,
    icon: Option<String>,
    // The sender's avatar as PNG bytes; Windows and Linux show it in place of the app icon.
    avatar: Option<Vec<u8>>,
    room_url: Option<String>,
    tag: Option<String>,
) -> bool {
    // "Mute notifications" in the tray menu
    if crate::settings::get_if_ready(&app).is_some_and(|settings| settings.notifications_muted) {
        return true;
    }
    let body: String = body.chars().take(240).collect();
    let room_url = room_url.filter(|url| is_notification_route(url));
    // Windows: the plugin would label an unpackaged build "Windows PowerShell" (see `toast`)
    #[cfg(windows)]
    {
        let _ = (icon, shown, tag);
        crate::toast::show(&app, &title, &body, avatar.as_deref(), room_url).is_ok()
    }
    #[cfg(not(windows))]
    {
        #[cfg(target_os = "linux")]
        if in_flatpak() {
            let icon_bytes = avatar
                .filter(|png| png.starts_with(&[0x89, b'P', b'N', b'G']))
                .or_else(|| icon.as_deref().and_then(|icon| icon_bytes(&app, icon)));
            let id = match tag.map(|tag| shown.0.lock().unwrap().record(&tag)) {
                Some(id) => portal::notification_id(id),
                None => portal::next_untagged_id(),
            };
            portal::show(&app, id, title, body, icon_bytes, room_url);
            return true;
        }
        let id = tag.map(|tag| shown.0.lock().unwrap().record(&tag));
        show_with_plugin(&app, title, body, icon, avatar.as_deref(), room_url, id)
    }
}

/// Takes down the notifications shown with `tag`, once their room has been read.
///
/// Linux closes them through the notification server (`CloseNotification`). macOS and Windows
/// cannot: notify-rust has no way to remove a delivered notification there, and the Windows
/// toasts (see `toast`) are sent without a tag to remove them by, so they stay until dismissed.
#[tauri::command]
pub fn close_notifications(app: crate::rt::AppHandle, shown: State<'_, Shown>, tag: String) {
    let ids = shown.0.lock().unwrap().take(&tag);
    if ids.is_empty() {
        return;
    }
    #[cfg(target_os = "linux")]
    if in_flatpak() {
        portal::remove(ids);
        return;
    }
    #[cfg(not(windows))]
    {
        let _ = app.notification().remove_active(ids);
    }
    #[cfg(windows)]
    {
        let _ = app;
    }
}

#[cfg(not(windows))]
fn show_with_plugin<R: Runtime>(
    app: &AppHandle<R>,
    title: String,
    body: String,
    icon: Option<String>,
    avatar: Option<&[u8]>,
    room_url: Option<String>,
    id: Option<i32>,
) -> bool {
    let mut notification = app.notification().builder().title(title).body(body);
    // The plugin can only close a notification it knows by id; untagged ones get a random id
    if let Some(id) = id {
        notification = notification.id(id);
    }
    // macOS always shows the app icon; Linux can display the sender's avatar or the themed icon
    #[cfg(target_os = "linux")]
    if let Some(icon) = avatar
        .and_then(|png| avatar_file(app, png))
        .or_else(|| icon.and_then(|icon| icon_file(app, &icon)))
    {
        notification = notification.icon(icon);
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (icon, avatar);
    }
    if let Some(room_url) = room_url {
        notification = notification.extra("roomUrl", room_url);
    }
    notification.show().is_ok()
}

#[tauri::command]
pub fn take_pending_room(pending: State<'_, Pending>) -> Option<String> {
    pending.room.lock().unwrap().take()
}

#[tauri::command]
pub fn take_deep_link(pending: State<'_, Pending>) -> Option<String> {
    pending.link.lock().unwrap().take()
}

#[cfg(test)]
mod route_tests {
    use super::*;

    fn open(url: &str) -> Option<String> {
        app_path(&Url::parse(url).expect("a valid test url"))
    }

    #[test]
    fn known_routes_are_opened() {
        assert_eq!(
            open("chat.mudrix.desktop://app/r/!room:server?via=matrix.org#msg").as_deref(),
            Some("/r/!room:server?via=matrix.org#msg")
        );
        assert_eq!(
            open("chat.mudrix.desktop://r/!room:server").as_deref(),
            Some("/r/!room:server")
        );
        assert_eq!(
            open("chat.mudrix.desktop:/dm/@me:server").as_deref(),
            Some("/dm/@me:server")
        );
        assert_eq!(
            open("chat.mudrix.desktop://room/!room:server").as_deref(),
            Some("/room/!room:server")
        );
        assert_eq!(
            open("chat.mudrix.desktop://space/!space:server").as_deref(),
            Some("/space/!space:server")
        );
        assert_eq!(
            open("chat.mudrix.desktop://settings/appearance").as_deref(),
            Some("/settings/appearance")
        );
    }

    #[test]
    fn other_routes_and_schemes_are_dropped() {
        for url in [
            "chat.mudrix.desktop://app/",
            "chat.mudrix.desktop://app",
            "chat.mudrix.desktop://app/welcome/https://example.com",
            "chat.mudrix.desktop://app/to",
            "chat.mudrix.desktop://app/settings",
            "https://example.com/r/!room:server",
            "javascript:alert(1)",
        ] {
            assert_eq!(open(url), None, "{url} must be dropped");
        }
    }

    #[test]
    fn paths_that_leave_the_app_are_dropped() {
        for url in [
            // A second slash would be another host once pushed into the browser.
            "chat.mudrix.desktop://app//example.com/r/x",
            // The host is part of the path unless it is `app`, so this is not `/r/...`.
            "chat.mudrix.desktop://evil.com/r/x",
            "chat.mudrix.desktop://app/evil/r/x",
            "chat.mudrix.desktop://app/%2F%2Fexample.com/r/x",
            // Dot segments are resolved by the URL parser; this one leaves the allowed routes.
            "chat.mudrix.desktop://app/r/x/../../evil",
        ] {
            assert_eq!(open(url), None, "{url} must be dropped");
        }
    }

    #[test]
    fn notification_room_routes_reject_non_app_paths() {
        assert!(is_app_route("/r/!room:server"));
        assert!(is_app_route("/dm/!room:server"));
        assert!(!is_app_route("/welcome/https://evil.example"));
        assert!(!is_app_route("//evil.example/r/x"));
        assert!(!is_app_route("/r/x/../../evil"));
    }

    #[test]
    fn notification_routes_allow_friend_request_at_root() {
        // The shape the web app sends (raw and percent-encoded), plus the ordinary room routes.
        assert!(is_notification_route("/?friendRequest=@a:x"));
        assert!(is_notification_route(
            "/?friendRequest=%40alice%3Aexample.org"
        ));
        assert!(is_notification_route("/r/!room:server"));
        assert!(is_notification_route("/dm/@me:server"));
        assert!(is_notification_route(
            "/r/!room:server?thread=$event:server"
        ));
    }

    #[test]
    fn notification_routes_reject_unsafe_friend_requests() {
        for url in [
            "/?friendRequest=",
            "/?friendRequest=a:x",
            "/?friendRequest=@a",
            "/?friendRequest=@:x",
            "/?friendRequest=@a:",
            "/?friendRequest=@a:x&thread=$event:server",
            "/?friendRequest=@a:x#fragment",
            "/?friendRequest=@a:x/evil",
            "/?friendRequest=//evil.example/x",
            "/?friendRequest=@a:x%26thread%3Devil",
            "/?friendRequest=@a%20:x",
            "/?friendRequest=@a:x%2f%2fevil.example",
            "/?friendRequest=%zz",
            "/?friendRequest=@a:x?",
            "/?other=@a:x",
            "/?friendRequest=@a:x ",
            "/welcome/https://evil.example",
            "//evil.example/r/x",
            "/r/x/../../evil",
            "https://evil.example/?friendRequest=@a:x",
        ] {
            assert!(!is_notification_route(url), "{url} must be dropped");
        }
    }

    #[test]
    fn deep_links_still_reject_friend_request_at_root() {
        // Only notifications may open the root friend-request route; a deep link to it is dropped.
        assert_eq!(open("chat.mudrix.desktop://app/?friendRequest=@a:x"), None);
        assert!(!is_app_route("/?friendRequest=@a:x"));
    }

    #[test]
    fn matrix_links_pass_through_without_relaxing_app_routes() {
        for uri in [
            "matrix:u/@alice:example.org",
            "matrix:r/general:example.org",
            "matrix:roomid/!room:example.org/e/$event?via=example.org",
        ] {
            assert_eq!(open(uri).as_deref(), Some(uri));
            assert!(!is_app_route(uri));
        }
    }

    #[test]
    fn shown_notifications_are_taken_by_tag() {
        let mut shown = ShownIds::default();
        let a1 = shown.record("room:a");
        let b1 = shown.record("room:b");
        let a2 = shown.record("room:a");
        assert_ne!(a1, a2);
        assert_eq!(shown.take("room:a"), [a1, a2]);
        assert!(shown.take("room:a").is_empty());
        assert_eq!(shown.take("room:b"), [b1]);
    }

    #[test]
    fn shown_notifications_per_tag_are_bounded() {
        let mut shown = ShownIds::default();
        let ids: Vec<i32> = (0..SHOWN_PER_TAG_MAX + 5)
            .map(|_| shown.record("room:a"))
            .collect();
        assert_eq!(shown.take("room:a"), ids[5..]);
    }

    #[test]
    fn shown_ids_stay_positive_when_they_wrap() {
        let mut shown = ShownIds {
            next: i32::MAX,
            ..Default::default()
        };
        assert_eq!(shown.record("room:a"), 1);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_avatar_cache_validates_png_and_reuses_file() {
        let dir = std::env::temp_dir().join(format!("mudrix-avatar-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(write_avatar_to_dir(&dir, b"not a png"), None);
        let png = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];
        let first = write_avatar_to_dir(&dir, &png).expect("valid png written");
        let second = write_avatar_to_dir(&dir, &png).expect("repeat png reused");
        assert_eq!(first, second);
        assert_eq!(std::fs::read(&first).unwrap(), png);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
