//! Updates of the Flatpak build: Flatpak's portal reports when its remote has a newer commit and
//! installs it when the user asks, so the app never downloads a release itself (see `update.rs`).
//! Without the portal (or with one older than version 2) the state stays `Unavailable` and the
//! software center remains the only way to update.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::mpsc;

use crate::update;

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
        Status::Empty => FlatpakUpdate::UpToDate,
        Status::Done => FlatpakUpdate::Installed,
        Status::Failed => FlatpakUpdate::Failed {
            message: error_message
                .or(error)
                .filter(|message| !message.is_empty())
                .unwrap_or("update failed")
                .to_owned(),
        },
    })
}

pub struct FlatpakUpdateState {
    state: Mutex<FlatpakUpdate>,
    /// Asks the monitor task to install; absent until the portal handed out a monitor
    install: Mutex<Option<mpsc::UnboundedSender<()>>>,
}

impl Default for FlatpakUpdateState {
    fn default() -> Self {
        Self {
            state: Mutex::new(FlatpakUpdate::Unavailable),
            install: Mutex::new(None),
        }
    }
}

fn current(app: &AppHandle) -> FlatpakUpdate {
    app.state::<FlatpakUpdateState>()
        .state
        .lock()
        .unwrap()
        .clone()
}

/// Stores the state and tells the webview, but only when it changed
fn set(app: &AppHandle, new: FlatpakUpdate) {
    {
        let state = app.state::<FlatpakUpdateState>();
        let mut state = state.state.lock().unwrap();
        if *state == new {
            return;
        }
        *state = new.clone();
    }
    let _ = app.emit("flatpak-update", &new);
}

#[cfg(target_os = "linux")]
async fn run(app: AppHandle) -> ashpd::Result<()> {
    use ashpd::flatpak::{update_monitor::UpdateStatus, Flatpak};
    use futures_util::StreamExt;

    // The proxy and the monitor live as long as the task, and the monitor is never closed:
    // closing it cancels an install that is under way.
    let proxy = Flatpak::new().await?;
    let monitor = proxy.create_update_monitor(Default::default()).await?;
    let mut available = std::pin::pin!(monitor.receive_update_available().await?);
    let mut progress = std::pin::pin!(monitor.receive_progress().await?);

    let (sender, mut install) = mpsc::unbounded_channel();
    set(&app, FlatpakUpdate::UpToDate);
    *app.state::<FlatpakUpdateState>().install.lock().unwrap() = Some(sender);

    loop {
        tokio::select! {
            info = available.next() => {
                let Some(info) = info else { break };
                if !matches!(current(&app), FlatpakUpdate::Installing { .. }) {
                    set(&app, from_commits(
                        info.running_commit(),
                        info.local_commit(),
                        info.remote_commit(),
                    ));
                }
            }
            signal = progress.next() => {
                let Some(signal) = signal else { break };
                let status = signal.status().map(|status| match status {
                    UpdateStatus::Running => Status::Running,
                    UpdateStatus::Empty => Status::Empty,
                    UpdateStatus::Done => Status::Done,
                    UpdateStatus::Failed => Status::Failed,
                });
                if let Some(state) = from_progress(
                    status,
                    signal.n_ops(),
                    signal.op(),
                    signal.progress(),
                    signal.error_message(),
                    signal.error(),
                ) {
                    set(&app, state);
                }
            }
            Some(()) = install.recv() => {
                // Only the user asking installs, and only when there is something to install
                if matches!(current(&app), FlatpakUpdate::Available | FlatpakUpdate::Failed { .. }) {
                    set(&app, FlatpakUpdate::Installing { percent: None });
                    if let Err(error) = monitor.update(None, Default::default()).await {
                        set(&app, FlatpakUpdate::Failed { message: error.to_string() });
                    }
                }
            }
        }
    }

    // A signal stream ended (the session bus went away): nothing can be installed any more
    *app.state::<FlatpakUpdateState>().install.lock().unwrap() = None;
    if matches!(current(&app), FlatpakUpdate::Installing { .. }) {
        set(
            &app,
            FlatpakUpdate::Failed {
                message: "lost the Flatpak portal".into(),
            },
        );
    }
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
pub fn flatpak_update_state(state: State<'_, FlatpakUpdateState>) -> FlatpakUpdate {
    state.state.lock().unwrap().clone()
}

/// Asks the portal to install the update; the outcome arrives as `flatpak-update` events
#[tauri::command]
pub fn flatpak_update_install(state: State<'_, FlatpakUpdateState>) -> Result<(), String> {
    state
        .install
        .lock()
        .unwrap()
        .as_ref()
        .and_then(|install| install.send(()).ok())
        .ok_or_else(|| "Flatpak updates are not available".to_owned())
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
            })
        };
        assert_eq!(
            failed(Some("no space"), Some("org.Error")),
            message("no space")
        );
        assert_eq!(failed(None, Some("org.Error")), message("org.Error"));
        assert_eq!(failed(None, None), message("update failed"));
    }

    #[test]
    fn progress_without_a_status_is_ignored() {
        assert_eq!(
            from_progress(None, Some(2), Some(1), Some(50), None, None),
            None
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
                message: "no space".into()
            }),
            r#"{"status":"failed","message":"no space"}"#
        );
    }
}
