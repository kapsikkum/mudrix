//! Updates of the Flatpak build: Flatpak's portal reports when its remote has a newer commit and
//! installs it when the user asks, so the app never downloads a release itself (see `update.rs`).
//! Without the portal (or with one older than version 2) the state stays `Unavailable` and the
//! software center remains the only way to update.
//!
//! The portal looks for updates on its own schedule (every 30 minutes) and has no "check now", so
//! the user's own check reads the commit the repository publishes for this branch. That only
//! decides whether to offer the update: the portal still fetches, verifies and installs it.
//!
//! One authoritative, revisioned state (as in `update.rs`): every transition bumps the revision
//! under the same lock that changes the fields, every `flatpak-update` event and every
//! `flatpak_update_state` answer is that same snapshot, and the web UI applies only strictly
//! newer revisions. Monitor snapshots (`UpdateAvailable`), progress signals and installs all
//! funnel through the transitions below, so their arrival order cannot tear the state: a
//! progress signal only ever acknowledges an install this app started, an install is begun
//! atomically (serialized against every other click), and reaching 100% of a running operation
//! is still installing — only the portal's `Done` ends it.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::sync::Mutex;

use tauri::{Emitter, State};
use tokio::sync::mpsc;

use crate::{rt::AppHandle, update};

/// Where the Flatpak update stands, for the update button and the About page
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum FlatpakUpdate {
    /// Not a Flatpak build, or its portal can't watch for updates
    Unavailable,
    UpToDate,
    /// The remote has a newer commit; the portal can install it
    Available,
    Installing {
        /// Whole percent of all operations, absent until the portal announces them
        percent: Option<u8>,
    },
    /// The new version is deployed; it runs once the app is reopened
    Installed,
    Failed {
        message: String,
        retryable: bool,
    },
}

/// The portal's `XdpUpdateStatus`, kept apart from ashpd's type so the mapping builds on every OS
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Status {
    Running,
    Empty,
    Done,
    Failed,
}

/// The one authoritative payload, identical as the command result and as every
/// `flatpak-update` event: a revision (bumped under the same lock that mutates the state,
/// so a snapshot can never tear) and the state at that revision. The web UI applies only
/// strictly newer revisions, whatever arrived first — a fetch racing an event, a remount
/// racing an install.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatpakSnapshot {
    pub revision: u64,
    pub update: FlatpakUpdate,
}

/// The commits the portal last reported: what is running, what is deployed locally and
/// what the remote offers. Kept apart from the visible state because signals arriving
/// during an install must not change what the user sees, but do decide what `Done` means.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Commits {
    running: String,
    local: String,
    remote: String,
}

impl Commits {
    /// An empty remote commit counts as the local one (see `from_commits`).
    fn effective_remote(&self) -> &str {
        if self.remote.is_empty() {
            &self.local
        } else {
            &self.remote
        }
    }
}

/// What an `UpdateAvailable` signal means. One update through the portal reaches the remote commit
/// even when an older one is already deployed, so a newer remote always wins.
fn from_commits(running: &str, local: &str, remote: &str) -> FlatpakUpdate {
    let remote = if remote.is_empty() { local } else { remote };
    if remote != local {
        FlatpakUpdate::Available
    } else if local != running {
        // The software center already deployed it: only a reopen is missing
        FlatpakUpdate::Installed
    } else {
        FlatpakUpdate::UpToDate
    }
}

/// What a `Progress` signal means; one without a status says nothing. A running operation at 100
/// is still installing: only `Done` ends the update.
fn from_progress(
    status: Option<Status>,
    n_ops: Option<u32>,
    op: Option<u32>,
    progress: Option<u32>,
    error_message: Option<&str>,
    error: Option<&str>,
) -> Option<FlatpakUpdate> {
    Some(match status? {
        Status::Running => {
            let percent = n_ops.filter(|n_ops| *n_ops > 0).map(|n_ops| {
                let done =
                    u64::from(op.unwrap_or(0)) * 100 + u64::from(progress.unwrap_or(0).min(100));
                (done / u64::from(n_ops)).min(100) as u8
            });
            FlatpakUpdate::Installing { percent }
        }
        // ashpd's `UpdateStatus::Empty` is documented as "No update to install": the
        // portal had nothing to do for this `Update` call. It is not a cancellation
        // (the user cancelling a dialog surfaces as `Failed` or the call erroring), so
        // the honest clean state is up-to-date, with later commits signals authoritative.
        Status::Empty => FlatpakUpdate::UpToDate,
        Status::Done => FlatpakUpdate::Installed,
        Status::Failed => FlatpakUpdate::Failed {
            message: error_message
                .or(error)
                .filter(|message| !message.is_empty())
                .unwrap_or("update failed")
                .to_owned(),
            retryable: error != Some("org.freedesktop.DBus.Error.NotSupported"),
        },
    })
}

/// Everything the two portal streams and the install command share, behind one lock:
/// the visible state and its revision, the last commits the portal reported, the remote
/// commit an install in flight set out to install, and the sender that asks the monitor
/// task (the only owner of the portal monitor) to install. Every mutator returns the
/// snapshot it just created (or `None` when nothing visibly changed), so the caller can
/// publish exactly that state — revision and fields can never be observed apart.
struct Inner {
    revision: u64,
    state: FlatpakUpdate,
    commits: Option<Commits>,
    install_target: Option<String>,
    /// Remote commit the last `Done` acknowledged installing, until a fresher commits
    /// signal supersedes it. A queued `UpdateAvailable` emitted *before* that deploy
    /// (old local, remote still the just-installed commit) must not resurrect the
    /// update `Done` just installed. `None` when no install was acknowledged, when the
    /// target was never known, or once fresh commits take over — in every such case
    /// the commits signals simply stay authoritative.
    just_installed: Option<String>,
    /// The remote commit is what our own check read, which the portal hasn't confirmed
    self_checked: bool,
    /// Asks the monitor task to install; absent until the portal handed out a monitor
    install: Option<mpsc::UnboundedSender<()>>,
}

