//! Updates from Mudrix' GitHub releases: checked
//! every 10 minutes, downloaded in the background, installed when the user clicks the update button.
//! The Linux tarball, Arch, deb and rpm packages can't install updates through the updater feed
//! (it carries no per-bundle-type Linux entries), so there the button opens the release.

use std::{sync::Mutex, time::Duration};

use tauri::{utils::config::BundleType, Emitter, Manager, State, Url};

use crate::rt::AppHandle;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_updater::{Error, Update, UpdaterExt};

/// The feed Mudrix publishes with every stable release (`latest.json`, signed with the minisign key
/// whose public half is `plugins.updater.pubkey`). GitHub's "latest" is the newest release that is
/// not a pre-release, so this feed never carries a `-next` build.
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

/// What the shell is doing right now, independently of any percent: a check runs (and may
/// be about to download), bytes are coming down (their total may be unknown), or a
/// downloaded update is installing. `None` is idle. Carried in every `update-state`
/// payload, so buttons never have to infer busyness from progress values.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Activity {
    Checking,
    Downloading,
    Installing,
}

/// The one authoritative update state, identical as the `update_state` command result
/// and as every `update-state` event payload: a monotonically increasing `revision`
/// (bumped under the same lock that mutates the fields, so a snapshot can never tear),
/// what is pending, whether an operation is in flight, and the last reported download
/// progress. The web UI applies only strictly newer revisions, whatever arrived first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateState {
    pub revision: u64,
    pub pending: PendingKind,
    pub activity: Option<Activity>,
    pub progress: Option<DownloadProgress>,
}

#[derive(Default)]
struct UpdateInner {
    revision: u64,
    pending: Option<Pending>,
    activity: Option<Activity>,
    progress: Option<DownloadProgress>,
}

fn snapshot_of(inner: &UpdateInner) -> UpdateState {
    UpdateState {
        revision: inner.revision,
        pending: pending_kind(inner.pending.as_ref()),
        activity: inner.activity,
        progress: inner.progress,
    }
}

/// All update state in one place, behind one async operation lock: a check and an install
/// (from About, the toolbar, or the background poll) can never overlap, and an install is
/// single-flight across surfaces. The lock is held for the whole operation — download,
/// install, take/restore — so a check cannot fill the slot mid-install and a failed
/// install always puts its own verified bytes back.
pub struct PendingUpdate {
    inner: Mutex<UpdateInner>,
    /// Behind an `Arc` so an operation guard can own the lock (and a clone of this
    /// state) with no borrowed lifetimes across `.await` points.
    operation: std::sync::Arc<tokio::sync::Mutex<()>>,
}

impl Default for PendingUpdate {
    fn default() -> Self {
        Self {
            inner: Mutex::default(),
            operation: std::sync::Arc::new(tokio::sync::Mutex::new(())),
        }
    }
}

impl PendingUpdate {
    fn snapshot(&self) -> UpdateState {
        snapshot_of(&self.inner.lock().unwrap())
    }

    // Every mutator bumps the revision under the same lock and returns the new state,
    // so the caller can publish exactly the state it just created — revision and fields
    // can never be observed apart, in snapshots or in events.

    fn set_activity(&self, activity: Option<Activity>) -> UpdateState {
        let mut inner = self.inner.lock().unwrap();
        inner.activity = activity;
        inner.revision += 1;
        snapshot_of(&inner)
    }

    fn set_progress(&self, progress: Option<DownloadProgress>) -> UpdateState {
        let mut inner = self.inner.lock().unwrap();
        inner.progress = progress;
        inner.revision += 1;
        snapshot_of(&inner)
    }

    /// Clears the transient operation display (activity + progress) when an operation
    /// ends, as one revisioned transition. Pending is untouched.
    fn clear_transient(&self) -> UpdateState {
        let mut inner = self.inner.lock().unwrap();
        inner.activity = None;
        inner.progress = None;
        inner.revision += 1;
        snapshot_of(&inner)
    }

    fn take_pending(&self) -> (Option<Pending>, UpdateState) {
        let mut inner = self.inner.lock().unwrap();
        let taken = inner.pending.take();
        inner.revision += 1;
        (taken, snapshot_of(&inner))
    }

