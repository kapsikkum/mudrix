//! Keeps deleted replies in their thread. Deleting a message strips its relation, so matrix-sdk
//! (0.21) shows a deleted reply in the room and drops it from the thread when that is opened again.
//! Only the stored thread still knows where it belongs. This file can go once the SDK does that.
//!
//! Upstream: 7e3c4d0a

use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    sync::Arc,
};

use eyeball_im::Vector;
use matrix_sdk::{
    deserialized_responses::TimelineEvent,
    ruma::{EventId, OwnedEventId, UserId},
};
use matrix_sdk_ui::timeline::{MsgLikeKind, TimelineItem, TimelineItemContent};
use serde_json::Value;

use crate::{content::EntryContent, Error, Result, TimelineEntry};

/// The deleted thread replies among a room's messages, which the room must not show
#[derive(Default)]
pub(crate) struct DeletedReplies {
    found: HashSet<OwnedEventId>,
    /// Thread and message pairs that need no other look
    checked: HashSet<(OwnedEventId, OwnedEventId)>,
    /// The deleted messages no thread had at the last look
    pending: Vec<OwnedEventId>,
    loaded: usize,
    /// The last look had messages in it for the first time
    look_again: bool,
}

impl DeletedReplies {
    /// Looks up which of the deleted messages in `items` were thread replies; returns the ones
    /// that are new
    pub(crate) async fn update(
        &mut self,
        room: &matrix_sdk::Room,
        items: &Vector<Arc<TimelineItem>>,
    ) -> Vec<OwnedEventId> {
        let mut pending = Vec::new();
        let mut roots = HashSet::new();
        for event in items.iter().filter_map(|item| item.as_event()) {
            let (Some(id), TimelineItemContent::MsgLike(message)) =
                (event.event_id(), event.content())
            else {
                continue;
            };
            if message.thread_summary.is_some() {
                roots.insert(id.to_owned());
            } else if matches!(message.kind, MsgLikeKind::Redacted) && !self.found.contains(id) {
                pending.push(id.to_owned());
            }
        }
        let unchanged = pending == self.pending && items.len() == self.loaded && !self.look_again;
        if pending.is_empty() || unchanged {
            return vec![];
        }
        let found = match self.search(room, &pending, roots).await {
            Ok(found) => found,
            Err(error) => {
                tracing::warn!("couldn't look up deleted thread replies: {error}");
                vec![]
            }
        };
        self.found.extend(found.iter().cloned());
        pending.retain(|id| !self.found.contains(id));
        self.look_again = pending.iter().any(|id| !self.pending.contains(id));
        self.pending = pending;
        self.loaded = items.len();
        found
    }

    async fn search(
        &mut self,
        room: &matrix_sdk::Room,
        deleted: &[OwnedEventId],
        mut roots: HashSet<OwnedEventId>,
    ) -> Result<Vec<OwnedEventId>> {
        use matrix_sdk::{
            cross_process_lock::MappedCrossProcessLockState::{Clean, Dirty},
            linked_chunk::LinkedChunkId,
            serde_helpers::extract_thread_root,
        };
        let (cache, _handles) = crate::rooms::event_cache_of(room).await?;
        let events = cache.events().await.map_err(sdk_error)?;
        roots.extend(
            events
                .iter()
                .filter_map(|event| extract_thread_root(event.raw())),
        );
        let client = room.client();
        let (Clean(store) | Dirty(store)) =
            client.event_cache_store().lock().await.map_err(sdk_error)?;
        let mut found = vec![];
        for root in roots {
            let unchecked: Vec<OwnedEventId> = deleted
                .iter()
                .filter(|id| **id != root)
                .filter(|id| !self.checked.contains(&(root.clone(), (*id).clone())))
                .cloned()
                .collect();
            if unchecked.is_empty() {
                continue;
            }
            let thread = LinkedChunkId::Thread(room.room_id(), &root);
            let in_thread = store
                .filter_duplicated_events(thread, unchecked.clone())
                .await
                .map_err(sdk_error)?;
            // The room hears of a sync before its threads are stored, so a message is looked up
            // twice before it counts as not being in a thread
            let looked_up = unchecked.into_iter().filter(|id| self.pending.contains(id));
            self.checked.extend(looked_up.map(|id| (root.clone(), id)));
            found.extend(in_thread.into_iter().map(|(id, _)| id));
        }
        Ok(found)
    }

