//! Updates from Mudrix' GitHub releases: checked
//! every 10 minutes, downloaded in the background, installed when the user clicks the update button.
//! The Linux tarball and Arch package can't install updates, so there the button opens the release.

use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};

use tauri::{utils::config::BundleType, AppHandle, Emitter, Manager, State, Url};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Update, UpdaterExt};

/// The feed Mudrix publishes with every release (`latest.json`, signed with the minisign key whose
/// public half is `plugins.updater.pubkey`). GitHub's "latest" is the newest release that is not a
/// pre-release, so `-next` builds follow it too until pre-releases get a feed of their own.
const FEED: &str = "https://github.com/kapsikkum/mudrix/releases/latest/download/latest.json";
/// Feed of the pre-release channel: the release tagged `next`, whose assets CI replaces on every `-next` build.
const NEXT_FEED: &str = "https://github.com/kapsikkum/mudrix/releases/download/next/latest.json";
const RELEASES: &str = "https://github.com/kapsikkum/mudrix/releases";
const INTERVAL: Duration = Duration::from_secs(10 * 60);

pub enum Pending {
    Install(Box<Update>, Vec<u8>),
    Download(String),
}

/// What the shell is holding for the web UI, so it can tell a downloaded-and-verified
/// installer (`install`) from a release link it can only open (`download`).
/// Only `install` may turn a button into "Update now": reaching 100% of a download
/// is not enough, and a link installs nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PendingKind {
    None,
    Download,
    Install,
}

fn pending_kind(pending: Option<&Pending>) -> PendingKind {
    match pending {
        Some(Pending::Install(..)) => PendingKind::Install,
        Some(Pending::Download(_)) => PendingKind::Download,
        None => PendingKind::None,
    }
}

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Pending>>, Arc<AtomicBool>);

/// Clears the single-flight flag when a check ends (or is dropped), so no exit path leaves
/// every later check reporting Ready forever
struct Checking(Arc<AtomicBool>);

impl Drop for Checking {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// How far the download of an update has come, for its button and the About page
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub downloaded: u64,
    /// The size the server announced, when it announced one
    pub total: Option<u64>,
    /// Whole percent of `total`, absent while that is unknown
    pub percent: Option<u8>,
}

impl DownloadProgress {
    fn new(downloaded: u64, total: Option<u64>) -> Self {
        let percent = total
            .filter(|total| *total > 0)
            .map(|total| (downloaded.saturating_mul(100) / total).min(100) as u8);
        Self {
            downloaded,
            total,
            percent,
        }
    }
}

/// Releases are signed: without the public key in `plugins.updater.pubkey` nothing can be verified
fn has_pubkey(app: &AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|updater| updater.get("pubkey"))
        .and_then(|key| key.as_str())
        .is_some_and(|key| !key.trim().is_empty())
}

/// A Flatpak build updates through the Flatpak remote; it must never download a release itself.
fn is_flatpak() -> bool {
    std::path::Path::new("/.flatpak-info").exists()
}

/// CI marks the AppImage, deb and rpm binaries; the tarball and Arch package are left unmarked
fn can_install() -> bool {
    if !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some() {
        return true;
    }
    matches!(
        tauri::utils::platform::bundle_type(),
        Some(BundleType::AppImage | BundleType::Deb | BundleType::Rpm)
    )
}

/// How this build gets its updates, so the About page asks the right thing of the user
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateMode {
    /// The Flatpak repository: the software center or `flatpak update` installs new versions
    Flatpak,
    /// The app downloads its own bundle and installs it (Windows, macOS, AppImage, deb, rpm)
    SelfManaged,
    /// A package manager or a manual download; the app only points at the release
    Manual,
}

fn mode_for(flatpak: bool, installable: bool) -> UpdateMode {
    if flatpak {
        UpdateMode::Flatpak
    } else if installable {
        UpdateMode::SelfManaged
    } else {
        UpdateMode::Manual
    }
}

fn mode() -> UpdateMode {
    mode_for(is_flatpak(), can_install())
}