pub struct FlatpakUpdateState {
    inner: Mutex<Inner>,
}

impl Default for FlatpakUpdateState {
    fn default() -> Self {
        Self {
            inner: Mutex::new(Inner {
                revision: 0,
                state: FlatpakUpdate::Unavailable,
                commits: None,
                install_target: None,
                just_installed: None,
                self_checked: false,
                install: None,
            }),
        }
    }
}

/// The one transition: stores `new` and bumps the revision together with it, or does
/// nothing (no bump, no snapshot) when the state is already `new`. Leaving `Installing`
/// forgets the install target; caller holds the lock.
fn transition(inner: &mut Inner, new: FlatpakUpdate) -> Option<FlatpakSnapshot> {
    if inner.state == new {
        return None;
    }
    if !matches!(new, FlatpakUpdate::Installing { .. }) {
        inner.install_target = None;
    }
    inner.state = new;
    inner.revision += 1;
    Some(FlatpakSnapshot {
        revision: inner.revision,
        update: inner.state.clone(),
    })
}

impl FlatpakUpdateState {
    fn snapshot(&self) -> FlatpakSnapshot {
        let inner = self.inner.lock().unwrap();
        FlatpakSnapshot {
            revision: inner.revision,
            update: inner.state.clone(),
        }
    }

    /// Hands the install sender to the monitor task.
    fn set_sender(&self, sender: mpsc::UnboundedSender<()>) {
        self.inner.lock().unwrap().install = Some(sender);
    }

    /// The monitor is watching now. Only lifts `Unavailable`: a monitor snapshot that
    /// somehow landed first (state already `Available`…) is never overwritten back.
    fn set_ready(&self) -> Option<FlatpakSnapshot> {
        let mut inner = self.inner.lock().unwrap();
        if inner.state != FlatpakUpdate::Unavailable {
            return None;
        }
        transition(&mut inner, FlatpakUpdate::UpToDate)
    }

    /// An `UpdateAvailable` signal. The commits are always recorded — they decide what a
    /// later `Done` means — but while an install runs they never change the visible
    /// state: replaying them after the install could resurrect the very update being
    /// installed, and dropping them would lose a newer remote.
    ///
    /// The one exception to recording: a stale signal queued before the last `Done`
    /// (remote still the just-installed commit, local — and running — still older)
    /// arriving *after* `Done`. It describes the update that was just installed, not a
    /// new one, so it is dropped whole — not recorded, not applied — and `Installed`
    /// (or a post-`Done` `Available` for a newer remote) stands. Any other signal is
    /// fresh: the guard lapses and the commits are authoritative again, so a genuinely
    /// newer remote, a reflected local deploy, or a running new commit all land as
    /// `from_commits` says. With no target ever acknowledged (`just_installed` is
    /// `None`) there is nothing dependable to guard on, and every signal applies.
    fn on_commits(&self, running: &str, local: &str, remote: &str) -> Option<FlatpakSnapshot> {
        let mut inner = self.inner.lock().unwrap();
        if let Some(installed) = &inner.just_installed {
            let effective_remote = if remote.is_empty() { local } else { remote };
            if effective_remote == installed.as_str()
                && local != installed.as_str()
                && running != installed.as_str()
            {
                return None;
            }
            inner.just_installed = None;
        }
        inner.self_checked = false;
        inner.commits = Some(Commits {
            running: running.to_owned(),
            local: local.to_owned(),
            remote: remote.to_owned(),
        });
        if matches!(inner.state, FlatpakUpdate::Installing { .. }) {
            return None;
        }
        transition(&mut inner, from_commits(running, local, remote))
    }