    /// Stores a freshly checked pending update, replacing whatever waited (a release link
    /// a manual check has now downloaded, for instance). Caller holds the operation lock.
    fn store_pending(&self, pending: Pending) -> UpdateState {
        let mut inner = self.inner.lock().unwrap();
        inner.pending = Some(pending);
        inner.revision += 1;
        snapshot_of(&inner)
    }

    /// Puts back the pending update an install took. Never evicts an occupant: under the
    /// operation lock the slot is empty here, and if that ever stops being true the
    /// occupant that won stays rather than losing a verified installer to a queued link.
    fn restore_pending(&self, pending: Pending) -> UpdateState {
        let mut inner = self.inner.lock().unwrap();
        if inner.pending.is_none() {
            inner.pending = Some(pending);
        }
        inner.revision += 1;
        snapshot_of(&inner)
    }
}

/// The web UI treats this exact error as "another surface is already installing/checking",
/// not as a failed install (see `UPDATE_BUSY_ERROR` in updateProgress.ts).
const BUSY_ERROR: &str = "update operation in progress";

const STATE_EVENT: &str = "update-state";

/// Publishes the full revisioned state. Emitted on every transition — activity,
/// progress, pending landed/taken/restored — so all surfaces share one authoritative
/// state and a fragment can never be newer than the field it sits next to.
fn emit_state(app: &AppHandle, state: &UpdateState) {
    let _ = app.emit(STATE_EVENT, state);
}

/// The shell-wide operation lock, held across the whole check or install. Acquiring it
/// publishes the activity; dropping it (every exit path, errors included) publishes idle,
/// so no path can leave the web UI believing an operation still runs.
struct OperationGuard {
    app: AppHandle,
    state: std::sync::Arc<PendingUpdate>,
    _lock: tokio::sync::OwnedMutexGuard<()>,
}

impl OperationGuard {
    /// `None` when an operation is already running (a check, download or install from any
    /// surface): callers report that as busy instead of queueing or racing it.
    fn try_acquire(app: &AppHandle, activity: Activity) -> Option<Self> {
        let borrowed = app.state::<std::sync::Arc<PendingUpdate>>();
        let state: std::sync::Arc<PendingUpdate> = (*borrowed).clone();
        let lock = std::sync::Arc::clone(&state.operation)
            .try_lock_owned()
            .ok()?;
        let snapshot = state.set_activity(Some(activity));
        emit_state(app, &snapshot);
        Some(Self {
            app: app.clone(),
            state,
            _lock: lock,
        })
    }

    fn set_activity(&self, activity: Activity) {
        let snapshot = self.state.set_activity(Some(activity));
        emit_state(&self.app, &snapshot);
    }

    fn state(&self) -> &PendingUpdate {
        &self.state
    }
}

impl Drop for OperationGuard {
    fn drop(&mut self) {
        let snapshot = self.state.clear_transient();
        emit_state(&self.app, &snapshot);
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
pub(crate) fn is_flatpak() -> bool {
    std::path::Path::new("/.flatpak-info").exists()
}

/// Which Linux bundle types self-install: only the AppImage. The feed's Linux entry is the
/// AppImage, so a deb or rpm install would download that AppImage and the updater would reject
/// it as the wrong format — deb/rpm are Manual instead (the release page carries their packages;
/// pre-releases ship no deb at all, so no `-deb`/`-rpm` feed entries could cover both channels).
fn bundle_installable(bundle_type: Option<BundleType>) -> bool {
    matches!(bundle_type, Some(BundleType::AppImage))
}

/// CI marks the AppImage, deb and rpm binaries; the tarball and Arch package are left unmarked
fn can_install() -> bool {
    if !cfg!(target_os = "linux") || std::env::var_os("APPIMAGE").is_some() {
        return true;
    }
    bundle_installable(tauri::utils::platform::bundle_type())
}

/// How this build gets its updates, so the About page asks the right thing of the user
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum UpdateMode {
    /// The Flatpak repository: the software center or `flatpak update` installs new versions
    Flatpak,
    /// The app downloads its own bundle and installs it (Windows, macOS, AppImage)
    SelfManaged,
    /// A package manager or a manual download — the Linux tarball, Arch, deb and rpm packages,
    /// whose updater feed entries do not exist; the app only points at the release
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
    /// Another operation (a check, download or install, from any surface) is running.
    /// Distinct from `Ready`: nothing new was learned, so callers must not present this
    /// as an available update.
    Busy,
}

/// Sends the main window how far the download has come, once per whole percent (or once per MiB
/// while the server hasn't said how large the file is)
struct ProgressReporter<'a> {
    app: &'a AppHandle,
    state: &'a PendingUpdate,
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
        // One revisioned state per reported step: a snapshot racing this event replays
        // the same progress (mounting mid-download must not restart from blank).
        let snapshot = self.state.set_progress(Some(progress));
        emit_state(self.app, &snapshot);
    }
}