    pub(crate) fn has(&self, event_id: &EventId) -> bool {
        self.found.contains(event_id)
    }

    /// The entry as the room shows it: nothing when it is a deleted thread reply
    pub(crate) fn hide(&self, mut entry: TimelineEntry) -> TimelineEntry {
        if let TimelineEntry::Event {
            event_id: Some(event_id),
            content: content @ EntryContent::Redacted { .. },
            ..
        } = &mut entry
        {
            if self.found.iter().any(|found| found == event_id.as_str()) {
                *content = EntryContent::Other;
            }
        }
        entry
    }
}

/// The deleted replies of an open thread, which the stored thread still has in order
#[derive(Default)]
pub(crate) struct DeletedInThread {
    /// The event ids of the stored thread
    order: Vec<String>,
    /// The deleted replies by event id
    entries: HashMap<String, TimelineEntry>,
    /// The id every message was last shown under, so a deleted one keeps its row
    shown_as: HashMap<String, String>,
    /// The ids of the entries added since they were last asked for
    added: Vec<String>,
}

const MESSAGE_TYPES: [&str; 5] = [
    "m.room.message",
    "m.room.encrypted",
    "m.sticker",
    "m.poll.start",
    "org.matrix.msc3381.poll.start",
];

impl DeletedInThread {
    /// Reads the stored thread again; `flat` is what the timeline has
    pub(crate) async fn update(
        &mut self,
        room: &matrix_sdk::Room,
        root: &EventId,
        flat: &[TimelineEntry],
    ) {
        for entry in flat {
            if let TimelineEntry::Event {
                id,
                event_id: Some(event_id),
                ..
            } = entry
            {
                self.shown_as.insert(event_id.clone(), id.clone());
            }
        }
        let events = match stored_events(room, root).await {
            Ok(events) => events,
            Err(error) => {
                tracing::warn!("couldn't look up a thread's deleted replies: {error}");
                return;
            }
        };
        self.order.clear();
        for event in events {
            let Some(event_id) = event.event_id().map(ToString::to_string) else {
                continue;
            };
            self.order.push(event_id.clone());
            if event_id == root.as_str()
                || self.entries.contains_key(&event_id)
                || !event.raw().json().get().contains("redacted_because")
            {
                continue;
            }
            let id = self.shown_as.get(&event_id).unwrap_or(&event_id).clone();
            if let Some(entry) = deleted_entry(room, id.clone(), &event_id, &event).await {
                self.added.push(id);
                self.entries.insert(event_id, entry);
            }
        }
    }

    /// The ids of the entries added since the last call
    pub(crate) fn take_added(&mut self) -> Vec<String> {
        std::mem::take(&mut self.added)
    }

    /// `flat` with the deleted replies it lacks, each after the message it followed
    pub(crate) fn merged<'a>(&self, flat: &'a [TimelineEntry]) -> Cow<'a, [TimelineEntry]> {
        if self.entries.is_empty() {
            return Cow::Borrowed(flat);
        }
        let known: HashMap<&str, usize> = flat
            .iter()
            .enumerate()
            .filter_map(|(index, entry)| match entry {
                TimelineEntry::Event {
                    event_id: Some(id), ..
                } => Some((id.as_str(), index)),
                _ => None,
            })
            .collect();
        let mut inserts: Vec<(usize, &TimelineEntry)> = vec![];
        let mut leading = vec![];
        let mut next = None;
        for id in &self.order {
            if let Some(&index) = known.get(id.as_str()) {
                if next.is_none() {
                    inserts.extend(leading.drain(..).map(|entry| (index, entry)));
                }
                next = Some(index + 1);
            } else if let Some(entry) = self.entries.get(id) {
                match next {
                    Some(at) => inserts.push((after_dividers(flat, at, entry), entry)),
                    None => leading.push(entry),
                }
            }
        }
        inserts.extend(leading.into_iter().map(|entry| (flat.len(), entry)));
        if inserts.is_empty() {
            return Cow::Borrowed(flat);
        }
        inserts.sort_by_key(|(at, _)| *at);
        let mut merged = Vec::with_capacity(flat.len() + inserts.len());
        let mut done = 0;
        for (at, entry) in inserts {
            merged.extend_from_slice(&flat[done..at]);
            merged.push(entry.clone());
            done = at;
        }
        merged.extend_from_slice(&flat[done..]);
        Cow::Owned(merged)
    }
}