    /// A `Progress` signal. Only an install this app started acknowledges signals:
    /// a stale or foreign `Running`/`Done`/`Failed`/`Empty` outside `Installing`
    /// changes nothing, so a reopened page (or a late signal) can never invent an
    /// install, end one that is running, or offer an unsolicited one. `Done` lands on
    /// `Installed` unless a newer remote than the install's target showed up meanwhile
    /// *and* is not already the local commit (then `Available` again); the remembered
    /// pre-install commits must not be re-derived here, or `Done` would resurrect the
    /// update that was just installed. `Empty` ("no update to install", per ashpd) ends
    /// the attempt cleanly at `UpToDate` — it is not a cancellation. Whichever way
    /// `Done` lands, the acknowledged target is remembered (`just_installed`) so a
    /// queued pre-deploy `UpdateAvailable` cannot undo it (see `on_commits`).
    fn on_progress(
        &self,
        status: Option<Status>,
        n_ops: Option<u32>,
        op: Option<u32>,
        progress: Option<u32>,
        error_message: Option<&str>,
        error: Option<&str>,
    ) -> Option<FlatpakSnapshot> {
        let candidate = from_progress(status, n_ops, op, progress, error_message, error)?;
        let mut inner = self.inner.lock().unwrap();
        if !matches!(inner.state, FlatpakUpdate::Installing { .. }) {
            return None;
        }
        let new = if candidate == FlatpakUpdate::Installed {
            // `Done`, the only status that maps here: acknowledge *this* install.
            // A newer remote only re-offers an update when it is neither the install's
            // target nor already the local commit — commits already reporting
            // local == remote mean everything the remote has is deployed.
            let newer_remote = match (&inner.commits, &inner.install_target) {
                (Some(commits), Some(target)) => {
                    let remote = commits.effective_remote();
                    remote != target.as_str() && remote != commits.local.as_str()
                }
                _ => false,
            };
            // Remember what `Done` acknowledged (if a target was ever known), so a
            // stale pre-deploy commits signal cannot resurrect it; fresh commits
            // supersede this in `on_commits`.
            inner.just_installed = inner.install_target.clone();
            if newer_remote {
                FlatpakUpdate::Available
            } else {
                FlatpakUpdate::Installed
            }
        } else if status == Some(Status::Empty) && inner.self_checked {
            // The repository has a newer commit, yet Flatpak had nothing to install: this copy
            // comes from somewhere else (a bundle, a disabled remote). Not up to date, then.
            FlatpakUpdate::Failed {
                message: "Flatpak found nothing to install".to_owned(),
                retryable: false,
            }
        } else {
            candidate
        };
        transition(&mut inner, new)
    }

    /// Whether the user's own check could tell anything new: not while an update is waiting,
    /// installing or installed, and not without a monitor to install one.
    fn can_check(&self) -> bool {
        let inner = self.inner.lock().unwrap();
        inner.install.is_some()
            && matches!(
                inner.state,
                FlatpakUpdate::UpToDate | FlatpakUpdate::Failed { .. }
            )
    }

    /// What the user's own check read from the repository. A state that moved on while the
    /// request ran wins. The check can't see what is deployed, so the portal's last word on that
    /// stands, and a commit already installed here isn't offered again by an outdated answer.
    fn on_check(&self, running: &str, remote: &str) -> Option<FlatpakSnapshot> {
        if !self.can_check() {
            return None;
        }
        let mut inner = self.inner.lock().unwrap();
        if inner.just_installed.as_deref() == Some(remote) {
            return None;
        }
        let local = match &inner.commits {
            Some(commits) if commits.running == running => commits.local.clone(),
            _ => running.to_owned(),
        };
        let new = from_commits(running, &local, remote);
        inner.self_checked = true;
        inner.commits = Some(Commits {
            running: running.to_owned(),
            local,
            remote: remote.to_owned(),
        });
        transition(&mut inner, new)
    }

    /// Begins the one install, atomically with the state change: only `Available` or a
    /// `Failed` retry may start, a second click while installing is refused, and the
    /// caller gets the sender to tell the monitor task. The install target is the remote
    /// commit currently on record, so `Done` can tell "installed" from "a newer remote
    /// appeared meanwhile". Nothing is installed here — the monitor task owns the portal.
    fn begin_install(&self) -> Result<(FlatpakSnapshot, mpsc::UnboundedSender<()>), String> {
        let mut inner = self.inner.lock().unwrap();
        match inner.state {
            FlatpakUpdate::Installing { .. } => {
                return Err("update operation in progress".to_owned());
            }
            FlatpakUpdate::Available
            | FlatpakUpdate::Failed {
                retryable: true, ..
            } => {}
            FlatpakUpdate::Failed {
                retryable: false, ..
            } => {
                return Err("Flatpak updates are not available".to_owned());
            }
            _ => return Err("no Flatpak update to install".to_owned()),
        }
        let Some(sender) = inner.install.clone() else {
            return Err("Flatpak updates are not available".to_owned());
        };
        // A new attempt supersedes the last `Done` guard: signals during this install
        // record freely, and this install's own `Done` sets the guard again.
        inner.just_installed = None;
        inner.install_target = inner
            .commits
            .as_ref()
            .map(|commits| commits.effective_remote().to_owned());
        let snapshot = transition(&mut inner, FlatpakUpdate::Installing { percent: None })
            .expect("Available/Failed always differs from Installing");
        Ok((snapshot, sender))
    }

    /// Whether the monitor task may call the portal now: still the install it was asked
    /// for (an `Empty` "no update to install", failure or other terminal signal that
    /// landed first must not be followed by an unsolicited `Update`).
    fn is_installing(&self) -> bool {
        matches!(
            self.inner.lock().unwrap().state,
            FlatpakUpdate::Installing { .. }
        )
    }

    /// The portal method call failed, but the monitor is still available for another attempt.
    fn fail_install(&self, message: &str) -> Option<FlatpakSnapshot> {
        let mut inner = self.inner.lock().unwrap();
        if !matches!(inner.state, FlatpakUpdate::Installing { .. }) {
            return None;
        }
        transition(
            &mut inner,
            FlatpakUpdate::Failed {
                message: message.to_owned(),
                retryable: true,
            },
        )
    }

