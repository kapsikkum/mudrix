//! Who has read a room or thread how far: up to their read receipt or their own latest message.
//! matrix-sdk (0.21) also counts a reaction, an edit or a deletion as having read everything up to
//! the newest message, and shows receipts in threads that it no longer finds after a restart. This
//! file can go once the SDK stops doing that.
//!
//! Upstream: 0a2f2cbd

use std::{
    cell::OnceCell,
    collections::{HashMap, HashSet},
    sync::Arc,
};

use eyeball_im::Vector;
use futures_util::{stream, StreamExt};
use matrix_sdk::{
    ruma::{
        events::{
            receipt::{ReceiptThread, ReceiptType},
            AnySyncTimelineEvent,
        },
        serde::Raw,
        EventId, OwnedEventId, OwnedUserId, UserId,
    },
    sync::RoomUpdate,
    Room,
};
use matrix_sdk_ui::timeline::{MsgLikeKind, TimelineItem, TimelineItemContent};
use serde_json::Value;

use crate::{deleted_replies::DeletedReplies, timeline::ReadReceiptView};

struct Receipt {
    event_id: OwnedEventId,
    read_at: Option<u64>,
    /// When the message it points at was sent, if that isn't shown itself
    sent_at: Option<u64>,
    /// How many items were loaded when `sent_at` was last looked up
    searched: usize,
}

pub(crate) struct Readers {
    /// The receipts that count; none where it is off
    threads: Vec<ReceiptThread>,
    /// Whether the newest message is shown
    live: bool,
    receipts: HashMap<OwnedUserId, Vec<Receipt>>,
    /// Whose receipts have to be read again
    outdated: HashSet<OwnedUserId>,
    /// Who read up to which item, by the item's id
    shown: HashMap<String, Vec<ReadReceiptView>>,
}

impl Readers {
    pub(crate) fn new(thread_root: Option<&EventId>, live: bool) -> Self {
        Self {
            threads: match thread_root {
                Some(root) => vec![ReceiptThread::Thread(root.to_owned())],
                None => vec![ReceiptThread::Main, ReceiptThread::Unthreaded],
            },
            live,
            receipts: HashMap::new(),
            outdated: HashSet::new(),
            shown: HashMap::new(),
        }
    }

    /// For a list of messages that don't follow each other, like the pinned ones
    pub(crate) fn off() -> Self {
        Self {
            threads: vec![],
            ..Self::new(None, false)
        }
    }

    /// Who read up to this item; `None` where it is off
    pub(crate) fn of(&self, item_id: &str) -> Option<&[ReadReceiptView]> {
        (!self.threads.is_empty()).then(|| self.shown_at(item_id))
    }

    fn shown_at(&self, item_id: &str) -> &[ReadReceiptView] {
        self.shown
            .get(item_id)
            .map(Vec::as_slice)
            .unwrap_or_default()
    }

    /// Reads every receipt again at the next update, after some were missed
    pub(crate) fn outdate(&mut self) {
        self.outdated.extend(self.receipts.keys().cloned());
    }

    /// Returns whether the update has receipts for this timeline
    pub(crate) fn receive(&mut self, update: &RoomUpdate) -> bool {
        let RoomUpdate::Joined { updates, .. } = update else {
            return false;
        };
        let mut found = false;
        for event in &updates.ephemeral {
            if let Ok(event) = event.deserialize_as_unchecked::<Value>() {
                let users = receipt_users(&event, &self.threads);
                found |= !users.is_empty();
                self.outdated.extend(users);
            }
        }
        found
    }