/// About asks once: a Flatpak build explains that its software center updates it instead of
/// offering a button that downloads an installer.
#[tauri::command]
pub fn update_mode() -> UpdateMode {
    mode()
}

/// What a check found
#[derive(Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CheckOutcome {
    UpToDate,
    /// A newer version was found and is now downloaded (or, where updates can't install, linked)
    Available {
        version: String,
    },
    /// An update was already waiting from an earlier check
    Ready,
}

/// Sends the main window how far the download has come, once per whole percent (or once per MiB
/// while the server hasn't said how large the file is)
struct ProgressReporter<'a> {
    app: &'a AppHandle,
    downloaded: u64,
    last: Option<u32>,
}

impl ProgressReporter<'_> {
    fn report(&mut self, chunk: u64, total: Option<u64>) {
        self.downloaded += chunk;
        let progress = DownloadProgress::new(self.downloaded, total);
        let step = match progress.percent {
            Some(percent) => u32::from(percent),
            None => (self.downloaded / (1024 * 1024)) as u32,
        };
        if self.last == Some(step) {
            return;
        }
        self.last = Some(step);
        let _ = self.app.emit("update-progress", progress);
    }
}

/// Whether the update already waiting stops this check. A downloaded installer stops every check,
/// since there is nothing left to fetch. A Linux background poll only has a release link
/// (`Pending::Download`): that must not stop the user's own check, which may download and install
/// the very same release, but it must stop another background poll from fetching it again.
fn blocks_check(pending_is_install: bool, install: bool) -> bool {
    pending_is_install || !install
}

async fn check(
    app: &AppHandle,
    feed: &Url,
    install: bool,
) -> tauri_plugin_updater::Result<CheckOutcome> {
    // Single flight: the poll and a manual check must not download the same update twice
    let _checking = {
        let state = app.state::<PendingUpdate>();
        if state
            .1
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Ok(CheckOutcome::Ready);
        }
        Checking(state.1.clone())
    };
    let blocked = {
        let state = app.state::<PendingUpdate>();
        let pending = state.0.lock().unwrap();
        pending
            .as_ref()
            .is_some_and(|pending| blocks_check(matches!(pending, Pending::Install(..)), install))
    };
    if blocked {
        return Ok(CheckOutcome::Ready);
    }
    // The builder starts from the `plugins.updater` config (pubkey, `requireSignedVersion`,
    // `allowDowngrades`); only the feed changes here, so those guards stay in force.
    let updater = app
        .updater_builder()
        .endpoints(vec![feed.clone()])?
        .build()?;
    let Some(update) = updater.check().await? else {
        return Ok(CheckOutcome::UpToDate);
    };
    let version = update.version.clone();
    let pending = if install {
        let mut reporter = ProgressReporter {
            app,
            downloaded: 0,
            last: None,
        };
        let bytes = match update
            .download(|chunk, total| reporter.report(chunk as u64, total), || {})
            .await
        {
            Ok(bytes) => bytes,
            Err(error) => {
                // A download that stopped partway starts over on the next check
                let _ = app.emit("update-progress", DownloadProgress::new(0, None));
                return Err(error);
            }
        };
        Pending::Install(Box::new(update), bytes)
    } else {
        Pending::Download(format!("{RELEASES}/tag/v{}", update.version))
    };
    let kind = pending_kind(Some(&pending));
    {
        // Re-check under the lock: a pending update may have landed while this one downloaded
        let state = app.state::<PendingUpdate>();
        let mut slot = state.0.lock().unwrap();
        if slot
            .as_ref()
            .is_some_and(|pending| blocks_check(matches!(pending, Pending::Install(..)), install))
        {
            return Ok(CheckOutcome::Ready);
        }
        *slot = Some(pending);
    }
    // The payload names the kind: a release link must not read as a downloaded installer
    let _ = app.emit("update-downloaded", kind);
    Ok(CheckOutcome::Available { version })
}

/// The feed to ask: the stable one, or with pre-releases the `next` channel (which carries newer `-next` builds)
fn feed_url(include_prereleases: bool) -> Option<Url> {
    Url::parse(if include_prereleases { NEXT_FEED } else { FEED }).ok()
}