fn after_dividers(flat: &[TimelineEntry], mut at: usize, entry: &TimelineEntry) -> usize {
    let TimelineEntry::Event {
        timestamp: sent, ..
    } = entry
    else {
        return at;
    };
    while matches!(flat.get(at), Some(TimelineEntry::DateDivider { timestamp, .. }) if timestamp <= sent)
    {
        at += 1;
    }
    at
}

fn sdk_error(error: impl std::fmt::Display) -> Error {
    Error::Sdk(error.to_string())
}

async fn stored_events(room: &matrix_sdk::Room, root: &EventId) -> Result<Vec<TimelineEvent>> {
    let client = room.client();
    let cache = client
        .event_cache()
        .ok_or_else(|| Error::Sdk("the event cache is off".into()))?;
    let (thread, _handles) = cache
        .thread(room.room_id(), root)
        .await
        .map_err(sdk_error)?;
    let (events, _subscriber) = thread.subscribe().await.map_err(sdk_error)?;
    Ok(events)
}

async fn deleted_entry(
    room: &matrix_sdk::Room,
    id: String,
    event_id: &str,
    event: &TimelineEvent,
) -> Option<TimelineEntry> {
    let raw: Value = event.raw().deserialize_as_unchecked().ok()?;
    let because = raw.pointer("/unsigned/redacted_because")?;
    if !MESSAGE_TYPES.contains(&raw.get("type")?.as_str()?) {
        return None;
    }
    let sender = <&UserId>::try_from(raw.get("sender")?.as_str()?).ok()?;
    let member = room.get_member_no_sync(sender).await.ok().flatten();
    Some(TimelineEntry::Event {
        id,
        item_key: event_id.to_owned(),
        event_id: Some(event_id.to_owned()),
        sender: sender.to_string(),
        sender_name: member
            .as_ref()
            .and_then(|m| m.display_name().map(ToOwned::to_owned)),
        sender_avatar: member
            .as_ref()
            .and_then(|m| m.avatar_url().map(ToString::to_string)),
        persona: None,
        timestamp: raw.get("origin_server_ts")?.as_u64()?,
        is_own: sender == room.own_user_id(),
        is_editable: false,
        content: EntryContent::Redacted {
            by: because
                .get("sender")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned),
        },
        in_reply_to: None,
        thread_root: None,
        thread: None,
        edited: false,
        forwarded: false,
        reactions: vec![],
        send_state: None,
        read_by: vec![],
        mentions: None,
        send_error: None,
        link_previews: None,
        custom_content: None,
        shield: None,
        group: None,
        grouped: false,
        member_group: None,
        member_summary: None,
    })
}

#[cfg(test)]
mod tests {
    use std::{
        sync::{Arc, Mutex},
        time::Duration,
    };

    use serde_json::json;

    use super::*;
    use crate::{
        catch_up::tests::{client, serve_with},
        image_groups::tests::event,
        ListDiff, MudrixClient, RoomTimeline, TimelineDisplay, TimelineKind,
    };

    const ROOM: &str = "!room:localhost";

    fn message(id: &str, timestamp: u64) -> TimelineEntry {
        event(id, "@a:x", timestamp, EntryContent::Other)
    }

    fn merged(order: &[&str], deleted: &[(&str, u64)], flat: &[TimelineEntry]) -> Vec<String> {
        let thread = DeletedInThread {
            order: order.iter().map(|id| format!("${id}")).collect(),
            entries: deleted
                .iter()
                .map(|(id, ts)| (format!("${id}"), message(id, *ts)))
                .collect(),
            ..Default::default()
        };
        thread
            .merged(flat)
            .iter()
            .map(|entry| match entry {
                TimelineEntry::Event { id, .. } | TimelineEntry::DateDivider { id, .. } => {
                    id.clone()
                }
                _ => String::new(),
            })
            .collect()
    }