    /// Reads the receipts that are new and works out where they go among `items`; returns the
    /// indices of the items whose readers changed
    pub(crate) async fn update(
        &mut self,
        room: &Room,
        items: &Vector<Arc<TimelineItem>>,
        deleted_replies: &DeletedReplies,
    ) -> Vec<usize> {
        if self.threads.is_empty() {
            return vec![];
        }
        self.load(room, items).await;
        let shown: Vec<Shown> = items
            .iter()
            .enumerate()
            .filter_map(|(index, item)| {
                let event = item.as_event()?;
                let event_id = event.event_id()?;
                let message = is_message(event.content()) && !deleted_replies.has(event_id);
                Some(Shown {
                    index,
                    event_id,
                    author: message.then(|| event.sender()),
                })
            })
            .collect();
        // Read from the events once, and only if a receipt needs them
        let times = OnceCell::new();
        let sent_at = |event: &Shown| {
            let times: &Vec<Option<u64>> = times.get_or_init(|| {
                items
                    .iter()
                    .map(|item| item.as_event()?.original_json().and_then(raw_timestamp))
                    .collect()
            });
            times[event.index]
        };
        let mut readers = self.positions(room.own_user_id(), &shown, &sent_at);
        let mut changed = vec![];
        let mut now = HashMap::new();
        for (index, item) in items.iter().enumerate() {
            let id = &item.unique_id().0;
            let current = readers.remove(&index).unwrap_or_default();
            if self.shown_at(id) != current.as_slice() {
                changed.push(index);
            }
            if !current.is_empty() {
                now.insert(id.clone(), current);
            }
        }
        self.shown = now;
        changed
    }

    async fn load(&mut self, room: &Room, items: &Vector<Arc<TimelineItem>>) {
        let mut users = std::mem::take(&mut self.outdated);
        for event in items.iter().filter_map(|item| item.as_event()) {
            let known = event.read_receipts().keys();
            users.extend(
                known
                    .filter(|user| !self.receipts.contains_key(*user))
                    .cloned(),
            );
        }
        users.remove(room.own_user_id());
        let threads = &self.threads;
        let loaded: Vec<_> = stream::iter(users)
            .map(|user| async move { (load_receipts(room, threads, &user).await, user) })
            .buffer_unordered(16)
            .collect()
            .await;
        for (receipts, user) in loaded {
            match receipts {
                Some(receipts) => {
                    self.receipts.insert(user, receipts);
                }
                None => {
                    self.outdated.insert(user);
                }
            }
        }
        let shown: HashSet<&EventId> = items
            .iter()
            .filter_map(|item| item.as_event()?.event_id())
            .collect();
        for receipt in self.receipts.values_mut().flatten() {
            if receipt.sent_at.is_none()
                && receipt.searched != items.len()
                && !shown.contains(&*receipt.event_id)
            {
                receipt.sent_at = sent_at(room, &receipt.event_id).await;
                receipt.searched = items.len();
            }
        }
    }

    fn positions(
        &self,
        own: &UserId,
        shown: &[Shown],
        sent_at: &dyn Fn(&Shown) -> Option<u64>,
    ) -> HashMap<usize, Vec<ReadReceiptView>> {
        let by_id: HashMap<&EventId, usize> = shown
            .iter()
            .enumerate()
            .map(|(at, event)| (event.event_id, at))
            .collect();
        let mut latest: HashMap<&UserId, (usize, Option<&Receipt>)> = HashMap::new();
        for (at, event) in shown.iter().enumerate() {
            if let Some(author) = event.author {
                latest.insert(author, (at, None));
            }
        }
        for (user, receipts) in &self.receipts {
            for receipt in receipts {
                let at = match by_id.get(&*receipt.event_id) {
                    Some(at) => *at,
                    None => match self.last_before(shown, receipt.sent_at, sent_at) {
                        Some(at) => at,
                        None => continue,
                    },
                };
                if latest.get(&**user).is_none_or(|(known, _)| at > *known) {
                    latest.insert(user, (at, Some(receipt)));
                }
            }
        }
        latest.remove(own);
        let mut readers: HashMap<usize, Vec<ReadReceiptView>> = HashMap::new();
        for (user, (at, receipt)) in latest {
            readers
                .entry(shown[at].index)
                .or_default()
                .push(ReadReceiptView {
                    user_id: user.to_string(),
                    timestamp: match receipt {
                        Some(receipt) => receipt.read_at,
                        None => sent_at(&shown[at]),
                    },
                });
        }
        for readers in readers.values_mut() {
            readers.sort_by(|a, b| (a.timestamp, &a.user_id).cmp(&(b.timestamp, &b.user_id)));
        }
        readers
    }