    /// The signal streams ended (the session bus went away): nothing can be installed
    /// any more, so no state offering an install may outlive the monitor. `Available`
    /// and `UpToDate` (nothing deployed by us) fall back to `Unavailable` — the
    /// software-center guidance, with no dead Update button. An install under way
    /// lands on a clean `Failed` (error plus that same fallback guidance). `Installed`
    /// is preserved: only a reopen is missing. A previous failure retains its message
    /// but cannot be retried without the monitor.
    fn monitor_closed(&self, message: &str) -> Option<FlatpakSnapshot> {
        let mut inner = self.inner.lock().unwrap();
        inner.install = None;
        let new = match &inner.state {
            FlatpakUpdate::Installing { .. } => FlatpakUpdate::Failed {
                message: message.to_owned(),
                retryable: false,
            },
            FlatpakUpdate::Failed { message, .. } => FlatpakUpdate::Failed {
                message: message.clone(),
                retryable: false,
            },
            FlatpakUpdate::Installed => return None,
            FlatpakUpdate::Unavailable | FlatpakUpdate::UpToDate | FlatpakUpdate::Available => {
                FlatpakUpdate::Unavailable
            }
        };
        transition(&mut inner, new)
    }
}

/// The repository Mudrix is published in (`Url` in its flatpakref)
const REPO: &str = "https://kapsikkum.github.io/apps/flatpak/repo";

/// Which build is running, from `/.flatpak-info`
#[derive(Debug, PartialEq, Eq)]
struct Instance {
    /// `app/<id>/<arch>/<branch>`
    app_ref: String,
    commit: String,
}

fn is_commit(text: &str) -> bool {
    text.len() == 64 && text.bytes().all(|b| b.is_ascii_hexdigit())
}

fn parse_instance(info: &str) -> Option<Instance> {
    let value = |wanted_section: &str, wanted_key: &str| {
        let mut section = "";
        info.lines().find_map(|line| {
            let line = line.trim();
            if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
                section = name;
                return None;
            }
            let (key, value) = line.split_once('=')?;
            (section == wanted_section && key == wanted_key && !value.is_empty()).then_some(value)
        })
    };
    let commit = value("Instance", "app-commit").filter(|commit| is_commit(commit))?;
    Some(Instance {
        app_ref: format!(
            "app/{}/{}/{}",
            value("Application", "name")?,
            value("Instance", "arch")?,
            value("Instance", "branch")?
        ),
        commit: commit.to_owned(),
    })
}

/// The commit the repository has for this ref now
#[cfg(target_os = "linux")]
async fn remote_commit(app_ref: &str) -> Result<String, String> {
    let request = async {
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(20))
            .build()?
            .get(format!("{REPO}/refs/heads/{app_ref}"))
            .send()
            .await?
            .error_for_status()?
            .text()
            .await
    };
    let text = request.await.map_err(|error| error.to_string())?;
    let commit = text.trim();
    if !is_commit(commit) {
        return Err("the Flatpak repository sent no commit".to_owned());
    }
    Ok(commit.to_owned())
}

/// Publishes one transition the webview has not seen yet; `None` changed nothing.
fn emit(app: &AppHandle, snapshot: Option<FlatpakSnapshot>) {
    if let Some(snapshot) = snapshot {
        let _ = app.emit("flatpak-update", &snapshot);
    }
}

#[cfg(target_os = "linux")]
async fn run(app: AppHandle) -> ashpd::Result<()> {
    use ashpd::flatpak::{update_monitor::UpdateStatus, Flatpak};
    use futures_util::StreamExt;
    use tauri::Manager;

    // The proxy and the monitor live as long as the task, and the monitor is never closed:
    // closing it cancels an install that is under way.
    let proxy = Flatpak::new().await?;
    let monitor = proxy.create_update_monitor(Default::default()).await?;
    let mut available = std::pin::pin!(monitor.receive_update_available().await?);
    let mut progress = std::pin::pin!(monitor.receive_progress().await?);

    let (sender, mut install) = mpsc::unbounded_channel();
    let state = app.state::<FlatpakUpdateState>();
    state.set_sender(sender);
    // Watching, nothing known yet. Conditional on still being `Unavailable`, so a first
    // `UpdateAvailable` can never be overwritten back to up-to-date by this line running
    // after it; the signal itself is processed in the loop below, in stream order.
    emit(&app, state.set_ready());

    loop {
        tokio::select! {
            info = available.next() => {
                let Some(info) = info else { break };
                emit(&app, state.on_commits(
                    info.running_commit(),
                    info.local_commit(),
                    info.remote_commit(),
                ));
            }
            signal = progress.next() => {
                let Some(signal) = signal else { break };
                let status = signal.status().map(|status| match status {
                    UpdateStatus::Running => Status::Running,
                    UpdateStatus::Empty => Status::Empty,
                    UpdateStatus::Done => Status::Done,
                    UpdateStatus::Failed => Status::Failed,
                });
                emit(&app, state.on_progress(
                    status,
                    signal.n_ops(),
                    signal.op(),
                    signal.progress(),
                    signal.error_message(),
                    signal.error(),
                ));
            }
            Some(()) = install.recv() => {
                // The install command already began the install atomically (state is
                // `Installing`); this task only owns the portal call. Re-check, so an
                // install already ended before this runs (e.g. `Empty`: no update to
                // install) is never followed by an unsolicited `Update`.
                if state.is_installing() {
                    if let Err(error) = monitor.update(None, Default::default()).await {
                        emit(&app, state.fail_install(&error.to_string()));
                    }
                }
            }
        }
    }

    // A signal stream ended (the session bus went away): nothing can be installed any more
    emit(&app, state.monitor_closed("lost the Flatpak portal"));
    Ok(())
}