/// "Check for updates" in About: asks now instead of waiting for the next poll.
/// The shipped installers are built with `--debug` (no code-signing certificates), so a debug
/// profile must still be able to check; only a build without the minisign public key cannot.
#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    include_prereleases: bool,
) -> Result<CheckOutcome, String> {
    if !has_pubkey(&app) {
        return Err("updates are not available in this build".into());
    }
    if is_flatpak() {
        return Err("updates come from the Flatpak repository".into());
    }
    let feed = feed_url(include_prereleases).ok_or("bad feed")?;
    check(&app, &feed, can_install())
        .await
        .map_err(|e| e.to_string())
}

pub fn start(app: AppHandle) {
    if !has_pubkey(&app) || is_flatpak() {
        return;
    }
    let Ok(feed) = Url::parse(FEED) else {
        return;
    };
    // Linux keeps its downloads explicit: a background check reports a new version, and only the
    // user asking for it downloads the bundle. Windows and macOS still fetch ahead of time.
    let install = can_install() && !cfg!(target_os = "linux");
    tauri::async_runtime::spawn(async move {
        loop {
            if let Err(error) = check(&app, &feed, install).await {
                eprintln!("[update] {error}");
            }
            tokio::time::sleep(INTERVAL).await;
        }
    });
}

/// Whether an installable update is downloaded and verified and only waits for the user's click.
/// A release link (`Pending::Download`) is not ready: it installs nothing.
#[tauri::command]
pub fn update_ready(pending: State<'_, PendingUpdate>) -> bool {
    pending_kind(pending.0.lock().unwrap().as_ref()) == PendingKind::Install
}

/// The pending kind itself, for the web UI to reconcile after a check outcome or event race,
/// or when About is reopened after a background download finished while it was closed.
#[tauri::command]
pub fn update_pending(pending: State<'_, PendingUpdate>) -> PendingKind {
    pending_kind(pending.0.lock().unwrap().as_ref())
}

/// Installs the downloaded update and restarts (on Windows the installer restarts the app; deb and
/// rpm ask for the password), or opens the release page where it can't install. The lock is held
/// only to take the pending update: installing runs off the main thread, and a failed install
/// puts the update back so the user can retry it.
#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    pending: State<'_, PendingUpdate>,
) -> Result<(), String> {
    let taken = pending.0.lock().unwrap().take();
    match taken {
        Some(Pending::Install(update, bytes)) => {
            let (update, bytes, result) = tauri::async_runtime::spawn_blocking(move || {
                let result = update.install(&bytes).map_err(|e| e.to_string());
                (update, bytes, result)
            })
            .await
            .map_err(|e| e.to_string())?;
            match result {
                Ok(()) => {
                    // Reopening through Launch Services keeps the app on its pinned Dock icon
                    #[cfg(target_os = "macos")]
                    if relaunch_after_exit() {
                        app.exit(0);
                        return Ok(());
                    }
                    app.restart()
                }
                Err(error) => {
                    let mut slot = pending.0.lock().unwrap();
                    if slot.is_none() {
                        *slot = Some(Pending::Install(update, bytes));
                    }
                    Err(error)
                }
            }
        }
        Some(Pending::Download(url)) => {
            let opened = app.opener().open_url(&url, None::<&str>);
            let mut slot = pending.0.lock().unwrap();
            if slot.is_none() {
                *slot = Some(Pending::Download(url));
            }
            opened.map_err(|e| e.to_string())
        }
        None => Err("no update".into()),
    }
}