/// Whether the update already waiting stops this check. A downloaded installer stops every check,
/// since there is nothing left to fetch. A Linux background poll only has a release link
/// (`Pending::Download`): that must not stop the user's own check, which may download and install
/// the very same release, but it must stop another background poll from fetching it again.
fn blocks_check(pending_is_install: bool, install: bool) -> bool {
    pending_is_install || !install
}

/// Checks one feed with its own updater, so the returned update's endpoint, signature and
/// download all come from that feed.
async fn check_feed(
    app: &AppHandle,
    feed: &Url,
) -> tauri_plugin_updater::Result<Option<(semver::Version, Update)>> {
    // The builder starts from the `plugins.updater` config (pubkey, `requireSignedVersion`,
    // `allowDowngrades`); only the feed changes here, so those guards stay in force.
    let updater = app
        .updater_builder()
        .endpoints(vec![feed.clone()])?
        .build()?;
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        // The Mac build is added to a release after the others, so until then there is nothing for it
        Ok(None) | Err(Error::TargetNotFound(_) | Error::TargetsNotFound(_)) => return Ok(None),
        Err(error) => return Err(error),
    };
    let version = semver::Version::parse(&update.version)?;
    Ok(Some((version, update)))
}

/// Picks the newest update from both feeds. A feed that failed while the other found nothing
/// newer stays an error: the failed channel may hold the newer release, so the app is not
/// known to be up to date.
fn choose_update<U, E>(
    stable: Result<Option<(semver::Version, U)>, E>,
    next: Result<Option<(semver::Version, U)>, E>,
) -> Result<Option<(semver::Version, U)>, E> {
    match (stable, next) {
        (Ok(Some((stable_version, stable_update))), Ok(Some((next_version, next_update)))) => {
            if next_version > stable_version {
                Ok(Some((next_version, next_update)))
            } else {
                Ok(Some((stable_version, stable_update)))
            }
        }
        (Ok(Some(found)), _) | (_, Ok(Some(found))) => Ok(Some(found)),
        (Err(error), _) | (_, Err(error)) => Err(error),
        (Ok(None), Ok(None)) => Ok(None),
    }
}

async fn check(
    app: &AppHandle,
    stable_feed: &Url,
    next_feed: Option<&Url>,
    install: bool,
) -> tauri_plugin_updater::Result<CheckOutcome> {
    // The shell-wide operation lock: the poll, a manual check and an install never
    // overlap. Losing it is `Busy`, not `Ready` — this check learned nothing.
    let Some(operation) = OperationGuard::try_acquire(app, Activity::Checking) else {
        return Ok(CheckOutcome::Busy);
    };
    let blocked = {
        let inner = operation.state().inner.lock().unwrap();
        inner
            .pending
            .as_ref()
            .is_some_and(|pending| blocks_check(matches!(pending, Pending::Install(..)), install))
    };
    if blocked {
        return Ok(CheckOutcome::Ready);
    }
    let found = match next_feed {
        Some(next_feed) => {
            let stable = check_feed(app, stable_feed).await;
            let next = check_feed(app, next_feed).await;
            choose_update(stable, next)?
        }
        None => check_feed(app, stable_feed).await?,
    };
    let Some((_version, update)) = found else {
        return Ok(CheckOutcome::UpToDate);
    };
    let version = update.version.clone();
    let pending = if install {
        // Bytes are about to move, whatever their announced size: say so now, not at
        // the first progress chunk (and never leave it to be inferred from a percent).
        operation.set_activity(Activity::Downloading);
        let mut reporter = ProgressReporter {
            app,
            state: operation.state(),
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
                let snapshot = operation.state().set_progress(None);
                emit_state(app, &snapshot);
                return Err(error);
            }
        };
        Pending::Install(Box::new(update), bytes)
    } else {
        Pending::Download(format!("{RELEASES}/tag/v{}", update.version))
    };
    // The operation lock was held throughout, so nothing landed meanwhile: storing
    // replaces whatever waited (a Linux poll's release link, now downloaded for real).
    let snapshot = operation.state().store_pending(pending);
    emit_state(app, &snapshot);
    Ok(CheckOutcome::Available { version })
}