    #[test]
    fn deleted_replies_keep_their_place() {
        let divider = TimelineEntry::DateDivider {
            id: "day".into(),
            timestamp: 5,
        };
        let flat = [message("root", 1), divider, message("b", 7)];
        let order = ["root", "x", "y", "b", "z"];
        assert_eq!(
            merged(&order, &[("x", 2), ("y", 6), ("z", 8)], &flat),
            ["root", "x", "day", "y", "b", "z"]
        );
        assert_eq!(merged(&order, &[], &flat), ["root", "day", "b"]);
        assert_eq!(
            merged(&["x", "b"], &[("x", 6)], &flat[1..]),
            ["day", "x", "b"]
        );
        assert_eq!(merged(&["x"], &[("x", 6)], &[]), ["x"]);
    }

    fn reply(id: &str, timestamp: u64) -> Value {
        json!({
            "type": "m.room.message", "event_id": id, "sender": "@other:localhost",
            "origin_server_ts": timestamp,
            "content": {
                "msgtype": "m.text", "body": id,
                "m.relates_to": { "rel_type": "m.thread", "event_id": "$root" },
            },
        })
    }

    fn redaction(id: &str, redacts: &str, timestamp: u64) -> Value {
        json!({
            "type": "m.room.redaction", "event_id": id, "sender": "@other:localhost",
            "origin_server_ts": timestamp, "redacts": redacts, "content": { "redacts": redacts },
        })
    }

    /// A homeserver whose syncs bring these events one after the other
    fn homeserver(syncs: Vec<Vec<Value>>, sent: Arc<Mutex<Vec<Value>>>) -> String {
        let syncs = Mutex::new((0, syncs));
        serve_with(move |request| {
            let path = request.split(' ').nth(1).unwrap_or_default();
            if request.starts_with("POST") && path.contains("/sync") {
                let (at, syncs) = &mut *syncs.lock().unwrap();
                *at += 1;
                return json!({ "pos": at.to_string(), "rooms": { ROOM: {
                    "initial": *at == 1,
                    "required_state": [{
                        "type": "m.room.member", "state_key": "@me:localhost", "event_id": "$me",
                        "sender": "@me:localhost", "origin_server_ts": 1,
                        "content": { "membership": "join" },
                    }],
                    "timeline": syncs.get(*at - 1).cloned().unwrap_or_default(),
                }}});
            }
            if path.contains("/send/m.room.message") {
                let body = request.split_once("\r\n\r\n").map_or("", |(_, body)| body);
                sent.lock()
                    .unwrap()
                    .push(serde_json::from_str(body).unwrap_or_default());
                return json!({ "event_id": "$sent" });
            }
            if path.contains("/relations/") || path.contains("/messages") {
                return json!({ "chunk": [], "start": "s", "end": null });
            }
            json!({ "versions": ["v1.11"], "unstable_features": {
                "org.matrix.simplified_msc3575": true
            }})
        })
    }

    fn bodies(entries: &[TimelineEntry]) -> Vec<String> {
        entries
            .iter()
            .filter_map(|entry| match entry {
                TimelineEntry::Event {
                    event_id, content, ..
                } => match content {
                    EntryContent::Text { body, .. } => Some(body.clone()),
                    EntryContent::Redacted { .. } => {
                        Some(format!("deleted {}", event_id.as_deref()?))
                    }
                    _ => None,
                },
                _ => None,
            })
            .collect()
    }