    /// The last shown message sent up to `target`, for a receipt on something not shown here
    fn last_before(
        &self,
        shown: &[Shown],
        target: Option<u64>,
        sent_at: &dyn Fn(&Shown) -> Option<u64>,
    ) -> Option<usize> {
        let target = target?;
        let at = shown
            .iter()
            .rposition(|event| sent_at(event).is_some_and(|sent| sent <= target))?;
        (self.live || at + 1 < shown.len()).then_some(at)
    }
}

struct Shown<'a> {
    index: usize,
    event_id: &'a EventId,
    /// The sender, if it's a message
    author: Option<&'a UserId>,
}

/// A person's receipts in `threads`; `None` if they couldn't be read, to try again later
async fn load_receipts(
    room: &Room,
    threads: &[ReceiptThread],
    user: &UserId,
) -> Option<Vec<Receipt>> {
    let mut receipts = vec![];
    for thread in threads {
        match room
            .load_user_receipt(ReceiptType::Read, thread, user)
            .await
        {
            Ok(Some((event_id, receipt))) => receipts.push(Receipt {
                event_id,
                read_at: receipt.ts.map(|ts| u64::from(ts.0)),
                sent_at: None,
                searched: 0,
            }),
            Ok(None) => {}
            Err(error) => {
                tracing::warn!("couldn't load a read receipt: {error}");
                return None;
            }
        }
    }
    Some(receipts)
}

/// Whether it shows as a message. The SDK doesn't know polls under their final name.
fn is_message(content: &TimelineItemContent) -> bool {
    let TimelineItemContent::MsgLike(message) = content else {
        return false;
    };
    match &message.kind {
        MsgLikeKind::Other(other) => other.event_type().to_string() == "m.poll.start",
        _ => true,
    }
}

fn raw_timestamp(raw: &Raw<AnySyncTimelineEvent>) -> Option<u64> {
    raw.get_field("origin_server_ts").ok().flatten()
}

async fn sent_at(room: &Room, event_id: &EventId) -> Option<u64> {
    let (cache, _handles) = crate::rooms::event_cache_of(room).await.ok()?;
    let event = cache.find_event(event_id).await.ok().flatten()?;
    raw_timestamp(event.raw())
}