/// The feeds to ask: the stable one alone, or with pre-releases both it and the `next`
/// channel, whose builds `release.yml` refreshes only on pre-releases.
fn feed_urls(include_prereleases: bool) -> Option<(Url, Option<Url>)> {
    let stable = Url::parse(FEED).ok()?;
    let next = if include_prereleases {
        Some(Url::parse(NEXT_FEED).ok()?)
    } else {
        None
    };
    Some((stable, next))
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
    let (stable_feed, next_feed) = feed_urls(include_prereleases).ok_or("bad feed")?;
    check(&app, &stable_feed, next_feed.as_ref(), can_install())
        .await
        .map_err(|e| e.to_string())
}

/// The feeds one background poll asks, from the user's own pre-release setting (the native
/// shell setting the About checkbox writes): stable alone when it is off, stable and `next`
/// when it is on — read fresh on every poll, so toggling it takes effect without a restart.
fn poll_feeds(app: &AppHandle) -> Option<(Url, Option<Url>)> {
    let include_prereleases =
        crate::settings::get_if_ready(app).is_some_and(|settings| settings.include_prereleases);
    feed_urls(include_prereleases)
}

pub fn start(app: AppHandle) {
    if !has_pubkey(&app) || is_flatpak() {
        return;
    }
    // Linux keeps its downloads explicit: a background check reports a new version, and only the
    // user asking for it downloads the bundle. Windows and macOS still fetch ahead of time.
    let install = can_install() && !cfg!(target_os = "linux");
    tauri::async_runtime::spawn(async move {
        loop {
            match poll_feeds(&app) {
                Some((stable_feed, next_feed)) => {
                    if let Err(error) = check(&app, &stable_feed, next_feed.as_ref(), install).await
                    {
                        eprintln!("[update] {error}");
                    }
                }
                None => eprintln!("[update] bad feed url"),
            }
            tokio::time::sleep(INTERVAL).await;
        }
    });
}

/// Whether an installable update is downloaded and verified and only waits for the user's click.
/// A release link (`Pending::Download`) is not ready: it installs nothing.
#[tauri::command]
pub fn update_ready(pending: State<'_, std::sync::Arc<PendingUpdate>>) -> bool {
    pending.snapshot().pending == PendingKind::Install
}

/// The pending kind itself, for the web UI to reconcile after a check outcome or event race,
/// or when About is reopened after a background download finished while it was closed.
#[tauri::command]
pub fn update_pending(pending: State<'_, std::sync::Arc<PendingUpdate>>) -> PendingKind {
    pending.snapshot().pending
}

/// Pending kind plus in-flight activity, in one snapshot: the authoritative state the web
/// UI reconciles with after a check outcome, an event, or an install attempt settles.
#[tauri::command]
pub fn update_state(pending: State<'_, std::sync::Arc<PendingUpdate>>) -> UpdateState {
    pending.snapshot()
}