/// Watches for updates of a Flatpak build; every other build does nothing here
pub fn start(app: AppHandle) {
    if !update::is_flatpak() {
        return;
    }
    #[cfg(target_os = "linux")]
    tauri::async_runtime::spawn(async move {
        if let Err(error) = run(app).await {
            eprintln!("[flatpak-update] {error}");
        }
    });
    #[cfg(not(target_os = "linux"))]
    drop(app);
}

#[tauri::command]
pub fn flatpak_update_state(state: State<'_, FlatpakUpdateState>) -> FlatpakSnapshot {
    state.snapshot()
}

/// The user's own check. Answers with the state it leaves, which a newer event may already have
/// passed; rejects when the repository can't be read.
#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn flatpak_update_check(
    app: AppHandle,
    state: State<'_, FlatpakUpdateState>,
) -> Result<FlatpakSnapshot, String> {
    if state.can_check() {
        let info = std::fs::read_to_string("/.flatpak-info").map_err(|e| e.to_string())?;
        let instance = parse_instance(&info).ok_or("unreadable /.flatpak-info")?;
        let remote = remote_commit(&instance.app_ref).await?;
        emit(&app, state.on_check(&instance.commit, &remote));
    }
    Ok(state.snapshot())
}

#[cfg(not(target_os = "linux"))]
#[tauri::command]
pub fn flatpak_update_check(state: State<'_, FlatpakUpdateState>) -> FlatpakSnapshot {
    state.snapshot()
}

