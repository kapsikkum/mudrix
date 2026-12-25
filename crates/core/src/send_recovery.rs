//! Resumes a room's send queue after a failed send.
//!
//! The SDK disables the queue of a room whose send failed with a retryable error (offline, a
//! server error) and leaves it that way: the user has to retry the message by hand, and every
//! later message in the room waits behind it. This watches the queue's errors and turns it back
//! on, backing off while the failure repeats.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::Duration,
};

use matrix_sdk::{
    executor::spawn,
    send_queue::{LocalEcho, LocalEchoContent},
    sleep::sleep,
    Client,
};
use tokio::sync::broadcast::error::RecvError;
use tracing::{info, warn};

/// The first wait after a failed send; it doubles with every failure in a row
const FIRST_DELAY_SECS: u64 = 2;
const MAX_DELAY_SECS: u64 = 60;
/// A failure this long after the last one starts the backoff over
const CALM_AFTER_MS: u64 = 120_000;

pub(crate) fn watch_send_errors(client: Client) {
    let mut errors = client.send_queue().subscribe_errors();
    let weak = client.downgrade();
    spawn(async move {
        match client.send_queue().local_echoes().await {
            Ok(rooms) => {
                for echoes in rooms.into_values() {
                    drop_rejected_side_requests(echoes).await;
                }
            }
            Err(err) => warn!("couldn't load unsent requests: {err}"),
        }
        drop(client);
        let mut attempts: HashMap<String, (u32, u64)> = HashMap::new();
        // A room with a retry already scheduled does not need another timer
        let pending: Arc<Mutex<HashSet<String>>> = Arc::default();
        loop {
            let error = errors.recv().await;
            let Some(client) = weak.get() else { break };
            let error = match error {
                Ok(error) => error,
                // Which rooms failed is lost with the dropped errors, so all of them get another try
                Err(RecvError::Lagged(_)) => {
                    if client.send_queue().is_enabled() {
                        client.send_queue().set_enabled(true).await;
                    }
                    continue;
                }
                Err(RecvError::Closed) => break,
            };
            let Some(room) = client.get_room(&error.room_id) else {
                continue;
            };
            if !error.is_recoverable {
                // A rejected message waits for the user to retry or delete it, and the ones after it
                // wait too, which keeps them in order
                if let Ok((echoes, _)) = room.send_queue().subscribe().await {
                    drop_rejected_side_requests(echoes).await;
                }
                continue;
            }
            let now = u64::from(matrix_sdk::ruma::MilliSecondsSinceUnixEpoch::now().0);
            let entry = attempts
                .entry(error.room_id.to_string())
                .or_insert((0, now));
            if now.saturating_sub(entry.1) > CALM_AFTER_MS {
                entry.0 = 0;
            }
            entry.1 = now;
            let delay = (FIRST_DELAY_SECS << entry.0.min(5)).min(MAX_DELAY_SECS);
            entry.0 += 1;
            let key = error.room_id.to_string();
            if !pending.lock().unwrap().insert(key.clone()) {
                continue;
            }
            let pending = pending.clone();
            spawn(async move {
                sleep(Duration::from_secs(delay)).await;
                pending.lock().unwrap().remove(&key);
                // Off for all rooms while the stores are closed; resuming turns them back on
                if room.client().send_queue().is_enabled() {
                    room.send_queue().set_enabled(true);
                }
            });
        }
    });
}

/// Gives up on reactions, edits and deletions the server refused for good. Nothing on screen shows
/// them as failed, yet every later message in the room waits behind them.
async fn drop_rejected_side_requests(echoes: Vec<LocalEcho>) {
    for echo in echoes {
        let (handle, kind) = match &echo.content {
            LocalEchoContent::Redaction {
                send_handle,
                send_error: Some(_),
                ..
            } => (send_handle, "redaction"),
            LocalEchoContent::Event {
                serialized_event,
                send_handle,
                send_error: Some(_),
            } => {
                let (raw, event_type) = serialized_event.raw();
                let is_edit = raw
                    .get_field::<serde_json::Value>("m.relates_to")
                    .ok()
                    .flatten()
                    .is_some_and(|rel| rel["rel_type"] == "m.replace");
                match event_type {
                    "m.reaction" => (send_handle, "reaction"),
                    _ if is_edit => (send_handle, "edit"),
                    _ => continue,
                }
            }
            _ => continue,
        };
        info!(txn_id = %echo.transaction_id, "dropping rejected {kind} so later messages can be sent");
        if let Err(err) = handle.abort().await {
            warn!("couldn't drop rejected {kind}: {err}");
        }
    }
}