/// Installs the downloaded update and restarts (on Windows the installer restarts the app; deb and
/// rpm ask for the password), or opens the release page where it can't install.
///
/// The operation lock is held for the whole install (single-flight across About, the
/// toolbar and the poll: a second click gets `BUSY_ERROR`, never a second install, and no
/// check can fill the emptied slot meanwhile). The take and every restore are published,
/// and a failed install — including a failed blocking task — puts its verified bytes back
/// so the user can retry from any surface.
#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    let Some(operation) = OperationGuard::try_acquire(&app, Activity::Installing) else {
        return Err(BUSY_ERROR.into());
    };
    let state = operation.state();
    let (taken, snapshot) = state.take_pending();
    // Publish the take with its revision: every surface drops "Update now" together
    // with seeing the installing activity, in one state.
    emit_state(&app, &snapshot);
    let Some(taken) = taken else {
        return Err("no update".into());
    };
    match taken {
        Pending::Install(update, bytes) => {
            // A panic inside `install` must not lose the verified bytes with the task:
            // catch it in the closure so the captures (update + bytes) always come back
            // for the restore below. A panicked task handle beyond that cannot be
            // recovered by construction, and is the only path that returns without them.
            let joined = tauri::async_runtime::spawn_blocking(move || {
                let result = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    update.install(&bytes)
                })) {
                    Ok(result) => result.map_err(|e| e.to_string()),
                    Err(_) => Err("install panicked".into()),
                };
                (update, bytes, result)
            })
            .await;
            let (update, bytes, result) = match joined {
                Ok(done) => done,
                Err(error) => return Err(error.to_string()),
            };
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
                Err(error) => Err(restore_install(
                    &app,
                    state,
                    Pending::Install(update, bytes),
                    error,
                )),
            }
        }
        Pending::Download(url) => {
            let opened = app.opener().open_url(&url, None::<&str>);
            let snapshot = state.restore_pending(Pending::Download(url));
            emit_state(&app, &snapshot);
            opened.map_err(|e| e.to_string())
        }
    }
}