/// Begins installing the waiting update — atomically, so a second click from any surface
/// is refused instead of queued — and tells the monitor task to ask the portal. The
/// outcome arrives as revisioned `flatpak-update` events; a refusal means the snapshot
/// (`flatpak_update_state`) already says what actually stands.
#[tauri::command]
pub fn flatpak_update_install(
    app: AppHandle,
    state: State<'_, FlatpakUpdateState>,
) -> Result<(), String> {
    let (snapshot, sender) = state.begin_install()?;
    emit(&app, Some(snapshot));
    sender.send(()).map_err(|_| {
        emit(&app, state.monitor_closed("lost the Flatpak portal"));
        "Flatpak updates are not available".to_owned()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn running(
        n_ops: Option<u32>,
        op: Option<u32>,
        progress: Option<u32>,
    ) -> Option<FlatpakUpdate> {
        from_progress(Some(Status::Running), n_ops, op, progress, None, None)
    }

    #[test]
    fn equal_commits_are_up_to_date() {
        assert_eq!(from_commits("a", "a", "a"), FlatpakUpdate::UpToDate);
    }

    #[test]
    fn a_newer_remote_commit_is_an_available_update() {
        assert_eq!(from_commits("a", "a", "b"), FlatpakUpdate::Available);
        // An older deploy waiting for a reopen doesn't hide the newer remote
        assert_eq!(from_commits("a", "b", "c"), FlatpakUpdate::Available);
    }

    #[test]
    fn a_deployed_commit_that_is_not_running_only_needs_a_reopen() {
        assert_eq!(from_commits("a", "b", "b"), FlatpakUpdate::Installed);
    }

    #[test]
    fn an_empty_remote_commit_counts_as_the_local_one() {
        assert_eq!(from_commits("a", "a", ""), FlatpakUpdate::UpToDate);
        assert_eq!(from_commits("a", "b", ""), FlatpakUpdate::Installed);
    }

    #[test]
    fn progress_is_a_whole_percent_of_all_operations() {
        assert_eq!(
            running(Some(2), Some(1), Some(50)),
            Some(FlatpakUpdate::Installing { percent: Some(75) })
        );
        assert_eq!(
            running(Some(2), Some(0), Some(250)),
            Some(FlatpakUpdate::Installing { percent: Some(50) })
        );
        assert_eq!(
            running(Some(1), Some(u32::MAX), Some(u32::MAX)),
            Some(FlatpakUpdate::Installing { percent: Some(100) })
        );
    }

    #[test]
    fn a_finished_last_operation_is_still_installing() {
        assert_eq!(
            running(Some(2), Some(1), Some(100)),
            Some(FlatpakUpdate::Installing { percent: Some(100) })
        );
    }

    #[test]
    fn progress_without_operations_has_no_percent() {
        let installing = Some(FlatpakUpdate::Installing { percent: None });
        assert_eq!(running(Some(0), Some(0), Some(50)), installing);
        assert_eq!(running(None, Some(0), Some(50)), installing);
    }

    #[test]
    fn the_status_ends_the_update() {
        let ended = |status| from_progress(Some(status), Some(1), Some(0), Some(100), None, None);
        assert_eq!(ended(Status::Done), Some(FlatpakUpdate::Installed));
        assert_eq!(ended(Status::Empty), Some(FlatpakUpdate::UpToDate));
    }

    #[test]
    fn a_failure_carries_the_best_message_it_has() {
        let failed = |error_message, error| {
            from_progress(Some(Status::Failed), None, None, None, error_message, error)
        };
        let message = |message: &str| {
            Some(FlatpakUpdate::Failed {
                message: message.into(),
                retryable: true,
            })
        };
        assert_eq!(
            failed(Some("no space"), Some("org.Error")),
            message("no space")
        );
        assert_eq!(failed(None, Some("org.Error")), message("org.Error"));
        assert_eq!(failed(None, None), message("update failed"));
        assert_eq!(
            failed(
                Some("new version requires new permissions"),
                Some("org.freedesktop.DBus.Error.NotSupported")
            ),
            Some(FlatpakUpdate::Failed {
                message: "new version requires new permissions".into(),
                retryable: false,
            })
        );
    }

    #[test]
    fn progress_without_a_status_is_ignored() {
        assert_eq!(
            from_progress(None, Some(2), Some(1), Some(50), None, None),
            None
        );
    }

    fn watched() -> (FlatpakUpdateState, mpsc::UnboundedReceiver<()>) {
        let (sender, receiver) = mpsc::unbounded_channel();
        let state = FlatpakUpdateState::default();
        state.set_sender(sender);
        (state, receiver)
    }

    fn snap(state: &FlatpakUpdateState) -> FlatpakSnapshot {
        state.snapshot()
    }

    #[test]
    fn a_revision_bumps_with_each_change_and_never_on_a_repeat() {
        let (state, _rx) = watched();
        assert_eq!(snap(&state).revision, 0);
        assert_eq!(snap(&state).revision, 0, "reads do not bump");

        let ready = state.set_ready().expect("Unavailable lifts to UpToDate");
        assert_eq!(ready.revision, 1);
        assert_eq!(ready.update, FlatpakUpdate::UpToDate);
        assert!(state.set_ready().is_none(), "already watching");

        let available = state.on_commits("a", "a", "b").expect("a newer remote");
        assert_eq!(available.revision, 2);
        assert_eq!(available.update, FlatpakUpdate::Available);
        assert!(
            state.on_commits("a", "a", "b").is_none(),
            "the same commits again change nothing"
        );
        assert_eq!(snap(&state).revision, 2);
    }

    #[test]
    fn readiness_never_overwrites_the_monitors_first_snapshot() {
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        assert!(state.set_ready().is_none());
        assert_eq!(snap(&state).update, FlatpakUpdate::Available);
    }

    #[test]
    fn progress_outside_an_install_acknowledges_nothing() {
        // A stale (or foreign) Running/Done/Failed/Empty must not invent, end or
        // fail an install nobody here started — not on reopen, not ever.
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        for status in [Status::Running, Status::Done, Status::Failed, Status::Empty] {
            assert!(
                state
                    .on_progress(Some(status), Some(1), Some(0), Some(100), None, None)
                    .is_none(),
                "{status:?} outside Installing"
            );
            assert_eq!(snap(&state).update, FlatpakUpdate::Available, "{status:?}");
        }
    }

    #[test]
    fn an_install_is_begun_once_and_serialized() {
        let (state, mut rx) = watched();
        assert_eq!(
            state.begin_install().unwrap_err(),
            "no Flatpak update to install",
            "Unavailable installs nothing"
        );
        let _ = state.on_commits("a", "a", "b");
        let (_snapshot, sender) = state.begin_install().expect("Available installs");
        assert!(sender.send(()).is_ok());
        assert!(rx.try_recv().is_ok(), "the monitor task was told");
        assert_eq!(
            snap(&state).update,
            FlatpakUpdate::Installing { percent: None }
        );
        assert_eq!(
            state.begin_install().unwrap_err(),
            "update operation in progress",
            "a second click is refused, not queued"
        );
        // `Installed` (deployed, awaiting a reopen) installs nothing either.
        let _ = state.on_progress(Some(Status::Done), None, None, None, None, None);
        assert_eq!(
            state.begin_install().unwrap_err(),
            "no Flatpak update to install"
        );
    }

    #[test]
    fn an_install_without_a_monitor_changes_nothing() {
        let state = FlatpakUpdateState::default();
        let _ = state.on_commits("a", "a", "b");
        assert_eq!(
            state.begin_install().unwrap_err(),
            "Flatpak updates are not available"
        );
        assert_eq!(snap(&state).update, FlatpakUpdate::Available);
    }

    #[test]
    fn running_at_a_hundred_percent_is_still_installing() {
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        let at_hundred = state
            .on_progress(
                Some(Status::Running),
                Some(1),
                Some(0),
                Some(100),
                None,
                None,
            )
            .expect("progress of our install");
        assert_eq!(
            at_hundred.update,
            FlatpakUpdate::Installing { percent: Some(100) }
        );
    }

    #[test]
    fn done_acknowledges_the_install_and_distinguishes_a_newer_remote() {
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        // No signal arrived during the install: the remembered commits still say
        // remote "b" over local "a", but `Done` means "b" is deployed now.
        let done = state
            .on_progress(Some(Status::Done), None, None, None, None, None)
            .expect("Done ends the install");
        assert_eq!(done.update, FlatpakUpdate::Installed);

        // A newer remote appearing during the next install surfaces after `Done`.
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        assert!(
            state.on_commits("a", "a", "c").is_none(),
            "commits during an install are not visible"
        );
        assert!(matches!(
            snap(&state).update,
            FlatpakUpdate::Installing { .. }
        ));
        let done = state
            .on_progress(Some(Status::Done), None, None, None, None, None)
            .expect("Done ends the install");
        assert_eq!(
            done.update,
            FlatpakUpdate::Available,
            "remote \"c\" is still not deployed"
        );
    }

    #[test]
    fn an_empty_progress_means_no_update_to_install_and_ends_clean() {
        // ashpd documents `Empty` as "No update to install" — the portal had nothing
        // for this `Update` call; it is not a user cancellation. Not stuck installing,
        // and the next monitor snapshot (e.g. a software-center deploy) lands right.
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        let empty = state
            .on_progress(Some(Status::Empty), None, None, None, None, None)
            .expect("Empty ends our install");
        assert_eq!(empty.update, FlatpakUpdate::UpToDate);
        let deployed = state.on_commits("a", "b", "b").expect("deployed meanwhile");
        assert_eq!(deployed.update, FlatpakUpdate::Installed);
    }

    #[test]
    fn the_running_build_is_read_from_flatpak_info() {
        let commit = "e9b2637d46047a27470190c86247851c6046776ec52890984335146ae30c1210";
        let info = format!(
            "[Application]\nname=chat.mudrix.desktop\nruntime=runtime/org.gnome.Platform/x86_64/51\n\n\
             [Instance]\ninstance-id=1\nbranch=next\narch=x86_64\napp-commit={commit}\n\n\
             [Context]\nbranch=other\n"
        );
        assert_eq!(
            parse_instance(&info),
            Some(Instance {
                app_ref: "app/chat.mudrix.desktop/x86_64/next".into(),
                commit: commit.into(),
            })
        );
        assert_eq!(parse_instance(&info.replace(commit, "nonsense")), None);
        assert_eq!(parse_instance(""), None);
    }

    #[test]
    fn a_check_offers_a_newer_commit_and_leaves_a_later_state_alone() {
        let (state, _rx) = watched();
        assert!(state.on_check("a", "b").is_none(), "no monitor ready yet");
        let _ = state.set_ready();
        assert!(state.on_check("a", "a").is_none(), "still up to date");
        let found = state.on_check("a", "b").expect("a newer commit");
        assert_eq!(found.update, FlatpakUpdate::Available);
        // An outdated answer doesn't take a waiting update away, nor touch an install
        assert!(state.on_check("a", "a").is_none());
        state.begin_install().unwrap();
        assert!(state.on_check("a", "a").is_none());
        let done = state.on_progress(Some(Status::Done), None, None, None, None, None);
        assert_eq!(done.unwrap().update, FlatpakUpdate::Installed);
        assert!(state.on_check("a", "b").is_none());
    }

    #[test]
    fn a_check_keeps_what_the_portal_said_is_deployed() {
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "a");
        let _ = state.on_check("a", "b");
        assert_eq!(snap(&state).update, FlatpakUpdate::Available);
        let deployed = state.on_commits("a", "b", "b").expect("deployed elsewhere");
        assert_eq!(deployed.update, FlatpakUpdate::Installed);
    }

    #[test]
    fn nothing_to_install_after_a_check_found_an_update_is_a_failure() {
        // A bundle or a disabled remote: the repository moved on, but Flatpak won't fetch it
        let (state, _rx) = watched();
        let _ = state.set_ready();
        let _ = state.on_check("a", "b");
        state.begin_install().unwrap();
        let ended = state
            .on_progress(Some(Status::Empty), None, None, None, None, None)
            .expect("ends our install");
        assert!(matches!(
            ended.update,
            FlatpakUpdate::Failed {
                retryable: false,
                ..
            }
        ));
    }

    #[test]
    fn a_failed_install_can_be_retried_and_a_lost_portal_fails_clean() {
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        let failed = state
            .on_progress(
                Some(Status::Failed),
                None,
                None,
                None,
                Some("no space"),
                None,
            )
            .expect("failure of our install");
        assert_eq!(
            failed.update,
            FlatpakUpdate::Failed {
                message: "no space".into(),
                retryable: true,
            }
        );
        state.begin_install().expect("a failed install retries");
        let lost = state.monitor_closed("lost the Flatpak portal");
        assert_eq!(
            lost.expect("installing at stream end").update,
            FlatpakUpdate::Failed {
                message: "lost the Flatpak portal".into(),
                retryable: false,
            }
        );
        assert_eq!(
            state.begin_install().unwrap_err(),
            "Flatpak updates are not available",
            "the closed monitor takes no installs"
        );
        assert!(
            state.fail_install("late").is_none(),
            "nothing is installing"
        );
    }

    #[test]
    fn done_is_installed_when_the_latest_commits_already_say_local_equals_remote() {
        // The remote moved *and* deployed during the install: most recent commits
        // report local == remote, so `Done` must not re-offer an update.
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        assert!(
            state.on_commits("a", "c", "c").is_none(),
            "hidden while installing"
        );
        let done = state
            .on_progress(Some(Status::Done), None, None, None, None, None)
            .expect("Done ends the install");
        assert_eq!(done.update, FlatpakUpdate::Installed);
    }

    #[test]
    fn a_stale_commits_signal_after_done_cannot_resurrect_the_install() {
        // A queued `UpdateAvailable` emitted before the deploy (old local, remote
        // still the just-installed commit) lands after `Done`, when both streams
        // were ready together. It must not bring the Update button back…
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        let done = state
            .on_progress(Some(Status::Done), None, None, None, None, None)
            .expect("Done ends the install");
        assert_eq!(done.update, FlatpakUpdate::Installed);
        let revision = done.revision;
        assert!(
            state.on_commits("a", "a", "b").is_none(),
            "stale: dropped whole"
        );
        assert_eq!(snap(&state).update, FlatpakUpdate::Installed);
        assert_eq!(snap(&state).revision, revision, "no phantom transition");

        // …while fresh commits stay authoritative: a reflected deploy lapses the
        // guard (same `Installed` state, so no transition, but it is recorded)…
        assert!(
            state.on_commits("a", "b", "b").is_none(),
            "already Installed"
        );
        assert_eq!(snap(&state).update, FlatpakUpdate::Installed);
        // …and a genuinely newer remote offers its update again.
        let newer = state
            .on_commits("a", "b", "d")
            .expect("fresh commits apply");
        assert_eq!(newer.update, FlatpakUpdate::Available);
    }

    #[test]
    fn a_stale_signal_after_done_with_a_newer_remote_keeps_that_newer_update() {
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        assert!(
            state.on_commits("a", "a", "c").is_none(),
            "hidden while installing"
        );
        let done = state
            .on_progress(Some(Status::Done), None, None, None, None, None)
            .expect("Done ends the install");
        assert_eq!(
            done.update,
            FlatpakUpdate::Available,
            "remote \"c\" not deployed"
        );
        // The pre-deploy signal for the just-installed "b" arrives late: "c" stands.
        assert!(
            state.on_commits("a", "a", "b").is_none(),
            "stale: dropped whole"
        );
        assert_eq!(snap(&state).update, FlatpakUpdate::Available);
        // Fresh commits remain authoritative and can settle it.
        let settled = state
            .on_commits("a", "c", "c")
            .expect("fresh commits apply");
        assert_eq!(settled.update, FlatpakUpdate::Installed);
    }

    #[test]
    fn a_new_install_supersedes_the_done_guard() {
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        let _ = state.on_progress(Some(Status::Done), None, None, None, None, None);
        let newer = state
            .on_commits("a", "b", "d")
            .expect("fresh commits apply");
        assert_eq!(newer.update, FlatpakUpdate::Available);
        state.begin_install().expect("the newer remote installs");
        // Signals during the new install record freely again (nothing visible yet),
        // and its `Done` is judged against the new target.
        assert!(state.on_commits("a", "b", "d").is_none());
        let done = state
            .on_progress(Some(Status::Done), None, None, None, None, None)
            .expect("Done ends the install");
        assert_eq!(done.update, FlatpakUpdate::Installed);
    }

    #[test]
    fn monitor_close_with_nothing_deployed_takes_the_update_action_away() {
        // `Available` on a dead monitor would show a button that can never install.
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        assert_eq!(snap(&state).update, FlatpakUpdate::Available);
        let closed = state.monitor_closed("lost the Flatpak portal");
        assert_eq!(
            closed.expect("Available falls back").update,
            FlatpakUpdate::Unavailable
        );
        assert_eq!(
            state.begin_install().unwrap_err(),
            "no Flatpak update to install",
            "fallback only: no action offered, none possible"
        );

        // `UpToDate` likewise ends at the fallback, honestly unlocked.
        let (state, _rx) = watched();
        let _ready = state.set_ready();
        let closed = state.monitor_closed("lost the Flatpak portal");
        assert_eq!(
            closed.expect("UpToDate falls back").update,
            FlatpakUpdate::Unavailable
        );
    }

    #[test]
    fn monitor_close_preserves_installed_and_failed() {
        // Deployed, awaiting a reopen: no action was offered, none is lost.
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "b", "b");
        assert_eq!(snap(&state).update, FlatpakUpdate::Installed);
        assert!(state.monitor_closed("lost the Flatpak portal").is_none());
        assert_eq!(snap(&state).update, FlatpakUpdate::Installed);

        // A clear failure keeps its message and fallback guidance; a retry now
        // refuses instead of queueing against the dead monitor task.
        let (state, _rx) = watched();
        let _ = state.on_commits("a", "a", "b");
        state.begin_install().unwrap();
        let _ = state.on_progress(
            Some(Status::Failed),
            None,
            None,
            None,
            Some("no space"),
            None,
        );
        let closed = state.monitor_closed("lost the Flatpak portal").unwrap();
        assert_eq!(
            closed.update,
            FlatpakUpdate::Failed {
                message: "no space".into(),
                retryable: false,
            }
        );
        assert_eq!(
            state.begin_install().unwrap_err(),
            "Flatpak updates are not available"
        );
    }

    #[test]
    fn snapshots_serialise_revision_and_update() {
        let json = |snapshot: FlatpakSnapshot| serde_json::to_string(&snapshot).unwrap();
        assert_eq!(
            json(FlatpakSnapshot {
                revision: 3,
                update: FlatpakUpdate::Available,
            }),
            r#"{"revision":3,"update":{"status":"available"}}"#
        );
        assert_eq!(
            json(FlatpakSnapshot {
                revision: 4,
                update: FlatpakUpdate::Installing { percent: None },
            }),
            r#"{"revision":4,"update":{"status":"installing","percent":null}}"#
        );
    }

    #[test]
    fn states_serialise_with_a_status() {
        let json = |state: FlatpakUpdate| serde_json::to_string(&state).unwrap();
        assert_eq!(
            json(FlatpakUpdate::Unavailable),
            r#"{"status":"unavailable"}"#
        );
        assert_eq!(json(FlatpakUpdate::UpToDate), r#"{"status":"upToDate"}"#);
        assert_eq!(json(FlatpakUpdate::Available), r#"{"status":"available"}"#);
        assert_eq!(
            json(FlatpakUpdate::Installing { percent: Some(75) }),
            r#"{"status":"installing","percent":75}"#
        );
        assert_eq!(
            json(FlatpakUpdate::Installing { percent: None }),
            r#"{"status":"installing","percent":null}"#
        );
        assert_eq!(json(FlatpakUpdate::Installed), r#"{"status":"installed"}"#);
        assert_eq!(
            json(FlatpakUpdate::Failed {
                message: "no space".into(),
                retryable: true,
            }),
            r#"{"status":"failed","message":"no space","retryable":true}"#
        );
    }
}