/// Whose receipts for `threads` a receipt event has
fn receipt_users(event: &Value, threads: &[ReceiptThread]) -> Vec<OwnedUserId> {
    if event.get("type").and_then(Value::as_str) != Some("m.receipt") {
        return vec![];
    }
    let targets = event.get("content").and_then(Value::as_object);
    targets
        .into_iter()
        .flat_map(|targets| targets.values())
        .filter_map(|types| types.get("m.read")?.as_object())
        .flatten()
        .filter(|(_, receipt)| {
            let thread = receipt.get("thread_id").and_then(Value::as_str);
            threads.iter().any(|wanted| wanted.as_str() == thread)
        })
        .filter_map(|(user, _)| OwnedUserId::try_from(user.as_str()).ok())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn user(name: &str) -> OwnedUserId {
        OwnedUserId::try_from(format!("@{name}:x")).unwrap()
    }

    fn event(id: &str) -> OwnedEventId {
        EventId::parse(format!("${id}")).unwrap()
    }

    /// `messages` are (id, author, sent), `receipts` are (user, target, target's time)
    fn readers(
        live: bool,
        messages: &[(&str, &str, u64)],
        receipts: &[(&str, &str, Option<u64>)],
    ) -> Vec<(usize, Vec<String>)> {
        let messages: Vec<_> = messages
            .iter()
            .map(|(id, author, sent)| (event(id), user(author), *sent))
            .collect();
        let shown: Vec<Shown> = messages
            .iter()
            .enumerate()
            .map(|(index, (id, author, _))| Shown {
                index,
                event_id: id,
                author: Some(author),
            })
            .collect();
        let mut readers = Readers::new(None, live);
        for (name, target, sent_at) in receipts {
            readers
                .receipts
                .entry(user(name))
                .or_default()
                .push(Receipt {
                    event_id: event(target),
                    read_at: Some(100),
                    sent_at: *sent_at,
                    searched: 0,
                });
        }
        let mut found: Vec<_> = readers
            .positions(&user("me"), &shown, &|event| Some(messages[event.index].2))
            .into_iter()
            .map(|(index, readers)| (index, readers.into_iter().map(|r| r.user_id).collect()))
            .collect();
        found.sort();
        found
    }

    fn at(index: usize, users: &[&str]) -> (usize, Vec<String>) {
        (index, users.iter().map(|u| format!("@{u}:x")).collect())
    }

    const CHAT: [(&str, &str, u64); 4] = [
        ("1", "ben", 1),
        ("2", "cem", 2),
        ("3", "ann", 3),
        ("4", "me", 4),
    ];

    #[test]
    fn people_read_up_to_their_own_message_or_receipt() {
        assert_eq!(
            readers(true, &CHAT, &[]),
            [at(0, &["ben"]), at(1, &["cem"]), at(2, &["ann"])]
        );
        assert_eq!(
            readers(true, &CHAT, &[("ben", "3", None), ("ann", "1", None)]),
            [at(1, &["cem"]), at(2, &["ann", "ben"])]
        );
        assert_eq!(
            readers(true, &CHAT, &[("dia", "2", None), ("dia", "4", None)])[3],
            at(3, &["dia"])
        );
    }

    #[test]
    fn receipts_on_hidden_events_show_at_the_message_before() {
        assert_eq!(
            readers(true, &CHAT, &[("dia", "reaction", Some(2))])[1],
            at(1, &["cem", "dia"])
        );
        assert_eq!(
            readers(true, &CHAT, &[("dia", "reaction", Some(9))])[3],
            at(3, &["dia"])
        );
        assert_eq!(
            readers(false, &CHAT, &[("dia", "reaction", Some(9))]).len(),
            3
        );
        assert_eq!(readers(true, &CHAT, &[("dia", "unknown", None)]).len(), 3);
    }

    #[test]
    fn missed_receipts_are_read_again() {
        let mut readers = Readers::new(None, true);
        readers.receipts.insert(user("ben"), vec![]);
        readers.outdate();
        assert_eq!(readers.outdated, HashSet::from([user("ben")]));
    }

    #[test]
    fn a_list_of_messages_keeps_the_receipts_it_came_with() {
        assert!(Readers::off().of("item").is_none());
        assert_eq!(Readers::new(None, true).of("item"), Some(&[][..]));
    }

    #[test]
    fn only_receipts_of_the_same_thread_count() {
        let receipts = json!({ "type": "m.receipt", "content": {
            "$a": { "m.read": { "@main:x": { "ts": 1, "thread_id": "main" }, "@all:x": { "ts": 1 } } },
            "$b": { "m.read": { "@thread:x": { "ts": 1, "thread_id": "$root" } } },
        }});
        let users = |root: Option<&str>| {
            let mut users: Vec<String> = receipt_users(
                &receipts,
                &Readers::new(root.map(event).as_deref(), true).threads,
            )
            .iter()
            .map(ToString::to_string)
            .collect();
            users.sort();
            users
        };
        assert_eq!(users(None), ["@all:x", "@main:x"]);
        assert_eq!(users(Some("root")), ["@thread:x"]);
    }
}