    /// Shows a timeline until it has these messages
    async fn shows(timeline: &RoomTimeline, expected: &[&str]) {
        timeline.set_display(TimelineDisplay::default());
        let mut rows: Vec<TimelineEntry> = vec![];
        let seen = Mutex::new(vec![]);
        let matched = Arc::new(tokio::sync::Notify::new());
        let watching = timeline.watch(|diffs: Vec<ListDiff<TimelineEntry>>| {
            for diff in diffs {
                diff.apply(&mut rows);
            }
            *seen.lock().unwrap() = bodies(&rows);
            if bodies(&rows) == expected {
                matched.notify_one();
            }
        });
        let watching = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::select! {
                () = watching => {}
                () = async {
                    // It has to stay that way
                    matched.notified().await;
                    tokio::time::sleep(Duration::from_millis(500)).await;
                } => {}
            }
        });
        let _ = watching.await;
        assert_eq!(*seen.lock().unwrap(), expected);
    }

    async fn thread(client: &MudrixClient) -> RoomTimeline {
        let root_event_id = "$root".to_owned();
        let thread = client
            .timeline_of(ROOM, TimelineKind::Thread { root_event_id })
            .await
            .unwrap();
        // The first message comes with the start of the history
        thread.paginate_back(20).await.unwrap();
        thread
    }

    fn conversation() -> Vec<Value> {
        let root = json!({
            "type": "m.room.message", "event_id": "$root", "sender": "@other:localhost",
            "origin_server_ts": 2, "content": { "msgtype": "m.text", "body": "root" },
        });
        vec![root, reply("$a", 3), reply("$b", 4), reply("$c", 5)]
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_deleted_reply_stays_in_its_thread() {
        let syncs = vec![conversation(), vec![redaction("$r", "$b", 6)]];
        let (client, dir) = client("deleted", homeserver(syncs, Arc::default())).await;
        client.catch_up_room(ROOM, "$c").await.unwrap();
        let main = client.timeline(ROOM).await.unwrap();
        shows(&main, &["root"]).await;
        shows(&thread(&client).await, &["root", "$a", "$b", "$c"]).await;
        client.catch_up_room(ROOM, "$r").await.unwrap();
        // In the timelines that were open, and in the same ones built again from the store
        drop(main);
        for _ in 0..2 {
            shows(&client.timeline(ROOM).await.unwrap(), &["root"]).await;
            shows(&thread(&client).await, &["root", "$a", "deleted $b", "$c"]).await;
            client.forget_timelines();
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_reply_deleted_before_its_thread_is_opened_stays_there() {
        let url = homeserver(vec![conversation()], Arc::default());
        let (before, dir) = client("restarted", url).await;
        before.catch_up_room(ROOM, "$c").await.unwrap();
        drop(before);
        let url = homeserver(vec![vec![redaction("$r", "$c", 6)]], Arc::default());
        let (client, _) = client("restarted", url).await;
        client.catch_up_room(ROOM, "$r").await.unwrap();
        shows(&client.timeline(ROOM).await.unwrap(), &["root"]).await;
        shows(&thread(&client).await, &["root", "$a", "$b", "deleted $c"]).await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_deleted_message_outside_threads_still_shows() {
        let syncs = vec![conversation(), vec![redaction("$r", "$root", 6)]];
        let (client, dir) = client("deleted-root", homeserver(syncs, Arc::default())).await;
        client.catch_up_room(ROOM, "$c").await.unwrap();
        client.catch_up_room(ROOM, "$r").await.unwrap();
        let main = client.timeline(ROOM).await.unwrap();
        shows(&main, &["deleted $root"]).await;
        let _ = std::fs::remove_dir_all(dir);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_message_after_a_deleted_reply_goes_to_the_same_thread() {
        let sent = Arc::<Mutex<Vec<Value>>>::default();
        let syncs = vec![conversation(), vec![redaction("$r", "$c", 6)]];
        let (client, dir) = client("send-after", homeserver(syncs, sent.clone())).await;
        client.catch_up_room(ROOM, "$c").await.unwrap();
        let thread = thread(&client).await;
        shows(&thread, &["root", "$a", "$b", "$c"]).await;
        client.catch_up_room(ROOM, "$r").await.unwrap();
        shows(&thread, &["root", "$a", "$b", "deleted $c"]).await;
        thread.send_text("plain", None).await.unwrap();
        thread
            .send_text("to the deleted one", Some("$c"))
            .await
            .unwrap();
        thread.send_text("to another", Some("$a")).await.unwrap();
        for _ in 0..100 {
            if sent.lock().unwrap().len() >= 3 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let relations: Vec<(String, String)> = sent
            .lock()
            .unwrap()
            .iter()
            .map(|content| {
                let relation = &content["m.relates_to"];
                (
                    relation["event_id"].as_str().unwrap().to_owned(),
                    relation["m.in_reply_to"]["event_id"]
                        .as_str()
                        .unwrap()
                        .to_owned(),
                )
            })
            .collect();
        let expected = [("$root", "$b"), ("$root", "$b"), ("$root", "$a")];
        assert_eq!(relations, expected.map(|(a, b)| (a.into(), b.into())));
        let _ = std::fs::remove_dir_all(dir);
    }
}