/// Opens the app bundle again once this process has exited (waiting up to 30 s), from a shell in
/// its own process group so it outlives the app. false when the app isn't running from a bundle.
#[cfg(target_os = "macos")]
fn relaunch_after_exit() -> bool {
    use std::os::unix::process::CommandExt;
    use std::path::Path;
    use std::process::{Command, Stdio};
    let Some(bundle) = std::env::current_exe().ok().and_then(|exe| {
        exe.ancestors()
            .nth(3)
            .filter(|dir| dir.extension().is_some_and(|ext| ext == "app"))
            .map(Path::to_path_buf)
    }) else {
        return false;
    };
    Command::new("/bin/sh")
        .args([
            "-c",
            r#"n=0; while kill -0 "$1" 2>/dev/null && [ $n -lt 300 ]; do n=$((n + 1)); sleep 0.1; done; exec /usr/bin/open "$2""#,
            "sh",
        ])
        .arg(std::process::id().to_string())
        .arg(bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
        .is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_flatpak_build_is_managed_by_its_remote() {
        assert_eq!(mode_for(true, true), UpdateMode::Flatpak);
        assert_eq!(mode_for(true, false), UpdateMode::Flatpak);
        assert_eq!(mode_for(false, true), UpdateMode::SelfManaged);
        assert_eq!(mode_for(false, false), UpdateMode::Manual);
    }

    #[test]
    fn update_modes_serialise_for_the_webview() {
        let json = |mode| serde_json::to_string(&mode).unwrap();
        assert_eq!(json(UpdateMode::Flatpak), r#""flatpak""#);
        assert_eq!(json(UpdateMode::SelfManaged), r#""selfManaged""#);
        assert_eq!(json(UpdateMode::Manual), r#""manual""#);
    }

    #[test]
    fn stable_and_next_feeds_differ() {
        assert_eq!(feed_url(false).unwrap().as_str(), FEED);
        assert_eq!(feed_url(true).unwrap().as_str(), NEXT_FEED);
    }

    #[test]
    fn a_downloaded_installer_stops_every_check() {
        assert!(blocks_check(true, true));
        assert!(blocks_check(true, false));
    }

    #[test]
    fn a_release_link_only_stops_another_background_check() {
        // The startup poll on Linux leaves a link; About's check still has to download it
        assert!(!blocks_check(false, true));
        assert!(blocks_check(false, false));
    }

    #[test]
    fn progress_is_a_whole_percent_of_the_announced_size() {
        let progress = DownloadProgress::new(256, Some(1024));
        assert_eq!(progress.percent, Some(25));
        assert_eq!(progress.downloaded, 256);
        assert_eq!(progress.total, Some(1024));
    }

    #[test]
    fn progress_without_a_size_has_no_percent() {
        let progress = DownloadProgress::new(4096, None);
        assert_eq!(progress.percent, None);
        // A server that announced nothing, or zero, can't be a percentage
        assert_eq!(DownloadProgress::new(1, Some(0)).percent, None);
    }

    #[test]
    fn progress_never_passes_a_hundred_percent() {
        assert_eq!(DownloadProgress::new(2048, Some(1024)).percent, Some(100));
    }

    #[test]
    fn a_release_link_is_not_an_installable_update() {
        // Builds can't construct a downloaded `Update`, but the link and empty cases are the
        // ones the web UI must not mistake for "Update now" (manual platforms, Linux polls,
        // Flatpak-adjacent states that never reach here at all).
        let link = Pending::Download("https://example.invalid/release".into());
        assert_eq!(pending_kind(Some(&link)), PendingKind::Download);
        assert_eq!(pending_kind(None), PendingKind::None);
        assert_ne!(pending_kind(Some(&link)), PendingKind::Install);
    }

    #[test]
    fn pending_kinds_serialise_for_the_webview() {
        let json = |kind| serde_json::to_string(&kind).unwrap();
        assert_eq!(json(PendingKind::None), r#""none""#);
        assert_eq!(json(PendingKind::Download), r#""download""#);
        assert_eq!(json(PendingKind::Install), r#""install""#);
    }

    #[test]
    fn outcomes_serialise_with_a_status() {
        let json = |o: CheckOutcome| serde_json::to_string(&o).unwrap();
        assert_eq!(json(CheckOutcome::UpToDate), r#"{"status":"upToDate"}"#);
        assert_eq!(json(CheckOutcome::Ready), r#"{"status":"ready"}"#);
        assert_eq!(
            json(CheckOutcome::Available {
                version: "1.2.3".into()
            }),
            r#"{"status":"available","version":"1.2.3"}"#
        );
    }
}
