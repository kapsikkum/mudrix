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

use matrix_sdk::{executor::spawn, sleep::sleep, Client};
use tokio::sync::broadcast::error::RecvError;

/// The first wait after a failed send; it doubles with every failure in a row
const FIRST_DELAY_SECS: u64 = 2;
const MAX_DELAY_SECS: u64 = 60;
/// A failure this long after the last one starts the backoff over
const CALM_AFTER_MS: u64 = 120_000;

pub(crate) fn watch_send_errors(client: Client) {
    let mut errors = client.send_queue().subscribe_errors();
    spawn(async move {
        let mut attempts: HashMap<String, (u32, u64)> = HashMap::new();
        // A room with a retry already scheduled does not need another timer
        let pending: Arc<Mutex<HashSet<String>>> = Arc::default();
        loop {
            let error = match errors.recv().await {
                Ok(error) => error,
                // A burst of errors: what's left of it isn't worth a separate retry each
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => break,
            };
            let Some(room) = client.get_room(&error.room_id) else {
                continue;
            };
            if !error.is_recoverable {
                // Nothing to back off from: the failed message stays unsent, but the ones after
                // it must not wait for the user to retry it
                room.send_queue().set_enabled(true);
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
                room.send_queue().set_enabled(true);
            });
        }
    });
}