/// Puts a failed install's pending update back and publishes the restored state.
fn restore_install(
    app: &AppHandle,
    state: &PendingUpdate,
    pending: Pending,
    error: String,
) -> String {
    let snapshot = state.restore_pending(pending);
    emit_state(app, &snapshot);
    error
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
    fn only_the_appimage_bundle_self_installs_on_linux() {
        // The feed's Linux entry is the AppImage: a deb/rpm install offered "Update now"
        // would download it and fail on format, so both are Manual (release link) instead.
        assert!(bundle_installable(Some(BundleType::AppImage)));
        assert!(!bundle_installable(Some(BundleType::Deb)));
        assert!(!bundle_installable(Some(BundleType::Rpm)));
        // Unmarked binaries (tarball, Arch, a bare dev build) never self-install either.
        assert!(!bundle_installable(None));
    }

    #[test]
    fn update_modes_serialise_for_the_webview() {
        let json = |mode| serde_json::to_string(&mode).unwrap();
        assert_eq!(json(UpdateMode::Flatpak), r#""flatpak""#);
        assert_eq!(json(UpdateMode::SelfManaged), r#""selfManaged""#);
        assert_eq!(json(UpdateMode::Manual), r#""manual""#);
    }

    #[test]
    fn pre_releases_check_stable_and_next_feeds() {
        let (stable, next) = feed_urls(false).unwrap();
        assert_eq!(stable.as_str(), FEED);
        assert!(next.is_none());

        let (stable, next) = feed_urls(true).unwrap();
        assert_eq!(stable.as_str(), FEED);
        assert_eq!(next.unwrap().as_str(), NEXT_FEED);
    }

    fn version(text: &str) -> semver::Version {
        semver::Version::parse(text).unwrap()
    }

    #[test]
    fn the_newer_feed_wins_and_same_number_stable_beats_its_pre_release() {
        let picked = choose_update::<&str, &str>(
            Ok(Some((version("26.12.22"), "stable"))),
            Ok(Some((version("26.12.22-next.7"), "next"))),
        )
        .unwrap()
        .unwrap();
        assert_eq!(picked, (version("26.12.22"), "stable"));

        let picked = choose_update::<&str, &str>(
            Ok(Some((version("26.12.22-next.7"), "stable"))),
            Ok(Some((version("26.12.23-next.1"), "next"))),
        )
        .unwrap()
        .unwrap();
        assert_eq!(picked, (version("26.12.23-next.1"), "next"));

        let picked = choose_update::<&str, &str>(
            Ok(Some((version("26.12.23"), "stable"))),
            Ok(Some((version("26.12.22-next.7"), "next"))),
        )
        .unwrap()
        .unwrap();
        assert_eq!(picked, (version("26.12.23"), "stable"));
    }

    #[test]
    fn one_working_feed_is_used_when_the_other_fails() {
        let picked = choose_update::<&str, &str>(
            Err("stable down"),
            Ok(Some((version("26.12.22-next.7"), "next"))),
        )
        .unwrap()
        .unwrap();
        assert_eq!(picked, (version("26.12.22-next.7"), "next"));

        let picked = choose_update::<&str, &str>(
            Ok(Some((version("26.12.22"), "stable"))),
            Err("next down"),
        )
        .unwrap()
        .unwrap();
        assert_eq!(picked, (version("26.12.22"), "stable"));
    }

    #[test]
    fn a_failed_feed_with_nothing_newer_on_the_other_is_not_up_to_date() {
        assert_eq!(
            choose_update::<&str, &str>(Err("stable down"), Ok(None)),
            Err("stable down")
        );
        assert_eq!(
            choose_update::<&str, &str>(Ok(None), Err("next down")),
            Err("next down")
        );
    }

    #[test]
    fn both_feeds_failing_is_an_error() {
        assert_eq!(
            choose_update::<&str, &str>(Err("stable down"), Err("next down")),
            Err("stable down")
        );
    }

    #[test]
    fn both_feeds_having_nothing_newer_is_up_to_date() {
        assert_eq!(choose_update::<&str, &str>(Ok(None), Ok(None)), Ok(None));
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
    fn state_snapshots_serialise_for_the_webview() {
        let state = UpdateState {
            revision: 7,
            pending: PendingKind::Download,
            activity: Some(Activity::Downloading),
            progress: Some(DownloadProgress::new(42, Some(100))),
        };
        assert_eq!(
            serde_json::to_string(&state).unwrap(),
            r#"{"revision":7,"pending":"download","activity":"downloading","progress":{"downloaded":42,"total":100,"percent":42}}"#
        );
        let idle = UpdateState {
            revision: 0,
            pending: PendingKind::None,
            activity: None,
            progress: None,
        };
        assert_eq!(
            serde_json::to_string(&idle).unwrap(),
            r#"{"revision":0,"pending":"none","activity":null,"progress":null}"#
        );
    }

    #[test]
    fn pending_kinds_serialise_for_the_webview() {
        let json = |kind| serde_json::to_string(&kind).unwrap();
        assert_eq!(json(PendingKind::None), r#""none""#);
        assert_eq!(json(PendingKind::Download), r#""download""#);
        assert_eq!(json(PendingKind::Install), r#""install""#);
    }

    #[test]
    fn the_busy_error_is_the_shared_wire_literal() {
        // updateProgress.ts compares against this exact string to tell "another surface
        // is operating" from a failed install; keep them in lockstep there.
        assert_eq!(BUSY_ERROR, "update operation in progress");
    }

    #[tokio::test]
    async fn the_operation_lock_excludes_a_second_holder_until_released() {
        // The contract install relies on: while one operation (check or install, any
        // surface) holds the lock, every other try fails — no second install, no check
        // filling the slot mid-install — and releasing admits the next one.
        let state = PendingUpdate::default();
        let first = std::sync::Arc::clone(&state.operation).try_lock_owned();
        assert!(first.is_ok());
        assert!(std::sync::Arc::clone(&state.operation)
            .try_lock_owned()
            .is_err());
        drop(first);
        assert!(std::sync::Arc::clone(&state.operation)
            .try_lock_owned()
            .is_ok());
    }

    #[test]
    fn restore_fills_an_empty_slot_and_never_evicts_an_occupant() {
        let state = PendingUpdate::default();
        let restored = state.restore_pending(Pending::Download("https://example.invalid/a".into()));
        assert_eq!(restored.pending, PendingKind::Download);
        // A queued second pending (the old mid-install race) must not evict the restored
        // verified update a failed install put back.
        let restored = state.restore_pending(Pending::Download("https://example.invalid/b".into()));
        assert_eq!(restored.pending, PendingKind::Download);
        let inner = state.inner.lock().unwrap();
        match &inner.pending {
            Some(Pending::Download(url)) => assert!(url.ends_with("/a"), "{url}"),
            _ => panic!("the first restored pending must still be in the slot"),
        }
    }

    #[test]
    fn the_snapshot_carries_activity_without_any_percent() {
        // Unknown-size downloads have no percent; activity is how the web UI knows work
        // is in flight at all.
        let state = PendingUpdate::default();
        assert_eq!(state.snapshot().activity, None);
        state.set_activity(Some(Activity::Downloading));
        state.set_progress(Some(DownloadProgress::new(42, Some(100))));
        let snapshot = state.snapshot();
        assert_eq!(snapshot.activity, Some(Activity::Downloading));
        assert_eq!(snapshot.pending, PendingKind::None);
        assert_eq!(
            snapshot.progress,
            Some(DownloadProgress::new(42, Some(100)))
        );
        // Mounting mid-download with a release link already waiting (a Linux manual
        // check upgrading the link): the snapshot carries all three facts at once, so
        // the replay cannot present the link as clickable-idle.
        state.store_pending(Pending::Download("https://example.invalid/release".into()));
        assert_eq!(state.snapshot().pending, PendingKind::Download);
        assert_eq!(state.snapshot().activity, Some(Activity::Downloading));
        // Operation end clears activity+progress together, pending untouched.
        state.clear_transient();
        let snapshot = state.snapshot();
        assert_eq!(snapshot.activity, None);
        assert_eq!(snapshot.progress, None);
    }

    #[test]
    fn every_transition_bumps_the_revision_together_with_its_fields() {
        // The web UI applies strictly newer revisions only, from events and snapshots
        // alike: fields and revision must move together, and reads must not bump.
        let state = PendingUpdate::default();
        assert_eq!(state.snapshot().revision, 0);
        assert_eq!(state.snapshot().revision, 0, "reads do not bump");

        let after_activity = state.set_activity(Some(Activity::Downloading));
        assert_eq!(after_activity.revision, 1);
        assert_eq!(after_activity.activity, Some(Activity::Downloading));

        let after_progress = state.set_progress(Some(DownloadProgress::new(1, None)));
        assert_eq!(after_progress.revision, 2);
        assert_eq!(after_progress.activity, Some(Activity::Downloading));

        let after_store =
            state.store_pending(Pending::Download("https://example.invalid/r".into()));
        assert_eq!(after_store.revision, 3);
        assert_eq!(after_store.pending, PendingKind::Download);
        assert_eq!(after_store.activity, Some(Activity::Downloading));

        let (taken, after_take) = state.take_pending();
        assert!(taken.is_some());
        assert_eq!(after_take.revision, 4);
        assert_eq!(after_take.pending, PendingKind::None);

        let after_restore =
            state.restore_pending(Pending::Download("https://example.invalid/r".into()));
        assert_eq!(after_restore.revision, 5);
        assert_eq!(after_restore.pending, PendingKind::Download);

        let after_clear = state.clear_transient();
        assert_eq!(after_clear.revision, 6);
        assert_eq!(after_clear.activity, None);
        assert_eq!(after_clear.progress, None);
        assert_eq!(after_clear.pending, PendingKind::Download);
        assert_eq!(state.snapshot(), after_clear);
    }

    #[test]
    fn outcomes_serialise_with_a_status() {
        let json = |o: CheckOutcome| serde_json::to_string(&o).unwrap();
        assert_eq!(json(CheckOutcome::UpToDate), r#"{"status":"upToDate"}"#);
        assert_eq!(json(CheckOutcome::Ready), r#"{"status":"ready"}"#);
        assert_eq!(json(CheckOutcome::Busy), r#"{"status":"busy"}"#);
        assert_eq!(
            json(CheckOutcome::Available {
                version: "1.2.3".into()
            }),
            r#"{"status":"available","version":"1.2.3"}"#
        );
    }
}
