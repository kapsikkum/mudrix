use std::{
    collections::{HashMap, HashSet, VecDeque},
    future::IntoFuture,
    sync::{Arc, Mutex, PoisonError},
    time::Duration,
};

use eyeball_im::{Vector, VectorDiff};

use futures_util::{pin_mut, stream::FuturesUnordered, StreamExt};
use matrix_sdk::ruma::{
    events::{
        poll::{
            compile_poll_results,
            end::OriginalSyncPollEndEvent,
            response::OriginalSyncPollResponseEvent,
            start::{OriginalSyncPollStartEvent, PollContentBlock},
            PollResponseData,
        },
        relation::RelationType,
        room::message::Relation,
        AnyMessageLikeEventContent, AnySyncTimelineEvent,
    },
    serde::Raw,
};
use matrix_sdk::{
    attachment::{AttachmentInfo, BaseImageInfo},
    room::{edit::EditedContent, IncludeRelations, RelationsOptions},
    ruma::{
        api::client::{receipt::create_receipt::v3::ReceiptType, room::get_room_event},
        events::room::message::{RoomMessageEventContent, RoomMessageEventContentWithoutRelation},
        EventId, MilliSecondsSinceUnixEpoch, OwnedEventId, OwnedRoomId, OwnedTransactionId,
        OwnedUserId, RoomId, UInt, UserId,
    },
};
use matrix_sdk_ui::timeline::{
    default_event_filter, AttachmentConfig, AttachmentSource, EventSendState, EventTimelineItem,
    MsgLikeKind, RoomExt, Timeline, TimelineDetails, TimelineEventItemId, TimelineEventShieldState,
    TimelineEventShieldStateCode, TimelineFocus, TimelineItem, TimelineItemContent,
    TimelineItemKind, VirtualTimelineItem,
};
use serde::Serialize;
use tokio::sync::broadcast::error::RecvError;

use crate::{
    content::{
        content_with_fallback, parse_stable_poll, poll_view_from_block, reply_preview_with_raw,
        EntryContent, PollView, ReplyPreview,
    },
    deleted_replies::DeletedReplies,
    image_groups::{self, ImageGroup, MemberSummary, Shaper, TimelineDisplay},
    live_location::LiveLocationView,
    persona::{persona_in, PersonaView},
    readers::Readers,
    Error, ListDiff, MudrixClient, Result,
};

/// One row of a room's timeline.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(tag = "kind", rename_all = "camelCase")]
#[allow(clippy::large_enum_variant)] // short-lived view models, serialised right away
pub enum TimelineEntry {
    #[serde(rename_all = "camelCase")]
    Event {
        /// Stable across local echo -> remote event, use it as the UI key
        id: String,
        /// Identifies the event for actions (reply, edit, react, delete)
        item_key: String,
        event_id: Option<String>,
        sender: String,
        sender_name: Option<String>,
        sender_avatar: Option<String>,
        /// Per-message profile (MSC4144): show its name and avatar instead of the sender's
        persona: Option<PersonaView>,
        /// Milliseconds since the Unix epoch
        timestamp: u64,
        is_own: bool,
        is_editable: bool,
        content: EntryContent,
        in_reply_to: Option<ReplyPreview>,
        thread_root: Option<String>,
        /// Set on messages that started a thread
        thread: Option<ThreadSummaryView>,
        edited: bool,
        /// Sent with "Forward"
        forwarded: bool,
        reactions: Vec<Reaction>,
        send_state: Option<SendState>,
        /// Who has read up to here (their latest receipt is on this message)
        read_by: Vec<ReadReceiptView>,
        /// Intentional mentions (`m.mentions`)
        mentions: Option<MentionsView>,
        /// Why sending failed, when `sendState` is `failed`
        send_error: Option<String>,
        /// Previews the sender attached (MSC4095); empty when the sender hid them, missing when
        /// the message has none
        link_previews: Option<Vec<crate::UrlPreview>>,
        /// The event content's namespaced keys other apps added (`xyz.mudrix.gif`, a gallery tag),
        /// as an object; null when there are none or the content is not at hand (a local echo)
        custom_content: Option<serde_json::Value>,
        /// A warning about the message's authenticity; null when it is fine (verified sender) or
        /// the room isn't encrypted
        shield: Option<ShieldView>,
        /// Set when this image starts a group of images shown as one grid (once the app called
        /// `setDisplay`)
        #[cfg_attr(feature = "typegen", specta(optional))]
        group: Option<ImageGroup>,
        /// Continues the message above: same sender within a few minutes, so no name or avatar
        /// (once the app called `setDisplay`)
        #[cfg_attr(feature = "typegen", specta(optional))]
        grouped: bool,
        /// Set on each of a run of membership and profile changes shown collapsed: the id of the
        /// run's first entry (once the app called `setDisplay`)
        #[cfg_attr(feature = "typegen", specta(optional))]
        member_group: Option<String>,
        /// Set on a run's first entry: what the run is about, for its summary line (once the app
        /// called `setDisplay`)
        #[cfg_attr(feature = "typegen", specta(optional))]
        member_summary: Option<MemberSummary>,
    },
    DateDivider {
        id: String,
        timestamp: u64,
    },
    ReadMarker {
        id: String,
    },
    TimelineStart {
        id: String,
    },
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Reaction {
    pub key: String,
    pub count: usize,
    pub mine: bool,
    /// Who reacted, in order
    pub senders: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ReadReceiptView {
    pub user_id: String,
    pub timestamp: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct MentionsView {
    pub user_ids: Vec<String>,
    pub room: bool,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummaryView {
    pub replies: u32,
    pub latest_sender: Option<String>,
    pub latest_sender_name: Option<String>,
    pub latest_persona: Option<PersonaView>,
    pub latest_summary: Option<String>,
    pub latest_event_id: Option<String>,
    pub latest_timestamp: Option<u64>,
    pub latest_redacted: bool,
    pub latest_undecryptable: bool,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum SendState {
    Sending,
    Failed,
    Sent,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct TypingUser {
    pub user_id: String,
    pub display_name: Option<String>,
}

const TXN_PREFIX: &str = "txn:";

fn item_key(id: &TimelineEventItemId) -> String {
    match id {
        TimelineEventItemId::EventId(event_id) => event_id.to_string(),
        TimelineEventItemId::TransactionId(txn) => format!("{TXN_PREFIX}{txn}"),
    }
}

fn parse_item_key(key: &str) -> Result<TimelineEventItemId> {
    match key.strip_prefix(TXN_PREFIX) {
        Some(txn) => Ok(TimelineEventItemId::TransactionId(
            OwnedTransactionId::from(txn),
        )),
        None => EventId::parse(key)
            .map(TimelineEventItemId::EventId)
            .map_err(|e| Error::InvalidId(e.to_string())),
    }
}

pub(crate) fn parse_event_id(id: &str) -> Result<OwnedEventId> {
    EventId::parse(id).map_err(|e| Error::InvalidId(e.to_string()))
}

/// The per-message profile (and raw JSON for `m.poll.start`, whose SDK item carries no content)
/// of a loaded event, for the replies and threads that show it
#[derive(Clone, Debug, Default)]
struct RefInfo {
    persona: Option<PersonaView>,
    poll_raw: Option<serde_json::Value>,
}

type PersonaLookup<'a> = &'a dyn Fn(&EventId) -> RefInfo;

fn event_ref(event: &EventTimelineItem) -> RefInfo {
    let Some(raw) = event
        .latest_json()
        .or_else(|| event.original_json())
        .and_then(|raw| raw.deserialize_as_unchecked::<serde_json::Value>().ok())
    else {
        return RefInfo::default();
    };
    let persona = persona_in(raw.get("content"));
    let poll_raw = (raw.get("type").and_then(serde_json::Value::as_str) == Some("m.poll.start"))
        .then_some(raw);
    RefInfo { persona, poll_raw }
}

/// The thread replies the server counted when it sent the event. After new replies the SDK counts
/// the ones it has instead, which in a long thread is only the newest few.
fn bundled_replies(event: &EventTimelineItem) -> u32 {
    event
        .original_json()
        .and_then(|raw| {
            raw.get_field::<serde_json::Value>("unsigned")
                .ok()
                .flatten()
        })
        .and_then(|unsigned| replies_in(&unsigned))
        .unwrap_or_default()
}

fn replies_in(unsigned: &serde_json::Value) -> Option<u32> {
    let count = unsigned.pointer("/m.relations/m.thread/count")?.as_u64()?;
    u32::try_from(count).ok()
}

/// How many replies a thread has when this device only stored some of them: it was offline for the
/// middle of the thread, or stored the first message before anyone replied.
#[derive(Default)]
struct ThreadCounts {
    asked: HashMap<OwnedEventId, AskedThread>,
}

struct AskedThread {
    /// The server's answer; `None` until it came
    server: Option<u32>,
    /// What this device counted when it asked
    stored: u32,
    latest: Option<OwnedEventId>,
}

impl AskedThread {
    /// A thread this device has all replies of is never asked about again
    fn is_outdated(&self, stored: u32, latest: Option<&OwnedEventId>) -> bool {
        let Some(server) = self.server else {
            return false;
        };
        stored < self.stored || (stored < server && latest != self.latest.as_ref())
    }
}

fn thread_summary(event: &EventTimelineItem) -> Option<(u32, Option<&OwnedEventId>)> {
    let TimelineItemContent::MsgLike(msg_like) = event.content() else {
        return None;
    };
    let summary = msg_like.thread_summary.as_ref()?;
    let latest = match &summary.latest_event {
        TimelineDetails::Ready(latest) => match &latest.identifier {
            TimelineEventItemId::EventId(id) => Some(id),
            TimelineEventItemId::TransactionId(_) => None,
        },
        _ => None,
    };
    Some((summary.num_replies, latest))
}

impl ThreadCounts {
    /// The threads to ask the server about now
    fn outdated(&mut self, shown: &Vector<Arc<TimelineItem>>) -> Vec<OwnedEventId> {
        let mut ask = vec![];
        for event in shown.iter().filter_map(|item| item.as_event()) {
            let (Some(id), Some((stored, latest))) = (event.event_id(), thread_summary(event))
            else {
                continue;
            };
            let known = self.asked.get(id);
            if match known {
                Some(known) => known.is_outdated(stored, latest),
                None => stored != bundled_replies(event),
            } {
                let server = known.and_then(|known| known.server);
                self.asked.insert(
                    id.to_owned(),
                    AskedThread {
                        server,
                        stored,
                        latest: latest.cloned(),
                    },
                );
                ask.push(id.to_owned());
            }
        }
        ask
    }

    fn answered(&mut self, id: &EventId, count: u32) {
        if let Some(asked) = self.asked.get_mut(id) {
            asked.server = Some(count);
        }
    }

    fn replies(&self, item: &TimelineItem) -> Option<u32> {
        let event = item.as_event()?;
        let server = self.asked.get(event.event_id()?)?.server?;
        Some(thread_summary(event)?.0.max(server))
    }
}

/// Asks the server how many replies these threads have
async fn load_thread_counts(
    room: matrix_sdk::Room,
    roots: Vec<OwnedEventId>,
) -> Vec<(OwnedEventId, u32)> {
    let room = &room;
    futures_util::stream::iter(roots)
        .map(|root| async move {
            let request = get_room_event::v3::Request::new(room.room_id().to_owned(), root.clone());
            let response = room.client().send(request).await.ok()?;
            let unsigned = response.event.get_field("unsigned").ok().flatten()?;
            Some((root, replies_in(&unsigned)?))
        })
        .buffer_unordered(4)
        .filter_map(std::future::ready)
        .collect()
        .await
}

/// Personas and stable-poll payloads of referenced events that aren't in the timeline's items
type OutsidePersonas = HashMap<OwnedEventId, RefInfo>;

fn persona_lookup<'a>(
    items: &'a Vector<Arc<TimelineItem>>,
    outside: &'a OutsidePersonas,
) -> impl Fn(&EventId) -> RefInfo + 'a {
    move |event_id| match items
        .iter()
        .rev()
        .filter_map(|item| item.as_event())
        .find(|event| event.event_id() == Some(event_id))
    {
        Some(event) => event_ref(event),
        None => outside.get(event_id).cloned().unwrap_or_default(),
    }
}

const POLL_RELATIONS_LIMIT: u32 = 50;
const POLL_RELATIONS_MAX_PAGES: usize = 4;

fn is_stable_poll_event_type(event_type: Option<&str>) -> bool {
    event_type == Some("m.poll.start")
}

fn event_ts(event: &serde_json::Value) -> Option<MilliSecondsSinceUnixEpoch> {
    event
        .get("origin_server_ts")
        .and_then(serde_json::Value::as_u64)
        .and_then(UInt::new)
        .map(MilliSecondsSinceUnixEpoch)
}

fn compile_stable_poll(
    poll_sender: &UserId,
    initial: &PollContentBlock,
    related: &[serde_json::Value],
    own_user: Option<&UserId>,
) -> PollView {
    // Deduplicate by event_id; if any copy is redacted, keep the redacted one so it stays excluded.
    let mut by_id: HashMap<&str, &serde_json::Value> = HashMap::new();
    for event in related {
        let Some(id) = event.get("event_id").and_then(serde_json::Value::as_str) else {
            continue;
        };
        let redacted = event.pointer("/unsigned/redacted_because").is_some();
        match by_id.get(id) {
            Some(existing) if existing.pointer("/unsigned/redacted_because").is_some() => {}
            Some(_) if redacted => {
                by_id.insert(id, event);
            }
            None => {
                by_id.insert(id, event);
            }
            Some(_) => {}
        }
    }

    let mut end_time: Option<MilliSecondsSinceUnixEpoch> = None;
    for event in by_id.values() {
        if event.pointer("/unsigned/redacted_because").is_some() {
            continue;
        }
        if event.get("type").and_then(serde_json::Value::as_str) != Some("m.poll.end") {
            continue;
        }
        if event.get("sender").and_then(serde_json::Value::as_str) != Some(poll_sender.as_str()) {
            continue;
        }
        if let Some(ts) = event_ts(event) {
            end_time = Some(end_time.map_or(ts, |prev| prev.min(ts)));
        }
    }

    let mut latest_edit: Option<(MilliSecondsSinceUnixEpoch, PollContentBlock)> = None;
    for event in by_id.values() {
        if event.pointer("/unsigned/redacted_because").is_some() {
            continue;
        }
        if event.get("type").and_then(serde_json::Value::as_str) != Some("m.poll.start") {
            continue;
        }
        if event.get("sender").and_then(serde_json::Value::as_str) != Some(poll_sender.as_str()) {
            continue;
        }
        if event
            .pointer("/content/m.relates_to/rel_type")
            .and_then(serde_json::Value::as_str)
            != Some("m.replace")
        {
            continue;
        }
        let Some(ts) = event_ts(event) else {
            continue;
        };
        if end_time.is_some_and(|end| ts > end) {
            continue;
        }
        let Some(block) = parse_stable_poll(event.pointer("/content/m.new_content")) else {
            continue;
        };
        if latest_edit.as_ref().is_none_or(|(prev, _)| ts >= *prev) {
            latest_edit = Some((ts, block));
        }
    }
    let active = latest_edit.as_ref().map_or(initial, |(_, block)| block);

    let mut responses: Vec<(OwnedUserId, MilliSecondsSinceUnixEpoch, Vec<String>)> = Vec::new();
    for event in by_id.values() {
        if event.pointer("/unsigned/redacted_because").is_some() {
            continue;
        }
        if event.get("type").and_then(serde_json::Value::as_str) != Some("m.poll.response") {
            continue;
        }
        if event
            .pointer("/content/m.relates_to/rel_type")
            .and_then(serde_json::Value::as_str)
            != Some("m.reference")
        {
            continue;
        }
        let Some(sender) = event
            .get("sender")
            .and_then(serde_json::Value::as_str)
            .and_then(|s| OwnedUserId::try_from(s).ok())
        else {
            continue;
        };
        let Some(ts) = event_ts(event) else {
            continue;
        };
        let Some(raw_selections) = event
            .pointer("/content/m.selections")
            .and_then(serde_json::Value::as_array)
        else {
            continue;
        };
        let selections: Vec<String> = raw_selections
            .iter()
            .filter_map(|v| v.as_str().map(ToOwned::to_owned))
            .collect();
        responses.push((sender, ts, selections));
    }

    let data = responses
        .iter()
        .map(|(sender, ts, selections)| PollResponseData {
            sender,
            origin_server_ts: *ts,
            selections,
        });
    let compiled = compile_poll_results(active, data, end_time);
    let votes: HashMap<String, HashSet<OwnedUserId>> = compiled
        .into_iter()
        .map(|(answer, voters)| {
            (
                answer.to_owned(),
                voters.into_iter().map(ToOwned::to_owned).collect(),
            )
        })
        .collect();
    poll_view_from_block(active, Some(&votes), own_user, end_time.is_some())
}

type PollLoadJob = (
    OwnedEventId,
    OwnedUserId,
    PollContentBlock,
    Vec<serde_json::Value>,
);

#[derive(Default)]
struct StablePolls {
    asked: HashSet<OwnedEventId>,
    views: HashMap<OwnedEventId, PollView>,
    meta: HashMap<OwnedEventId, (OwnedUserId, PollContentBlock)>,
    live: HashMap<OwnedEventId, Vec<serde_json::Value>>,
}

impl StablePolls {
    fn outdated(&mut self, items: &Vector<Arc<TimelineItem>>) -> Vec<PollLoadJob> {
        let mut jobs = Vec::new();
        for item in items {
            let Some(event) = item.as_event() else {
                continue;
            };
            let TimelineItemContent::MsgLike(msg_like) = event.content() else {
                continue;
            };
            if !matches!(&msg_like.kind, MsgLikeKind::Other(o) if is_stable_poll_event_type(Some(&o.event_type().to_string())))
            {
                continue;
            }
            let Some(id) = event.event_id() else {
                continue;
            };
            let Some(raw) = event
                .original_json()
                .or_else(|| event.latest_json())
                .and_then(|r| r.deserialize_as_unchecked::<serde_json::Value>().ok())
            else {
                continue;
            };
            let Some(block) = parse_stable_poll(raw.get("content")) else {
                continue;
            };
            self.meta
                .entry(id.to_owned())
                .or_insert_with(|| (event.sender().to_owned(), block.clone()));
            if self.asked.insert(id.to_owned()) {
                let extra = self.live.get(id).cloned().unwrap_or_default();
                jobs.push((id.to_owned(), event.sender().to_owned(), block, extra));
            }
        }
        jobs
    }

    fn record_live(&mut self, poll_id: &EventId, raw: serde_json::Value) -> Option<PollLoadJob> {
        let entry = self.live.entry(poll_id.to_owned()).or_default();
        if let Some(ev_id) = raw.get("event_id").and_then(serde_json::Value::as_str) {
            entry.retain(|e| e.get("event_id").and_then(serde_json::Value::as_str) != Some(ev_id));
        }
        entry.push(raw);
        let extra = entry.clone();
        let (sender, block) = self.meta.get(poll_id)?;
        Some((poll_id.to_owned(), sender.clone(), block.clone(), extra))
    }

    fn poll_view(&self, item: &TimelineItem) -> Option<&PollView> {
        let id = item.as_event()?.event_id()?;
        self.views.get(id)
    }
}

async fn load_stable_poll(
    room: matrix_sdk::Room,
    poll_id: OwnedEventId,
    sender: OwnedUserId,
    initial: PollContentBlock,
    extra: Vec<serde_json::Value>,
    own_user: Option<OwnedUserId>,
) -> (OwnedEventId, PollView) {
    let mut related = Vec::new();
    if let Ok((cache, _drop)) = crate::rooms::event_cache_of(&room).await {
        if let Ok(events) = cache
            .find_event_relations(
                &poll_id,
                Some(vec![RelationType::Reference, RelationType::Replacement]),
            )
            .await
        {
            for ev in events {
                if let Ok(raw) = ev.raw().deserialize_as_unchecked::<serde_json::Value>() {
                    related.push(raw);
                }
            }
        }
    }
    let mut from = None;
    for _ in 0..POLL_RELATIONS_MAX_PAGES {
        let opts = RelationsOptions {
            from,
            limit: Some(UInt::from(POLL_RELATIONS_LIMIT)),
            include_relations: IncludeRelations::AllRelations,
            ..Default::default()
        };
        let Ok(page) = room.relations(poll_id.clone(), opts).await else {
            break;
        };
        for ev in page.chunk {
            if let Ok(raw) = ev.raw().deserialize_as_unchecked::<serde_json::Value>() {
                related.push(raw);
            }
        }
        from = page.next_batch_token;
        if from.is_none() {
            break;
        }
    }
    related.extend(extra);
    let view = compile_stable_poll(&sender, &initial, &related, own_user.as_deref());
    (poll_id, view)
}

fn referenced_events(items: &Vector<Arc<TimelineItem>>) -> Vec<OwnedEventId> {
    let loaded: HashSet<&EventId> = items
        .iter()
        .filter_map(|item| item.as_event()?.event_id())
        .collect();
    items
        .iter()
        .filter_map(|item| item.as_event()?.content().as_msglike())
        .flat_map(|msg_like| {
            let thread_latest = msg_like
                .thread_summary
                .as_ref()
                .and_then(|summary| match &summary.latest_event {
                    TimelineDetails::Ready(event) => match &event.identifier {
                        TimelineEventItemId::EventId(id) => Some(id.clone()),
                        TimelineEventItemId::TransactionId(_) => None,
                    },
                    _ => None,
                });
            let replied = msg_like.in_reply_to.as_ref().map(|d| d.event_id.clone());
            thread_latest.into_iter().chain(replied)
        })
        .filter(|id| !loaded.contains(&**id))
        .collect()
}

/// Reads the personas of referenced events from the event cache (no request)
async fn load_outside_personas(
    room: &matrix_sdk::Room,
    items: &Vector<Arc<TimelineItem>>,
    known: &mut OutsidePersonas,
) {
    let missing: Vec<OwnedEventId> = referenced_events(items)
        .into_iter()
        .filter(|id| !known.contains_key(id))
        .collect();
    if missing.is_empty() {
        return;
    }
    let Ok((cache, _handles)) = crate::rooms::event_cache_of(room).await else {
        return;
    };
    for id in missing {
        let Ok(Some(event)) = cache.find_event(&id).await else {
            continue;
        };
        let info = event
            .raw()
            .deserialize_as_unchecked::<serde_json::Value>()
            .ok()
            .map(|raw| {
                let persona = persona_in(raw.get("content"));
                let poll_raw = (raw.get("type").and_then(serde_json::Value::as_str)
                    == Some("m.poll.start"))
                .then_some(raw);
                RefInfo { persona, poll_raw }
            })
            .unwrap_or_default();
        known.insert(id, info);
    }
}

/// The body of a message, to find the persona a local echo was sent with
fn local_body(event: &EventTimelineItem) -> Option<&str> {
    match event.content() {
        TimelineItemContent::MsgLike(msg_like) => match &msg_like.kind {
            MsgLikeKind::Message(message) => Some(message.body()),
            MsgLikeKind::Sticker(sticker) => Some(sticker.content().body.as_str()),
            _ => None,
        },
        _ => None,
    }
}

fn event_entry(
    id: String,
    event: &EventTimelineItem,
    own_user: Option<&OwnedUserId>,
    personas: PersonaLookup<'_>,
) -> TimelineEntry {
    let (sender_name, sender_avatar) = match event.sender_profile() {
        TimelineDetails::Ready(profile) => (
            profile.display_name.clone(),
            profile.avatar_url.as_ref().map(ToString::to_string),
        ),
        _ => (None, None),
    };
    let msg_like = match event.content() {
        TimelineItemContent::MsgLike(msg_like) => Some(msg_like),
        _ => None,
    };
    let edited =
        msg_like.is_some_and(|m| matches!(&m.kind, MsgLikeKind::Message(msg) if msg.is_edited()));
    let reactions = event
        .reactions()
        .iter()
        .map(|(key, senders)| Reaction {
            key: key.clone(),
            count: senders.len(),
            mine: own_user.is_some_and(|own| senders.contains_key(own)),
            senders: senders.keys().map(ToString::to_string).collect(),
        })
        .collect();
    let raw: Option<serde_json::Value> = event
        .latest_json()
        .or_else(|| event.original_json())
        .and_then(|raw| raw.deserialize_as_unchecked().ok());
    let mentions = raw
        .as_ref()
        .and_then(|r| r.pointer("/content/m.mentions"))
        .map(|m| MentionsView {
            user_ids: m
                .get("user_ids")
                .and_then(serde_json::Value::as_array)
                .map(|ids| {
                    ids.iter()
                        .filter_map(|v| v.as_str().map(ToOwned::to_owned))
                        .collect()
                })
                .unwrap_or_default(),
            room: m
                .get("room")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false),
        });
    let read_by = event
        .read_receipts()
        .iter()
        .map(|(user, receipt)| ReadReceiptView {
            user_id: user.to_string(),
            timestamp: receipt.ts.map(|ts| u64::from(ts.0)),
        })
        .collect();
    let send_state = event.send_state().map(|state| match state {
        EventSendState::NotSentYet { .. } => SendState::Sending,
        EventSendState::SendingFailed { .. } => SendState::Failed,
        EventSendState::Sent { .. } => SendState::Sent,
    });
    let send_error = match event.send_state() {
        Some(EventSendState::SendingFailed { error, .. }) => Some(send_error_text(error)),
        _ => None,
    };
    let persona = match &raw {
        Some(raw) => persona_in(raw.get("content")),
        // A local echo has no event yet: use the persona this device sent it with
        None => local_body(event).and_then(crate::personas::sent_persona),
    };
    let mut content = content_with_fallback(
        event.content(),
        own_user.map(|u| u.as_ref()),
        raw.as_ref(),
        persona.as_ref().and_then(PersonaView::fallback_name),
    );
    if raw.is_none() {
        crate::content::restore_sent_spoiler(&mut content);
    }
    let link_previews = match &content {
        EntryContent::Text { .. } | EntryContent::Notice { .. } | EntryContent::Emote { .. }
            if event.is_local_echo() =>
        {
            Some(vec![])
        }
        EntryContent::Text { body, masked, .. }
        | EntryContent::Notice { body, masked, .. }
        | EntryContent::Emote { body, masked, .. } => {
            let original: Option<serde_json::Value> = event
                .original_json()
                .and_then(|raw| raw.deserialize_as_unchecked().ok());
            let shown = masked.as_ref().unwrap_or(body);
            crate::link_previews::bundled(raw.as_ref(), original.as_ref(), shown)
        }
        _ => None,
    };
    TimelineEntry::Event {
        id,
        item_key: item_key(&event.identifier()),
        event_id: event.event_id().map(ToString::to_string),
        sender: event.sender().to_string(),
        sender_name,
        sender_avatar,
        persona,
        timestamp: u64::from(event.timestamp().0),
        is_own: event.is_own(),
        // The SDK doesn't know galleries or stable polls; `edit_caption` and poll edits handle them once sent
        is_editable: event.is_editable()
            || (event.is_own()
                && event.event_id().is_some()
                && matches!(
                    content,
                    EntryContent::Gallery { .. } | EntryContent::Poll { .. }
                )),
        content,
        in_reply_to: msg_like.and_then(|m| m.in_reply_to.as_ref()).map(|details| {
            let info = personas(&details.event_id);
            reply_preview_with_raw(details, info.persona, info.poll_raw.as_ref())
        }),
        thread_root: msg_like
            .and_then(|m| m.thread_root.as_ref())
            .map(ToString::to_string),
        thread: msg_like
            .and_then(|m| m.thread_summary.as_ref())
            .map(|summary| {
                let latest = match &summary.latest_event {
                    TimelineDetails::Ready(event) => Some(event),
                    _ => None,
                };
                let latest_info = latest.and_then(|e| match &e.identifier {
                    TimelineEventItemId::EventId(id) => Some(personas(id)),
                    TimelineEventItemId::TransactionId(_) => None,
                });
                let latest_persona = latest_info.as_ref().and_then(|i| i.persona.clone());
                let latest_raw = latest_info.as_ref().and_then(|i| i.poll_raw.as_ref());
                ThreadSummaryView {
                    replies: summary.num_replies.max(bundled_replies(event)),
                    latest_sender: latest.map(|e| e.sender.to_string()),
                    latest_sender_name: latest_persona
                        .as_ref()
                        .and_then(|p| p.display_name.clone())
                        .or_else(|| {
                            latest.and_then(|e| match &e.sender_profile {
                                TimelineDetails::Ready(profile) => profile.display_name.clone(),
                                _ => None,
                            })
                        }),
                    latest_summary: latest.map(|e| {
                        crate::content::summary_of_with_raw(
                            &e.content,
                            latest_raw,
                            latest_persona.as_ref().and_then(PersonaView::fallback_name),
                        )
                    }),
                    latest_persona,
                    latest_event_id: latest.and_then(|e| match &e.identifier {
                        TimelineEventItemId::EventId(id) => Some(id.to_string()),
                        TimelineEventItemId::TransactionId(_) => None,
                    }),
                    latest_timestamp: latest.map(|e| u64::from(e.timestamp.0)),
                    latest_redacted: latest.is_some_and(|e| {
                        matches!(&e.content, TimelineItemContent::MsgLike(m) if matches!(m.kind, MsgLikeKind::Redacted))
                    }),
                    latest_undecryptable: latest.is_some_and(|e| {
                        matches!(&e.content, TimelineItemContent::MsgLike(m) if matches!(m.kind, MsgLikeKind::UnableToDecrypt(_)))
                    }),
                }
            }),
        edited,
        forwarded: event
            .original_json()
            .and_then(|raw| raw.get_field::<serde_json::Value>("content").ok().flatten())
            .is_some_and(|content| crate::room_admin::is_forwarded(&content)),
        reactions,
        send_state,
        read_by,
        mentions,
        send_error,
        link_previews,
        custom_content: event
            .original_json()
            .or_else(|| event.latest_json())
            .and_then(|raw| raw.get_field::<serde_json::Value>("content").ok().flatten())
            .and_then(|content| custom_content(&content)),
        shield: ShieldView::of(event.get_shield(false)),
        group: None,
        grouped: false,
        member_group: None,
        member_summary: None,
    }
}

/// How serious a message's encryption warning is
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ShieldColor {
    /// The sender can't be trusted (a forged or mismatched sender, a sender in clear text)
    Red,
    /// The sender isn't verified
    Grey,
}

/// Why a message gets a shield
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum ShieldCode {
    /// Not enough is known to check who sent it
    AuthenticityNotGuaranteed,
    /// The sending device isn't known yet
    UnknownDevice,
    /// The sending device isn't signed by its owner
    UnsignedDevice,
    /// The sender isn't verified
    UnverifiedIdentity,
    /// The sender was verified before but changed their identity
    VerificationViolation,
    /// The sender isn't the owner of the device that encrypted it
    MismatchedSender,
    /// Not encrypted although the room is
    SentInClear,
}

/// The encryption warning to show on a message
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ShieldView {
    pub color: ShieldColor,
    pub code: ShieldCode,
}

impl ShieldView {
    fn of(state: TimelineEventShieldState) -> Option<Self> {
        let (color, code) = match state {
            TimelineEventShieldState::None => return None,
            TimelineEventShieldState::Red { code } => (ShieldColor::Red, code),
            TimelineEventShieldState::Grey { code } => (ShieldColor::Grey, code),
        };
        use TimelineEventShieldStateCode as Code;
        let code = match code {
            Code::AuthenticityNotGuaranteed => ShieldCode::AuthenticityNotGuaranteed,
            Code::UnknownDevice => ShieldCode::UnknownDevice,
            Code::UnsignedDevice => ShieldCode::UnsignedDevice,
            Code::UnverifiedIdentity => ShieldCode::UnverifiedIdentity,
            Code::VerificationViolation => ShieldCode::VerificationViolation,
            Code::MismatchedSender => ShieldCode::MismatchedSender,
            Code::SentInClear => ShieldCode::SentInClear,
        };
        Some(ShieldView { color, code })
    }
}

/// The top-level keys of event content that someone else's namespace owns, like
/// `xyz.mudrix.gif`: they hold a dot, but neither Matrix's `m.` nor its `org.matrix.` unstable
/// prefix (the voice message blocks would only repeat their waveform).
fn custom_content(content: &serde_json::Value) -> Option<serde_json::Value> {
    let custom: serde_json::Map<String, serde_json::Value> = content
        .as_object()?
        .iter()
        .filter(|(key, _)| {
            key.contains('.') && !key.starts_with("m.") && !key.starts_with("org.matrix.")
        })
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    (!custom.is_empty()).then_some(serde_json::Value::Object(custom))
}

/// Whether message content is a gallery (MSC4274)
fn is_gallery(content: &serde_json::Value) -> bool {
    content
        .get("msgtype")
        .and_then(serde_json::Value::as_str)
        .is_some_and(|msgtype| crate::content::GALLERY_MSGTYPES.contains(&msgtype))
}

/// Adds `extra` (an object) to message content under keys it doesn't have yet, so what a
/// caller sends along can never replace the message itself.
fn merge_extra(
    content: &mut serde_json::Map<String, serde_json::Value>,
    extra: Option<serde_json::Value>,
) {
    if let Some(serde_json::Value::Object(extra)) = extra {
        for (key, value) in extra {
            content.entry(key).or_insert(value);
        }
    }
}

/// The homeserver's explanation when it has one
fn send_error_text(error: &matrix_sdk::Error) -> String {
    use matrix_sdk::ruma::api::error::{ErrorBody, StandardErrorBody};
    match error.as_client_api_error().map(|e| &e.body) {
        Some(ErrorBody::Standard(StandardErrorBody { message, .. })) if !message.is_empty() => {
            message.clone()
        }
        _ => error.to_string(),
    }
}

impl TimelineEntry {
    fn from_item(
        item: &TimelineItem,
        own_user: Option<&OwnedUserId>,
        personas: PersonaLookup<'_>,
    ) -> Self {
        let id = item.unique_id().0.clone();
        match item.kind() {
            TimelineItemKind::Event(event) => event_entry(id, event, own_user, personas),
            TimelineItemKind::Virtual(VirtualTimelineItem::DateDivider(ts)) => {
                TimelineEntry::DateDivider {
                    id,
                    timestamp: u64::from(ts.0),
                }
            }
            TimelineItemKind::Virtual(VirtualTimelineItem::ReadMarker) => {
                TimelineEntry::ReadMarker { id }
            }
            TimelineItemKind::Virtual(_) => TimelineEntry::TimelineStart { id },
        }
    }
}

fn item_id(item: &TimelineItem) -> &str {
    &item.unique_id().0
}

// SDK workaround: when the server leaves `unsigned.transaction_id` off our own remote echo,
// matrix-sdk-ui keeps the pending local echo next to it and the message shows twice. Pair them
// here: the remote event takes the local echo's id (so the row keeps its key) and the local echo
// is hidden. Drop once the SDK matches these itself.
#[derive(Default)]
struct Echoes {
    /// The order items were first seen in, so a remote echo only pairs with an earlier send
    seen: HashMap<String, u64>,
    next: u64,
    remote_to_local: HashMap<String, String>,
    /// Local echoes that a remote event now stands in for
    hidden: HashSet<String>,
}

const ECHO_WINDOW_MS: u64 = 5 * 60 * 1000;

type EchoKey = (Option<serde_json::Value>, Option<String>, Option<String>);

fn echo_key(entry: &TimelineEntry) -> Option<EchoKey> {
    match entry {
        TimelineEntry::Event {
            content,
            thread_root,
            in_reply_to,
            ..
        } => Some((
            serde_json::to_value(content).ok(),
            thread_root.clone(),
            in_reply_to.as_ref().map(reply_event_id),
        )),
        _ => None,
    }
}

fn reply_event_id(reply: &ReplyPreview) -> String {
    match reply {
        ReplyPreview::Ready { event_id, .. }
        | ReplyPreview::Unavailable { event_id }
        | ReplyPreview::Pending { event_id } => event_id.clone(),
    }
}

impl Echoes {
    fn entry(
        &self,
        item: &TimelineItem,
        own: Option<&OwnedUserId>,
        personas: PersonaLookup<'_>,
    ) -> TimelineEntry {
        let mut entry = TimelineEntry::from_item(item, own, personas);
        let real = item_id(item);
        if let TimelineEntry::Event {
            id,
            content,
            send_state,
            ..
        } = &mut entry
        {
            if let Some(local) = self.remote_to_local.get(real) {
                *id = local.clone();
            } else if send_state.is_some() && self.hidden.contains(real) {
                // Hidden by every client; its own key so it never collides with the remote row
                *id = format!("{real}:echo");
                *content = EntryContent::Other;
            }
        }
        entry
    }

    /// Pairs pending local echoes with own remote events that arrived after them with the same
    /// content; returns the indices of the items whose entries changed
    fn pair(
        &mut self,
        shown: &Vector<Arc<TimelineItem>>,
        own: Option<&OwnedUserId>,
        personas: PersonaLookup<'_>,
    ) -> Vec<usize> {
        let mut index_of = HashMap::with_capacity(shown.len());
        for (index, item) in shown.iter().enumerate() {
            index_of.insert(item_id(item), index);
            if !self.seen.contains_key(item_id(item)) {
                self.seen.insert(item_id(item).to_owned(), self.next);
                self.next += 1;
            }
        }
        let mut changed = vec![];
        // A hidden local echo that became a remote event itself was a separate message after all:
        // give both rows their own ids back
        let split: Vec<(String, String)> = self
            .remote_to_local
            .iter()
            .filter(|(_, local)| {
                index_of.get(local.as_str()).is_some_and(|&index| {
                    shown[index]
                        .as_event()
                        .is_some_and(|event| event.send_state().is_none())
                })
            })
            .map(|(remote, local)| (remote.clone(), local.clone()))
            .collect();
        for (remote, local) in split {
            self.remote_to_local.remove(&remote);
            self.hidden.remove(&local);
            changed.extend(index_of.get(remote.as_str()));
            changed.extend(index_of.get(local.as_str()));
        }
        for local in 0..shown.len() {
            let local_id = item_id(&shown[local]);
            let Some(event) = shown[local].as_event() else {
                continue;
            };
            // A failed send stays visible: until it is retried or deleted the send queue waits on it
            if self.hidden.contains(local_id)
                || !matches!(
                    event.send_state(),
                    Some(EventSendState::NotSentYet { .. } | EventSendState::Sent { .. })
                )
            {
                continue;
            }
            let entry = TimelineEntry::from_item(&shown[local], own, personas);
            let TimelineEntry::Event { timestamp, .. } = entry else {
                continue;
            };
            let key = echo_key(&entry);
            let local_seen = self.seen[local_id];
            let found = (0..shown.len()).find(|&remote| {
                let real = item_id(&shown[remote]);
                let Some(candidate) = shown[remote].as_event() else {
                    return false;
                };
                if !candidate.is_own()
                    || candidate.send_state().is_some()
                    || self.seen[real] <= local_seen
                    || self.remote_to_local.contains_key(real)
                {
                    return false;
                }
                let remote_entry = TimelineEntry::from_item(&shown[remote], own, personas);
                matches!(&remote_entry, TimelineEntry::Event { timestamp: ts, .. }
                    if ts + ECHO_WINDOW_MS >= timestamp)
                    && echo_key(&remote_entry) == key
            });
            if let Some(remote) = found {
                self.remote_to_local
                    .insert(item_id(&shown[remote]).to_owned(), local_id.to_owned());
                self.hidden.insert(local_id.to_owned());
                changed.push(local);
                changed.push(remote);
            }
        }
        changed
    }
}

pub(crate) fn diff_values<T>(diff: &VectorDiff<T>, mut each: impl FnMut(&T)) {
    match diff {
        VectorDiff::Append { values } | VectorDiff::Reset { values } => {
            values.iter().for_each(each)
        }
        VectorDiff::PushFront { value }
        | VectorDiff::PushBack { value }
        | VectorDiff::Insert { value, .. }
        | VectorDiff::Set { value, .. } => each(value),
        _ => {}
    }
}

impl TimelineEntry {
    fn with_call(mut self, tile: Option<&crate::call_history::CallHistoryView>) -> Self {
        if let (TimelineEntry::Event { content, .. }, Some(tile)) = (&mut self, tile) {
            *content = EntryContent::Call { call: tile.clone() };
        }
        self
    }

    fn with_replies(mut self, count: Option<u32>) -> Self {
        if let (
            TimelineEntry::Event {
                thread: Some(thread),
                ..
            },
            Some(count),
        ) = (&mut self, count)
        {
            thread.replies = count;
        }
        self
    }

    fn with_poll(mut self, poll: Option<&PollView>) -> Self {
        if let (
            TimelineEntry::Event {
                content: EntryContent::Poll { poll: current },
                ..
            },
            Some(poll),
        ) = (&mut self, poll)
        {
            *current = poll.clone();
        }
        self
    }

    /// `running`: the room's live locations; a share that isn't one of them is over
    fn with_live_location(mut self, running: &[LiveLocationView]) -> Self {
        if let TimelineEntry::Event {
            content: EntryContent::LiveLocation { share },
            ..
        } = &mut self
        {
            if let Some(found) = running.iter().find(|r| r.event_id == share.event_id) {
                *share = found.clone();
            }
        }
        self
    }

    /// `None` keeps the receipts the SDK has
    fn with_readers(mut self, readers: Option<&[ReadReceiptView]>) -> Self {
        if let (TimelineEntry::Event { read_by, .. }, Some(readers)) = (&mut self, readers) {
            *read_by = readers.to_vec();
        }
        self
    }
}

/// A live timeline of one room. Keep it alive as long as the room is shown.
pub struct RoomTimeline {
    /// Replaced by a fresh SDK timeline when its updates end (see `watch`); shared with the kept
    /// timeline of the room, if any
    current: Arc<Mutex<Arc<Timeline>>>,
    /// Held while paginating, so two loads of older history don't race (shared with the cached
    /// thread timeline the view reuses)
    paginating: Arc<tokio::sync::Mutex<()>>,
    /// The messages around the read marker while those are shown instead of the live timeline
    /// (a room opened at its first unread message)
    focused: tokio::sync::watch::Sender<Option<Arc<Timeline>>>,
    around_marker: AroundMarker,
    room: matrix_sdk::Room,
    kind: TimelineKind,
    own_user: Option<OwnedUserId>,
    thread_root: Option<OwnedEventId>,
    /// Wakes the room's row in the room list after it was marked read here
    row_changed: tokio::sync::broadcast::Sender<matrix_sdk::ruma::OwnedRoomId>,
    server_previews: crate::link_previews::ServerPreviews,
    /// What the app shows (`set_display`); until it says, entries go out as they are
    display: tokio::sync::watch::Sender<Option<TimelineDisplay>>,
    /// For a room opened with unread messages: the read marker then, and what followed it
    unread: Option<UnreadSince>,
    /// Server-side thread counts and latest replies kept current across sync gaps
    threads: Arc<crate::server_threads::RoomThreads>,
    /// Running file uploads keyed by caller-supplied cancel token
    uploads: Mutex<crate::media_download::Downloads>,
    /// The live locations shared in the room now, kept current while the timeline is watched
    live_locations: Arc<tokio::sync::watch::Sender<Vec<LiveLocationView>>>,
}

struct UnreadSince {
    marker: OwnedEventId,
    start: UnreadStart,
}

/// Where the unread messages started when the room was opened
#[derive(Clone, Debug, Default, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct UnreadStart {
    /// The first unread message; missing if it couldn't be loaded yet
    pub event_id: Option<String>,
    pub timestamp: Option<u64>,
    /// How many messages from others are unread
    pub count: u64,
    /// There may be more than `count`, as not all of them are loaded
    pub more: bool,
}

/// What `watch_shown` streams: the diffs of whichever timeline is shown
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ShownUpdate {
    pub diffs: Vec<ListDiff<TimelineEntry>>,
    /// False while it shows the messages around the read marker
    pub live: bool,
    /// In the first update: the first unread entry to open at; without it, open at the bottom
    pub open_at: Option<String>,
}

/// With fewer unread messages than this the room opens at the bottom, where they all show
const STAY_AT_BOTTOM_UNREAD: usize = 6;
/// Events loaded around the read marker when a room opens there
const UNREAD_CONTEXT: u16 = 60;
/// Events loaded around a message the app jumps to
const EVENT_CONTEXT: u16 = 40;
/// Events looked at around a read marker on a thread reply to find one outside the thread
const CONTEXT_OF_REPLY: u32 = 100;
/// Pages of the live timeline loaded at most to find the read marker before opening around it
const UNREAD_ROUNDS: usize = 4;

/// Each `paginate_back` loads until at least this many more items show, or the start
const MIN_NEW_ITEMS: usize = 10;
const MAIN_ROUNDS: usize = 10;
const MAX_MAIN_BATCH: u16 = 200;
const THREAD_ROUNDS: usize = 40;
const THREAD_PAGE: u16 = 30;
/// How long a loaded message may take to show up in its timeline
const SHOWN_TIMEOUT: Duration = Duration::from_secs(2);
/// A prefetched thread loads a page when fewer items than this are already there
const PREFETCHED_ITEMS: usize = 20;
/// Recently opened or prefetched threads kept, so reopening one shows it at once
const CACHED_THREADS: usize = 4;
const PREFETCHING_THREADS: usize = 3;
/// Recently opened rooms whose timelines are kept, so going back to one shows it at once
const KEPT_ROOMS: usize = 8;
/// A room scrolled back further than this is built again, from its newest messages
const MAX_KEPT_ITEMS: usize = 500;

struct CachedThread {
    room_id: OwnedRoomId,
    root: OwnedEventId,
    timeline: Arc<Timeline>,
    paginating: Arc<tokio::sync::Mutex<()>>,
}

/// The SDK timelines of the last few threads, newest first
pub(crate) struct ThreadTimelines {
    recent: Mutex<VecDeque<CachedThread>>,
    prefetching: tokio::sync::Semaphore,
}

impl Default for ThreadTimelines {
    fn default() -> Self {
        Self {
            recent: Mutex::new(VecDeque::new()),
            prefetching: tokio::sync::Semaphore::new(PREFETCHING_THREADS),
        }
    }
}

impl ThreadTimelines {
    fn get(
        &self,
        room_id: &RoomId,
        root: &EventId,
    ) -> Option<(Arc<Timeline>, Arc<tokio::sync::Mutex<()>>)> {
        let mut recent = self.recent.lock().unwrap_or_else(PoisonError::into_inner);
        let index = recent
            .iter()
            .position(|cached| cached.room_id == room_id && cached.root == root)?;
        let cached = recent.remove(index)?;
        let found = (cached.timeline.clone(), cached.paginating.clone());
        recent.push_front(cached);
        Some(found)
    }

    fn insert(
        &self,
        room_id: &RoomId,
        root: &EventId,
        timeline: Timeline,
    ) -> (Arc<Timeline>, Arc<tokio::sync::Mutex<()>>) {
        if let Some(found) = self.get(room_id, root) {
            return found;
        }
        let cached = CachedThread {
            room_id: room_id.to_owned(),
            root: root.to_owned(),
            timeline: Arc::new(timeline),
            paginating: Arc::default(),
        };
        let found = (cached.timeline.clone(), cached.paginating.clone());
        let mut recent = self.recent.lock().unwrap_or_else(PoisonError::into_inner);
        recent.push_front(cached);
        recent.truncate(CACHED_THREADS);
        found
    }
}

/// The live timeline of a room, kept after the room was left
#[derive(Clone)]
struct KeptRoom {
    room_id: OwnedRoomId,
    current: Arc<Mutex<Arc<Timeline>>>,
    paginating: Arc<tokio::sync::Mutex<()>>,
    around_marker: AroundMarker,
}

/// The messages around the read marker a room last opened at, with that marker
type AroundMarker = Arc<Mutex<Option<(OwnedEventId, Arc<Timeline>)>>>;

impl KeptRoom {
    fn new(room_id: &RoomId, timeline: Timeline) -> Self {
        Self {
            room_id: room_id.to_owned(),
            current: Arc::new(Mutex::new(Arc::new(timeline))),
            paginating: Arc::default(),
            around_marker: Arc::default(),
        }
    }

    fn timeline(&self) -> Arc<Timeline> {
        self.current
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// The messages around `marker` with the first unread one, those of the last visit if it
    /// opened there too
    async fn around(
        &self,
        room: &matrix_sdk::Room,
        marker: &EventId,
    ) -> Option<(Arc<Timeline>, UnreadStart)> {
        let kept = self
            .around_marker
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        if let Some((at, timeline)) = kept {
            if at == marker {
                if let Some(start) = unread_start_after(&timeline, marker).await {
                    return Some((timeline, start));
                }
            }
        }
        let (timeline, start) = first_unread(room, marker).await.ok().flatten()?;
        let timeline = Arc::new(timeline);
        *self
            .around_marker
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some((marker.to_owned(), timeline.clone()));
        Some((timeline, start))
    }
}

/// The timelines of the last few rooms, newest first. They stay up to date in the background.
#[derive(Default)]
pub(crate) struct RoomTimelines(Mutex<VecDeque<KeptRoom>>);

impl RoomTimelines {
    fn take(&self, room_id: &RoomId) -> Option<KeptRoom> {
        let mut recent = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let index = recent.iter().position(|kept| kept.room_id == room_id)?;
        recent.remove(index)
    }

    fn keep(&self, kept: KeptRoom) {
        let mut recent = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        recent.retain(|other| other.room_id != kept.room_id);
        recent.push_front(kept);
        recent.truncate(KEPT_ROOMS);
    }

    async fn open(&self, room: &matrix_sdk::Room) -> Result<KeptRoom> {
        let kept = match self.take(room.room_id()) {
            Some(kept) if kept.timeline().items().await.len() <= MAX_KEPT_ITEMS => kept,
            _ => KeptRoom::new(
                room.room_id(),
                build_timeline(room, &TimelineKind::Main).await?,
            ),
        };
        self.keep(kept.clone());
        Ok(kept)
    }
}

/// Which part of a room a timeline shows
#[derive(Clone, Debug)]
pub enum TimelineKind {
    /// The main timeline, without thread replies
    Main,
    Thread {
        root_event_id: String,
    },
    Pinned,
    /// Around one event (jump to a message), loading both ways from there
    Event {
        event_id: String,
    },
    /// The main timeline, opened at the first unread message
    Unread,
}

impl MudrixClient {
    pub async fn timeline(&self, room_id: &str) -> Result<RoomTimeline> {
        self.timeline_of(room_id, TimelineKind::Main).await
    }

    pub async fn timeline_of(&self, room_id: &str, kind: TimelineKind) -> Result<RoomTimeline> {
        let room = self.room(room_id)?;
        // An open room gets its full state (pinned events, ...) instead of the room list's subset
        if matches!(kind, TimelineKind::Main | TimelineKind::Unread) {
            if let Ok(sync) = self.sync_service() {
                sync.room_list_service()
                    .set_room_subscriptions(&[room.room_id()])
                    .await;
            }
        }
        let mut unread_at = (None, None);
        let mut around_marker = AroundMarker::default();
        let (current, paginating, thread_root) = match &kind {
            TimelineKind::Thread { root_event_id } => {
                let root = parse_event_id(root_event_id)?;
                let cached = self.thread_timelines.get(room.room_id(), &root);
                let (timeline, paginating) = match cached {
                    Some(found) => found,
                    None => {
                        let timeline = build_timeline(&room, &kind).await?;
                        self.thread_timelines
                            .insert(room.room_id(), &root, timeline)
                    }
                };
                (Arc::new(Mutex::new(timeline)), paginating, Some(root))
            }
            TimelineKind::Main | TimelineKind::Unread => {
                let kept = self.room_timelines.open(&room).await?;
                if matches!(kind, TimelineKind::Unread) {
                    unread_at = at_read_marker(&room, &kept).await;
                }
                around_marker = kept.around_marker;
                (kept.current, kept.paginating, None)
            }
            _ => (
                Arc::new(Mutex::new(Arc::new(build_timeline(&room, &kind).await?))),
                Arc::default(),
                None,
            ),
        };
        let (focused, unread) = unread_at;
        let threads = self.server_threads.of(room.room_id());
        Ok(RoomTimeline {
            current,
            paginating,
            focused: tokio::sync::watch::Sender::new(focused),
            around_marker,
            room,
            kind,
            own_user: self.sdk().user_id().map(ToOwned::to_owned),
            thread_root,
            row_changed: self.row_changed.clone(),
            server_previews: self.server_previews.clone(),
            display: tokio::sync::watch::Sender::new(None),
            unread,
            threads,
            uploads: Mutex::default(),
            live_locations: Arc::default(),
        })
    }

    /// Drops every kept timeline, so the next one is built from the store
    #[cfg(test)]
    pub(crate) fn forget_timelines(&self) {
        self.thread_timelines.recent.lock().unwrap().clear();
        self.room_timelines.0.lock().unwrap().clear();
    }

    /// Loads a thread's newest replies ahead of opening it, e.g. while its summary is hovered.
    pub async fn prefetch_thread(&self, room_id: &str, root_event_id: &str) -> Result<()> {
        let _permit = self.thread_timelines.prefetching.acquire().await;
        let timeline = self
            .timeline_of(
                room_id,
                TimelineKind::Thread {
                    root_event_id: root_event_id.to_owned(),
                },
            )
            .await?;
        if timeline.shown_count().await < PREFETCHED_ITEMS {
            timeline.paginate_back(THREAD_PAGE).await?;
        }
        Ok(())
    }

    /// "Mark as read": moves an unthreaded read receipt and the fully-read marker to the room's
    /// latest message, which reads the room and all its threads; a private receipt isn't shown to
    /// others. Opening the room only reads its main timeline.
    pub async fn mark_room_as_read(&self, room_id: &str, private: bool) -> Result<()> {
        mark_room_read(&self.room(room_id)?, private, &self.row_changed, true).await
    }

    /// Joins the room that replaced an upgraded one, through the server of whoever upgraded it.
    pub async fn join_upgraded_room(&self, room_id: &str) -> Result<String> {
        use matrix_sdk::ruma::{events::StateEventType, OwnedRoomOrAliasId, OwnedServerName};
        let room = self.room(room_id)?;
        let raw = room
            .get_state_event(StateEventType::RoomTombstone, "")
            .await?
            .ok_or_else(|| Error::InvalidId("the room wasn't upgraded".into()))?;
        let json: serde_json::Value = match raw {
            matrix_sdk::deserialized_responses::RawAnySyncOrStrippedState::Sync(raw) => {
                raw.deserialize_as_unchecked()
            }
            matrix_sdk::deserialized_responses::RawAnySyncOrStrippedState::Stripped(raw) => {
                raw.deserialize_as_unchecked()
            }
        }
        .map_err(|e| Error::Sdk(e.to_string()))?;
        let replacement = json
            .pointer("/content/replacement_room")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| Error::InvalidId("the room wasn't upgraded".into()))?;
        let target = OwnedRoomOrAliasId::try_from(replacement)
            .map_err(|e| Error::InvalidId(e.to_string()))?;
        let via: Vec<OwnedServerName> = json
            .get("sender")
            .and_then(serde_json::Value::as_str)
            .and_then(|sender| OwnedUserId::try_from(sender).ok())
            .map(|sender| sender.server_name().to_owned())
            .into_iter()
            .collect();
        let joined = self.sdk().join_room_by_id_or_alias(&target, &via).await?;
        self.clear_dropped(joined.room_id());
        self.remember_join(joined.room_id(), Default::default())
            .await;
        Ok(joined.room_id().to_string())
    }
}

/// The SDK timeline for one view of a room; `watch` builds the same one again when it must
async fn build_timeline(room: &matrix_sdk::Room, kind: &TimelineKind) -> Result<Timeline> {
    if let TimelineKind::Thread { root_event_id } = kind {
        seed_thread_info(room, &parse_event_id(root_event_id)?).await;
    }
    let focus = match kind {
        // An unread timeline is live; the messages around the read marker are a second one
        TimelineKind::Main | TimelineKind::Unread => TimelineFocus::Live {
            hide_threaded_events: true,
        },
        TimelineKind::Thread { root_event_id } => TimelineFocus::Thread {
            thread_id: parse_event_id(root_event_id)?,
        },
        TimelineKind::Pinned => TimelineFocus::PinnedEvents,
        TimelineKind::Event { event_id } => event_focus(parse_event_id(event_id)?, EVENT_CONTEXT),
    };
    build_focused(room, focus).await
}

fn event_focus(target: OwnedEventId, num_context_events: u16) -> TimelineFocus {
    TimelineFocus::Event {
        target,
        num_context_events,
        thread_mode: matrix_sdk_ui::timeline::TimelineEventFocusThreadMode::Automatic {
            hide_threaded_events: true,
        },
    }
}

async fn build_focused(room: &matrix_sdk::Room, focus: TimelineFocus) -> Result<Timeline> {
    // SDK workaround (0.21): if loading around an event fails, every later try for it fails too
    if let TimelineFocus::Event { target, .. } = &focus {
        room.event_with_context(target, true, 0u32.into(), None)
            .await?;
    }
    // Items of a timeline opened at an event get IDs of their own, so they never clash with the
    // live timeline's when the app switches from one to the other
    let prefix = matches!(focus, TimelineFocus::Event { .. }).then(|| "focused-".to_owned());
    let builder = room.timeline_builder().with_focus(focus);
    let builder = match prefix {
        Some(prefix) => builder.with_internal_id_prefix(prefix),
        None => builder,
    };
    Ok(builder
        .track_read_marker_and_receipts(
            matrix_sdk_ui::timeline::TimelineReadReceiptTracking::AllEvents,
        )
        .event_filter(|event, rules| default_event_filter(event, rules) || shown_too(event))
        .build()
        .await?)
}

/// For a room with unread messages from others: where they start, and the messages around the read
/// marker when the live timeline doesn't reach back to it
async fn at_read_marker(
    room: &matrix_sdk::Room,
    kept: &KeptRoom,
) -> (Option<Arc<Timeline>>, Option<UnreadSince>) {
    let live = &*kept.timeline();
    let Ok(markers) = ReadMarkers::load(room).await else {
        return (None, None);
    };
    if markers.is_empty() {
        return (None, None);
    }
    let mut since = since_read(room, &markers).await;
    // The live timeline loads this page anyway. With it, most rooms turn out to be read, or to have
    // all their unread messages in the live timeline. A round can load less than it was asked for.
    for _ in 0..UNREAD_ROUNDS {
        if since.looked_at >= UNREAD_CONTEXT.into() || reaches_back(live, &since).await {
            break;
        }
        let at_start = match live.paginate_backwards(FIRST_PAGE).await {
            Ok(at_start) => at_start,
            Err(error) => {
                tracing::debug!(room = %room.room_id(), %error, "couldn't tell what is unread");
                return (None, None);
            }
        };
        since = since_read(room, &markers).await;
        if at_start {
            break;
        }
    }
    if since.unread.is_empty() && since.read_up_to.is_some() {
        return (None, None);
    }
    if reaches_back(live, &since).await {
        let start = unread_start(live, |id| since.unread.iter().any(|unread| unread == id)).await;
        let first = start.as_ref().and_then(|start| start.event_id.as_deref());
        if let Some(first) = first.and_then(|id| parse_event_id(id).ok()) {
            if let Err(error) = reveal(live, &first).await {
                tracing::debug!(room = %room.room_id(), %error, "couldn't show the first unread message");
            }
        }
        let unread = since.read_up_to.zip(start);
        return (
            None,
            unread.map(|(marker, start)| UnreadSince { marker, start }),
        );
    }
    let marker = match since.read_up_to {
        Some(marker) => Some(marker),
        None => markers.newest(room).await,
    };
    let Some(marker) = marker else {
        return (None, None);
    };
    let (focused, start) = kept.around(room, &marker).await.unzip();
    if start.is_none() && since.unread.is_empty() {
        // Neither the newest messages nor the ones after the marker hold an unread one
        return (None, None);
    }
    let mut start = start.unwrap_or_default();
    start.more = !same_end(focused.as_deref().unwrap_or(live), live).await;
    start.count = start.count.max(since.unread.len() as u64);
    if start.more {
        start.count = start
            .count
            .max(room.num_unread_messages())
            .max(room.unread_notification_counts().notification_count);
    }
    (focused, Some(UnreadSince { marker, start }))
}

/// Whether the live timeline holds everything since the room was last read
async fn reaches_back(live: &Timeline, since: &SinceRead) -> bool {
    let Some(marker) = &since.read_up_to else {
        return false;
    };
    match since.unread.last() {
        // The marker itself may be hidden, such as a thread reply
        Some(oldest) => has_event(live, marker).await || has_event(live, oldest).await,
        None => true,
    }
}

/// What says how far the user has read. Clients don't move all of them together: many only send
/// receipts and leave the fully-read marker behind.
struct ReadMarkers {
    fully_read: Option<OwnedEventId>,
    /// The main timeline's receipts and when they were sent, newest first
    receipts: Vec<(OwnedEventId, u64)>,
}

async fn fully_read(room: &matrix_sdk::Room) -> Result<Option<OwnedEventId>> {
    use matrix_sdk::ruma::events::fully_read::FullyReadEventContent;
    Ok(room
        .account_data_static::<FullyReadEventContent>()
        .await?
        .and_then(|raw| raw.deserialize().ok())
        .map(|event| event.content.event_id))
}

impl ReadMarkers {
    async fn load(room: &matrix_sdk::Room) -> Result<Self> {
        use matrix_sdk::ruma::events::receipt::{ReceiptThread, ReceiptType as StoredReceiptType};
        let fully_read = fully_read(room).await?;
        let mut receipts = Vec::new();
        for receipt_type in [StoredReceiptType::Read, StoredReceiptType::ReadPrivate] {
            for thread in [ReceiptThread::Main, ReceiptThread::Unthreaded] {
                let receipt = room
                    .load_user_receipt(receipt_type.clone(), &thread, room.own_user_id())
                    .await?;
                if let Some((event_id, receipt)) = receipt {
                    receipts.push((event_id, receipt.ts.map_or(0, |ts| ts.0.into())));
                }
            }
        }
        receipts.sort_by_key(|(_, ts)| std::cmp::Reverse(*ts));
        Ok(Self {
            fully_read,
            receipts,
        })
    }

    fn is_empty(&self) -> bool {
        self.fully_read.is_none() && self.receipts.is_empty()
    }

    fn contains(&self, event_id: &EventId) -> bool {
        self.fully_read.as_deref() == Some(event_id)
            || self.receipts.iter().any(|(id, _)| id == event_id)
    }

    /// The one furthest along, for when none of them is loaded to compare
    async fn newest(self, room: &matrix_sdk::Room) -> Option<OwnedEventId> {
        let receipt = self.receipts.into_iter().next();
        let (Some(fully_read), Some((receipt, sent))) = (&self.fully_read, &receipt) else {
            return self.fully_read.or(receipt.map(|(id, _)| id));
        };
        // A receipt is sent after its message, so a message newer than the receipt is further along
        let ahead = fully_read != receipt
            && room
                .load_or_fetch_event(fully_read, None)
                .await
                .ok()
                .and_then(|event| event.timestamp())
                .is_some_and(|ts| u64::from(ts.0) > *sent);
        Some(if ahead { fully_read } else { receipt }.clone())
    }
}

/// What happened in a room's main timeline since it was last read
#[derive(Debug, Default, PartialEq, Eq)]
struct SinceRead {
    /// The event it was read up to, once found
    read_up_to: Option<OwnedEventId>,
    /// The messages from others after it, newest first
    unread: Vec<OwnedEventId>,
    /// How many events it took, of any kind
    looked_at: usize,
}

impl SinceRead {
    /// Takes the next older event; `Some` once the rest has been read. An event of the user's own
    /// counts as having read the room up to there, as it does for the room list.
    fn take(
        &mut self,
        raw: &Raw<AnySyncTimelineEvent>,
        is_marker: impl Fn(&EventId) -> bool,
        own: &UserId,
    ) -> Option<()> {
        self.looked_at += 1;
        let event_id = raw.get_field::<OwnedEventId>("event_id").ok().flatten()?;
        let sender = raw.get_field::<OwnedUserId>("sender").ok().flatten();
        let is_own = sender.is_some_and(|sender| sender == own);
        if is_marker(&event_id) || (is_own && !off_main(raw)) {
            self.read_up_to = Some(event_id);
            return Some(());
        }
        if !is_own && unread_in_main(raw) {
            self.unread.push(event_id);
        }
        None
    }
}

/// Goes back through the loaded events until where the room was read up to
async fn since_read(room: &matrix_sdk::Room, markers: &ReadMarkers) -> SinceRead {
    let mut since = SinceRead::default();
    let Ok((cache, _drop)) = crate::rooms::event_cache_of(room).await else {
        return since;
    };
    let own = room.own_user_id();
    let _ = cache
        .rfind_map_event_in_memory_by(|event| {
            since.take(event.raw(), |id| markers.contains(id), own)
        })
        .await;
    since
}

async fn has_event(timeline: &Timeline, event_id: &EventId) -> bool {
    timeline
        .items()
        .await
        .iter()
        .any(|item| item.as_event().and_then(EventTimelineItem::event_id) == Some(event_id))
}

/// Whether the event is loaded. A live timeline shows only the newest of its items at first, so
/// this makes it show them up to the event.
async fn reveal(timeline: &Timeline, event_id: &EventId) -> Result<bool> {
    let items = timeline.items().await;
    let Some(at) = items
        .iter()
        .position(|item| item.as_event().and_then(EventTimelineItem::event_id) == Some(event_id))
    else {
        return Ok(false);
    };
    let hidden = items
        .len()
        .saturating_sub(timeline.subscribe().await.0.len());
    if at < hidden {
        let revealed = hidden - at.saturating_sub(MIN_NEW_ITEMS);
        timeline
            .paginate_backwards(revealed.try_into().unwrap_or(u16::MAX))
            .await?;
    }
    Ok(true)
}

/// Whether `focused` reaches the newest message of `live`
async fn same_end(focused: &Timeline, live: &Timeline) -> bool {
    let items = live.items().await;
    let latest = items
        .iter()
        .rev()
        .find_map(|item| item.as_event().and_then(EventTimelineItem::event_id));
    match latest {
        Some(latest) => has_event(focused, latest).await,
        None => false,
    }
}

/// Where a room was read up to, among the rows of a timeline
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ReadUpTo {
    /// The row at this position
    Row(usize),
    /// Not a row, only when it was sent is known
    Sent(MilliSecondsSinceUnixEpoch),
}

impl ReadUpTo {
    /// Whether the row at `index`, sent at `sent`, comes after it
    fn is_before(self, index: usize, sent: MilliSecondsSinceUnixEpoch) -> bool {
        match self {
            Self::Row(at) => index > at,
            Self::Sent(at) => sent > at,
        }
    }
}

/// The messages around the read marker, loaded up to the first unread one, or `None` if there's
/// none
async fn first_unread(
    room: &matrix_sdk::Room,
    marker: &EventId,
) -> Result<Option<(Timeline, UnreadStart)>> {
    let mut focused = build_focused(room, event_focus(marker.to_owned(), UNREAD_CONTEXT)).await?;
    if focused.is_threaded() {
        // Around a thread reply there's only its thread, so open at the closest other event
        let context = room
            .event_with_context(marker, true, CONTEXT_OF_REPLY.into(), None)
            .await?;
        let closest = context
            .events_before
            .iter()
            .chain(&context.events_after)
            .filter(|event| !off_main(event.raw()))
            .find_map(|event| event.event_id().map(ToOwned::to_owned));
        let Some(closest) = closest else {
            return Ok(None);
        };
        focused = build_focused(room, event_focus(closest, UNREAD_CONTEXT)).await?;
    }
    for _ in 0..MAIN_ROUNDS {
        if let Some(start) = unread_start_after(&focused, marker).await {
            return Ok(Some((focused, start)));
        }
        if focused.paginate_forwards(MAX_MAIN_BATCH).await? {
            break;
        }
    }
    let start = unread_start_after(&focused, marker).await;
    Ok(start.map(|start| (focused, start)))
}

/// The unread messages after `marker`, or `None` if nothing follows it or when it was sent is unknown
async fn unread_start_after(timeline: &Timeline, marker: &EventId) -> Option<UnreadStart> {
    let items = timeline.items().await;
    let mut at = items
        .iter()
        .position(|item| item.as_event().and_then(EventTimelineItem::event_id) == Some(marker));
    // The line in the timeline is the fully-read marker's, which can be far behind a receipt
    if at.is_none() && fully_read(timeline.room()).await.ok().flatten().as_deref() == Some(marker) {
        at = items.iter().position(|item| is_read_marker(item));
    }
    let read_up_to = match at {
        Some(at) => ReadUpTo::Row(at),
        // A receipt on a reaction, an edit or a thread reply isn't on a row, so what was sent after
        // it is unread
        None => {
            let event = timeline.room().load_or_fetch_event(marker, None).await;
            ReadUpTo::Sent(event.ok()?.timestamp()?)
        }
    };
    let own = timeline.room().own_user_id();
    let after = items.iter().enumerate().filter_map(|(index, item)| {
        let event = item.as_event()?;
        read_up_to
            .is_before(index, event.timestamp())
            .then_some(event)
    });
    start_of(
        &items,
        after.filter(|event| {
            event.sender() != own && event.original_json().is_some_and(unread_in_main)
        }),
    )
}

/// Where the messages that are `unread` start in `timeline`, or `None` if it shows none of them
async fn unread_start(
    timeline: &Timeline,
    unread: impl Fn(&EventId) -> bool,
) -> Option<UnreadStart> {
    let items = timeline.items().await;
    let events = items.iter().filter_map(|item| item.as_event());
    start_of(
        &items,
        events.filter(|event| event.event_id().is_some_and(&unread)),
    )
}

fn start_of<'a>(
    items: &'a Vector<Arc<TimelineItem>>,
    unread: impl Iterator<Item = &'a EventTimelineItem>,
) -> Option<UnreadStart> {
    let mut unread = unread.filter_map(|event| Some((event.event_id()?, event)));
    let (event_id, first) = unread.next()?;
    // A ring is hidden, its call shows on another item
    let (event_id, first) = crate::call_history::tile_of(items, event_id)
        .and_then(|tile| Some((tile.event_id()?, tile)))
        .unwrap_or((event_id, first));
    Some(UnreadStart {
        event_id: Some(event_id.to_string()),
        timestamp: Some(first.timestamp().0.into()),
        count: 1 + unread.count() as u64,
        more: false,
    })
}

fn is_read_marker(item: &TimelineItem) -> bool {
    matches!(
        item.kind(),
        TimelineItemKind::Virtual(VirtualTimelineItem::ReadMarker)
    )
}

/// The first unread entry when enough unread messages follow it: the message the unread ones
/// start with, else what comes after the read marker
fn open_at(items: &Vector<Arc<TimelineItem>>, first_unread: Option<&str>) -> Option<String> {
    let event_id = |item: &TimelineItem| {
        item.as_event()
            .and_then(|e| e.event_id())
            .map(EventId::as_str)
            .map(ToOwned::to_owned)
    };
    let start = items
        .iter()
        .position(|item| first_unread.is_some() && event_id(item).as_deref() == first_unread)
        .or_else(|| items.iter().position(|item| is_read_marker(item)))?;
    let mut unread = items
        .iter()
        .skip(start)
        .filter(|item| item.as_event().is_some());
    let first = unread.next()?;
    (unread.count() >= STAY_AT_BOTTOM_UNREAD).then(|| item_id(first).to_owned())
}

/// A message (not an edit or a thread reply) that leaves the main timeline unread
fn unread_in_main(raw: &Raw<AnySyncTimelineEvent>) -> bool {
    receiptable(raw).is_some() && !off_main(raw)
}

/// Opening a thread replaces what the event cache knows about it; without a count to start from,
/// the summary under the first message would drop to the replies that happen to be loaded
async fn seed_thread_info(room: &matrix_sdk::Room, root: &EventId) {
    use matrix_sdk::cross_process_lock::MappedCrossProcessLockState::{Clean, Dirty};
    let client = room.client();
    let store = client.event_cache_store();
    let Ok(Clean(guard) | Dirty(guard)) = store.lock().await else {
        return;
    };
    let has_replies = guard
        .load_thread_info(room.room_id(), root, false)
        .await
        .ok()
        .flatten()
        .is_some_and(|info| info.number_of_replies > 0);
    drop(guard);
    if has_replies {
        return;
    }
    let Some(summary) = room
        .event(root, None)
        .await
        .ok()
        .and_then(|event| event.thread_summary())
        .filter(|summary| summary.num_replies > 0)
    else {
        return;
    };
    let Ok(Clean(guard) | Dirty(guard)) = store.lock().await else {
        return;
    };
    let Ok(Some(mut info)) = guard.load_thread_info(room.room_id(), root, true).await else {
        return;
    };
    if info.number_of_replies > 0 {
        return;
    }
    info.number_of_replies = summary.num_replies;
    info.latest_event = summary.latest_reply;
    if let Err(error) = guard.update_thread_info(room.room_id(), root, &info).await {
        tracing::warn!("couldn't seed the thread summary: {error}");
    }
}

async fn shown_count(timeline: &Timeline) -> usize {
    timeline
        .items()
        .await
        .iter()
        .filter(|item| item.as_event().is_some())
        .count()
}

/// What the SDK hides by default but should be shown: custom msgtypes and stable polls
fn shown_too(event: &AnySyncTimelineEvent) -> bool {
    let AnySyncTimelineEvent::MessageLike(message) = event else {
        return false;
    };
    match message.original_content() {
        Some(AnyMessageLikeEventContent::RoomMessage(content)) => {
            !matches!(content.relates_to, Some(Relation::Replacement(_)))
        }
        Some(AnyMessageLikeEventContent::PollStart(_)) => true,
        _ => false,
    }
}

/// Call rings notify and count as unread too, so reading the room must be able to pass them
const RECEIPTABLE_TYPES: [&str; 7] = [
    "m.room.message",
    "m.sticker",
    "m.room.encrypted",
    "m.poll.start",
    "org.matrix.msc3381.poll.start",
    "m.rtc.notification",
    "org.matrix.msc4075.rtc.notification",
];

/// The event, when read receipts may point at it: messages and call rings, not joins or call
/// state. Thread replies count too: an unthreaded receipt reads everything before it, threads
/// included.
fn receiptable_json(json: &serde_json::Value) -> Option<OwnedEventId> {
    let event_type = json.get("type")?.as_str()?;
    if !RECEIPTABLE_TYPES.contains(&event_type)
        || json.pointer("/unsigned/redacted_because").is_some()
    {
        return None;
    }
    OwnedEventId::try_from(json.get("event_id")?.as_str()?).ok()
}

fn receiptable(raw: &Raw<AnySyncTimelineEvent>) -> Option<OwnedEventId> {
    let json: serde_json::Value = raw.deserialize_as_unchecked().ok()?;
    receiptable_json(&json)
}

/// Asks the server for a thread's newest non-redacted receiptable reply when the cached tail was
/// rejected (typically because it was deleted without this device seeing the redaction yet).
async fn server_latest_receiptable(
    room: &matrix_sdk::Room,
    root: &EventId,
) -> Option<OwnedEventId> {
    let options = RelationsOptions {
        limit: Some(matrix_sdk::ruma::uint!(20)),
        include_relations: IncludeRelations::RelationsOfType(RelationType::Thread),
        ..Default::default()
    };
    let page = room.relations(root.to_owned(), options).await.ok()?;
    page.chunk.iter().find_map(|event| {
        let json: serde_json::Value = event.raw().deserialize_as_unchecked().ok()?;
        receiptable_json(&json)
    })
}

fn rel_type(raw: &Raw<AnySyncTimelineEvent>) -> Option<String> {
    let content = raw
        .get_field::<serde_json::Value>("content")
        .ok()
        .flatten()?;
    let rel_type = content.pointer("/m.relates_to/rel_type")?.as_str()?;
    Some(rel_type.to_owned())
}

/// Whether a main-timeline receipt can't point at an event: thread replies, and edits, as servers
/// refuse one on the edit of a thread reply
fn off_main(raw: &Raw<AnySyncTimelineEvent>) -> bool {
    matches!(rel_type(raw).as_deref(), Some("m.thread" | "m.replace"))
}

/// Where a read receipt goes among events listed newest first: the newest receiptable one, or
/// else the newest event of any kind, so a room with only state changes loaded still ends up
/// read. An unthreaded receipt (`whole_room`, "mark as read") may point at a thread reply and
/// reads the threads too; a main-timeline one skips them.
fn receipt_target<'a>(
    newest_first: impl Iterator<Item = &'a Raw<AnySyncTimelineEvent>> + Clone,
    whole_room: bool,
) -> Option<OwnedEventId> {
    let fits = move |raw: &&'a Raw<AnySyncTimelineEvent>| whole_room || !off_main(raw);
    newest_first
        .clone()
        .filter(fits)
        .find_map(receiptable)
        .or_else(|| {
            newest_first
                .filter(fits)
                .filter_map(|raw| raw.get_field::<OwnedEventId>("event_id").ok().flatten())
                .next()
        })
}

/// The room's newest event a receipt can point at (see [`receipt_target`]): from the event cache,
/// or from the server when nothing is loaded (a room the list only knows by its summary).
async fn latest_receipt_target(
    room: &matrix_sdk::Room,
    whole_room: bool,
) -> Result<Option<OwnedEventId>> {
    let fits = |raw: &Raw<AnySyncTimelineEvent>| whole_room || !off_main(raw);
    match crate::rooms::event_cache_of(room).await {
        Ok((cache, _drop)) => {
            let message = cache
                .rfind_map_event_in_memory_by(|event| {
                    fits(event.raw())
                        .then(|| receiptable(event.raw()))
                        .flatten()
                })
                .await;
            let found = match message {
                Ok(Some(id)) => Some(id),
                // Only state changes loaded so far: the room should still end up read
                Ok(None) => cache
                    .rfind_map_event_in_memory_by(|event| {
                        fits(event.raw())
                            .then(|| event.event_id().map(ToOwned::to_owned))
                            .flatten()
                    })
                    .await
                    .unwrap_or_else(|error| {
                        tracing::debug!("event cache unreadable, asking the server: {error}");
                        None
                    }),
                Err(error) => {
                    tracing::debug!("event cache unreadable, asking the server: {error}");
                    None
                }
            };
            if found.is_some() {
                return Ok(found);
            }
        }
        Err(error) => tracing::debug!("no event cache, asking the server: {error}"),
    }
    let messages = room
        .messages(matrix_sdk::room::MessagesOptions::backward())
        .await?;
    // Backward pagination lists the newest event first
    Ok(receipt_target(
        messages.chunk.iter().map(|event| event.raw()),
        whole_room,
    ))
}

/// Where a new read marker sits relative to the one already stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MarkerOrder {
    /// After the stored one, or nothing is stored: sending it moves the marker forward
    Ahead,
    /// The stored one is the same event or newer: sending it would move nothing
    NotAhead,
    /// One of the two isn't among the loaded events, so their order isn't known
    Unknown,
}

/// Orders `target` against the `stored` marker, given event ids listed newest first. Only the
/// relative order of the two ids matters, so the list may hold just those.
fn marker_order<'a>(
    newest_first: impl IntoIterator<Item = &'a EventId>,
    target: &EventId,
    stored: Option<&EventId>,
) -> MarkerOrder {
    let Some(stored) = stored else {
        return MarkerOrder::Ahead;
    };
    if target == stored {
        return MarkerOrder::NotAhead;
    }
    let mut first = None;
    for id in newest_first {
        if id == target || id == stored {
            match first {
                None => first = Some(id == target),
                Some(target_first) if (id == target) != target_first => {
                    return if target_first {
                        MarkerOrder::Ahead
                    } else {
                        MarkerOrder::NotAhead
                    };
                }
                Some(_) => {}
            }
        }
    }
    MarkerOrder::Unknown
}

/// Orders `target` against the `stored` marker by where both sit in the room's loaded events.
async fn loaded_marker_order(
    room: &matrix_sdk::Room,
    target: &EventId,
    stored: Option<&EventId>,
) -> MarkerOrder {
    let Some(stored_id) = stored else {
        return MarkerOrder::Ahead;
    };
    if target == stored_id {
        return MarkerOrder::NotAhead;
    }
    let Ok((cache, _drop)) = crate::rooms::event_cache_of(room).await else {
        return MarkerOrder::Unknown;
    };
    // Only the two ids are kept, newest first, and the search stops once both are found
    let mut hits: Vec<OwnedEventId> = Vec::with_capacity(2);
    let _ = cache
        .rfind_map_event_in_memory_by(|event| {
            let id = event.event_id()?;
            if id == target || id == stored_id {
                hits.push(id.to_owned());
            }
            (hits.len() >= 2).then_some(())
        })
        .await;
    marker_order(hits.iter().map(|id| id.as_ref()), target, stored)
}

/// Saves a receipt the server accepted as if its sync echo had come, so the room list's unread
/// scan (`scan_unread`) sees it as the read marker now; the echo later stores the same. Best
/// effort: the receipt is already on the server.
async fn store_own_receipt(
    room: &matrix_sdk::Room,
    receipt_type: matrix_sdk::ruma::events::receipt::ReceiptType,
    thread: matrix_sdk::ruma::events::receipt::ReceiptThread,
    event_id: OwnedEventId,
) {
    use matrix_sdk::ruma::events::receipt::{Receipt, ReceiptEventContent};
    let mut receipt = Receipt::new(MilliSecondsSinceUnixEpoch::now());
    receipt.thread = thread;
    let users = std::collections::BTreeMap::from([(room.own_user_id().to_owned(), receipt)]);
    let content = ReceiptEventContent(std::collections::BTreeMap::from([(
        event_id,
        std::collections::BTreeMap::from([(receipt_type, users)]),
    )]));
    let mut changes = matrix_sdk_base::StateChanges::default();
    changes.add_receipts(room.room_id(), content);
    if let Err(error) = room.client().state_store().save_changes(&changes).await {
        tracing::debug!("sent receipt not stored ahead of its echo: {error}");
    }
}

/// Marks the room read: the read receipt and the fully-read marker go on its newest event. With
/// `whole_room` ("mark as read") that is an unthreaded receipt, which reads every thread too;
/// otherwise (opening the room) a main-timeline receipt on the newest event outside threads, so
/// the threads stay unread. The SDK clears `m.marked_unread` along with it. The room's row is
/// woken so the list shows it read without waiting for the sync echo.
async fn mark_room_read(
    room: &matrix_sdk::Room,
    private: bool,
    row_changed: &tokio::sync::broadcast::Sender<matrix_sdk::ruma::OwnedRoomId>,
    whole_room: bool,
) -> Result<()> {
    use matrix_sdk::{
        room::Receipts,
        ruma::events::{
            fully_read::FullyReadEventContent,
            receipt::{ReceiptThread, ReceiptType as StoredReceiptType},
        },
    };
    let Some(event_id) = latest_receipt_target(room, whole_room).await? else {
        // A room without a single event: only the "marked unread" flag can be cleared
        room.set_unread_flag(false).await?;
        return Ok(());
    };
    let thread = if whole_room {
        ReceiptThread::Unthreaded
    } else {
        ReceiptThread::Main
    };
    let stored_type = if private {
        StoredReceiptType::ReadPrivate
    } else {
        StoredReceiptType::Read
    };
    let receipt = room
        .load_user_receipt(stored_type.clone(), &thread, room.own_user_id())
        .await?
        .map(|(id, _)| id);
    let fully_read = room
        .account_data_static::<FullyReadEventContent>()
        .await?
        .and_then(|raw| raw.deserialize().ok())
        .map(|event| event.content.event_id);
    // This device may have loaded fewer events than the one that last moved a marker, and the
    // server ignores a receipt that goes backwards, so no echo would ever correct a stored one
    // that did: a marker already at or past the target is left alone.
    let receipt_order = loaded_marker_order(room, &event_id, receipt.as_deref()).await;
    let fully_read_order = loaded_marker_order(room, &event_id, fully_read.as_deref()).await;
    let mut receipts = Receipts::new();
    if fully_read_order != MarkerOrder::NotAhead {
        receipts = receipts.fully_read_marker(event_id.clone());
    }
    // `Receipts` sends unthreaded receipts; a main-timeline one goes on its own below
    if whole_room && receipt_order != MarkerOrder::NotAhead {
        receipts = if private {
            receipts.private_read_receipt(event_id.clone())
        } else {
            receipts.public_read_receipt(event_id.clone())
        };
    }
    // Sends nothing when both markers are already there; clears `m.marked_unread` otherwise
    room.send_multiple_receipts(receipts).await?;
    if !whole_room && receipt_order != MarkerOrder::NotAhead {
        let send_type = if private {
            ReceiptType::ReadPrivate
        } else {
            ReceiptType::Read
        };
        room.send_single_receipt(send_type, thread.clone(), event_id.clone())
            .await?;
    }
    // No-op when the request above already cleared it
    room.set_unread_flag(false).await?;
    if receipt_order == MarkerOrder::Ahead {
        // An echo from another device may have moved the receipt during the request: check again
        // so a newer one isn't overwritten. With the order unknown, the sync echo stores it.
        let current = room
            .load_user_receipt(stored_type.clone(), &thread, room.own_user_id())
            .await
            .ok()
            .flatten()
            .map(|(id, _)| id);
        let unchanged = current == receipt;
        if unchanged
            || loaded_marker_order(room, &event_id, current.as_deref()).await == MarkerOrder::Ahead
        {
            store_own_receipt(room, stored_type, thread, event_id).await;
        }
    }
    let _ = row_changed.send(room.room_id().to_owned());
    Ok(())
}

/// An attachment to upload, as the app has it in memory
#[derive(Default)]
pub struct Attachment {
    pub bytes: Vec<u8>,
    pub filename: String,
    pub mimetype: String,
    pub caption: Option<String>,
    /// Pixel size for images, so other clients can lay them out before loading
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// Blurred until clicked (MSC4193)
    pub spoiler: bool,
    pub spoiler_reason: Option<String>,
    /// A recorded voice message, with its loudness samples (0-1024)
    pub voice: bool,
    pub duration_ms: Option<u64>,
    pub waveform: Option<Vec<u16>>,
    /// A preview image for images and videos (encoded bytes, its type and size)
    pub thumbnail: Option<(Vec<u8>, String, u32, u32)>,
    pub blurhash: Option<String>,
    pub duration_ms_video: Option<u64>,
    pub is_animated: bool,
    /// The caption as HTML (Markdown otherwise)
    pub caption_html: Option<String>,
    pub mentions: Option<MentionsInput>,
}

/// A file uploaded ahead of sending (while the message is composed)
#[derive(Default)]
pub struct UploadedAttachment {
    /// `{ url }` or, in encrypted rooms, `{ file }`, as `uploadFile` returned it
    pub source: serde_json::Value,
    pub size: u64,
    pub filename: String,
    pub mimetype: String,
    pub caption: Option<String>,
    pub caption_html: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u64>,
    pub spoiler: bool,
    pub spoiler_reason: Option<String>,
    pub voice: bool,
    pub waveform: Option<Vec<u16>>,
    pub is_animated: bool,
    /// The uploaded preview: its source, type, size in pixels and bytes
    pub thumbnail: Option<(serde_json::Value, String, u32, u32, u64)>,
    pub blurhash: Option<String>,
    pub mentions: Option<MentionsInput>,
    /// More content keys (an object) to send with the message, like a gallery tag; keys the
    /// message already has are kept as they are
    pub extra_content: Option<serde_json::Value>,
}

impl UploadedAttachment {
    fn content(self) -> serde_json::Value {
        use serde_json::{json, Map, Value};
        let mime: mime::Mime = self
            .mimetype
            .parse()
            .unwrap_or(mime::APPLICATION_OCTET_STREAM);
        let msgtype = match mime.type_() {
            mime::IMAGE if mime.subtype() != mime::SVG => "m.image",
            mime::VIDEO => "m.video",
            mime::AUDIO => "m.audio",
            _ => "m.file",
        };
        let mut info = Map::new();
        info.insert("mimetype".into(), json!(self.mimetype));
        info.insert("size".into(), json!(self.size));
        if matches!(msgtype, "m.image" | "m.video") {
            if let Some(w) = self.width {
                info.insert("w".into(), json!(w));
            }
            if let Some(h) = self.height {
                info.insert("h".into(), json!(h));
            }
        }
        if let Some(duration) = self.duration_ms.filter(|_| msgtype != "m.image") {
            info.insert("duration".into(), json!(duration));
        }
        if msgtype == "m.image" {
            info.insert("is_animated".into(), json!(self.is_animated));
        }
        if let Some(blurhash) = self
            .blurhash
            .filter(|_| matches!(msgtype, "m.image" | "m.video"))
        {
            info.insert("xyz.amorgan.blurhash".into(), json!(blurhash));
        }
        if let Some((source, mimetype, w, h, size)) = self.thumbnail {
            info.insert(
                "thumbnail_info".into(),
                json!({ "mimetype": mimetype, "w": w, "h": h, "size": size }),
            );
            if let Some(url) = source.get("url") {
                info.insert("thumbnail_url".into(), url.clone());
            } else if let Some(file) = source.get("file") {
                info.insert("thumbnail_file".into(), file.clone());
            }
        }
        let caption = self.caption.filter(|c| !c.trim().is_empty());
        let mut content = Map::new();
        content.insert("msgtype".into(), json!(msgtype));
        content.insert(
            "body".into(),
            json!(caption.clone().unwrap_or_else(|| self.filename.clone())),
        );
        content.insert("filename".into(), json!(self.filename));
        if let Some(caption) = &caption {
            let html = self
                .caption_html
                .filter(|h| !h.trim().is_empty())
                .or_else(|| crate::content::markdown_to_html(caption));
            if let Some(html) = html {
                content.insert("format".into(), json!("org.matrix.custom.html"));
                content.insert("formatted_body".into(), json!(html));
            }
        }
        content.insert("info".into(), Value::Object(info));
        if let Some(file) = self.source.get("file") {
            content.insert("file".into(), file.clone());
        } else if let Some(url) = self.source.get("url") {
            content.insert("url".into(), url.clone());
        }
        if self.spoiler && matches!(msgtype, "m.image" | "m.video") {
            content.insert("m.spoiler".into(), json!(true));
            content.insert(
                "page.codeberg.everypizza.msc4193.spoiler".into(),
                json!(true),
            );
            if let Some(reason) = self.spoiler_reason.filter(|r| !r.trim().is_empty()) {
                content.insert("m.spoiler.reason".into(), json!(reason));
                content.insert(
                    "page.codeberg.everypizza.msc4193.spoiler.reason".into(),
                    json!(reason),
                );
            }
        }
        if self.voice {
            let duration = self.duration_ms.unwrap_or_default();
            let mut file = Map::new();
            match (self.source.get("file"), self.source.get("url")) {
                (Some(encrypted), _) => file.insert("file".into(), encrypted.clone()),
                (_, Some(url)) => file.insert("url".into(), url.clone()),
                _ => None,
            };
            file.insert("name".into(), content["filename"].clone());
            file.insert("mimetype".into(), json!(self.mimetype));
            file.insert("size".into(), json!(self.size));
            content.insert("org.matrix.msc1767.text".into(), content["body"].clone());
            content.insert("org.matrix.msc1767.file".into(), Value::Object(file));
            content.insert(
                "org.matrix.msc1767.audio".into(),
                json!({ "duration": duration, "waveform": self.waveform.unwrap_or_default() }),
            );
            content.insert("org.matrix.msc3245.voice".into(), json!({}));
        }
        if let Some(mentions) = self.mentions {
            content.insert("m.mentions".into(), mentions_json(&mentions));
        }
        merge_extra(&mut content, self.extra_content);
        Value::Object(content)
    }
}

/// Several uploaded files to send as one message (MSC4274), under one caption
#[derive(Default)]
pub struct UploadedGallery {
    /// Their own captions and mentions aren't sent: the gallery has one of each
    pub items: Vec<UploadedAttachment>,
    pub caption: Option<String>,
    /// The caption as HTML (Markdown otherwise)
    pub caption_html: Option<String>,
    pub mentions: Option<MentionsInput>,
}

impl UploadedGallery {
    fn content(self) -> serde_json::Value {
        use serde_json::{json, Map, Value};
        let items: Vec<Value> = self
            .items
            .into_iter()
            .map(|item| {
                let mut content = UploadedAttachment {
                    caption: None,
                    caption_html: None,
                    mentions: None,
                    ..item
                }
                .content();
                if let Value::Object(content) = &mut content {
                    if let Some(msgtype) = content.remove("msgtype") {
                        content.insert("itemtype".into(), msgtype);
                    }
                }
                content
            })
            .collect();
        let mut content = Map::new();
        content.insert("msgtype".into(), json!(crate::content::GALLERY_MSGTYPES[1]));
        set_caption(
            &mut content,
            self.caption.as_deref(),
            self.caption_html.as_deref(),
        );
        content.insert("itemtypes".into(), Value::Array(items));
        if let Some(mentions) = self.mentions {
            content.insert("m.mentions".into(), mentions_json(&mentions));
        }
        Value::Object(content)
    }
}

/// Writes a gallery's caption over the one it has; an empty body stands for none.
fn set_caption(
    content: &mut serde_json::Map<String, serde_json::Value>,
    caption: Option<&str>,
    html: Option<&str>,
) {
    let caption = caption.map(str::trim).unwrap_or_default();
    content.insert("body".into(), caption.into());
    content.remove("format");
    content.remove("formatted_body");
    let html = html
        .filter(|h| !h.trim().is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| crate::content::markdown_to_html(caption))
        .filter(|_| !caption.is_empty());
    if let Some(html) = html {
        content.insert("format".into(), "org.matrix.custom.html".into());
        content.insert("formatted_body".into(), html.into());
    }
}

/// The content of an event that changes the caption of the gallery `event_id`. `current` is its
/// content as it stands; everything but the caption is kept as sent, spoilers included.
fn gallery_caption_edit(
    current: &serde_json::Value,
    event_id: &str,
    caption: Option<&str>,
    html: Option<&str>,
    mentions: Option<&MentionsInput>,
) -> Option<serde_json::Value> {
    use serde_json::{json, Map, Value};
    let mut new_content: Map<String, Value> = current.as_object()?.clone();
    new_content.remove("m.relates_to");
    new_content.remove("m.new_content");
    let mentioned_before: Vec<String> = current
        .pointer("/m.mentions/user_ids")
        .and_then(|ids| serde_json::from_value(ids.clone()).ok())
        .unwrap_or_default();
    let room_before = current.pointer("/m.mentions/room") == Some(&Value::Bool(true));
    set_caption(&mut new_content, caption, html);
    let mentions = mentions.cloned().unwrap_or_default();
    new_content.insert("m.mentions".into(), mentions_json(&mentions));

    let mut content = new_content.clone();
    for key in ["body", "formatted_body"] {
        if let Some(Value::String(text)) = content.get_mut(key) {
            text.insert_str(0, "* ");
        }
    }
    // Only who the edit adds is notified about it
    let added = MentionsInput {
        room: mentions.room && !room_before,
        user_ids: mentions
            .user_ids
            .into_iter()
            .filter(|id| !mentioned_before.contains(id))
            .collect(),
    };
    content.insert("m.mentions".into(), mentions_json(&added));
    content.insert("m.new_content".into(), Value::Object(new_content));
    content.insert(
        "m.relates_to".into(),
        json!({ "rel_type": "m.replace", "event_id": event_id }),
    );
    Some(Value::Object(content))
}

fn mentions_json(mentions: &MentionsInput) -> serde_json::Value {
    let mut json = serde_json::Map::new();
    if !mentions.user_ids.is_empty() {
        json.insert("user_ids".into(), serde_json::json!(mentions.user_ids));
    }
    if mentions.room {
        json.insert("room".into(), serde_json::json!(true));
    }
    json.into()
}

/// How far an upload got, in bytes
#[derive(Clone, Copy, Debug, Default, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct UploadProgress {
    pub current: u64,
    pub total: u64,
}

async fn with_progress<F: std::future::Future>(
    upload: F,
    progress: impl futures_util::Stream<Item = matrix_sdk::TransmissionProgress>,
    on_progress: &mut impl FnMut(UploadProgress),
) -> F::Output {
    use futures_util::future::{select, Either};
    let mut upload = std::pin::pin!(upload);
    let mut progress = Box::pin(progress);
    loop {
        match select(upload.as_mut(), progress.next()).await {
            Either::Left((done, _)) => return done,
            Either::Right((Some(p), _)) if p.total > 0 => on_progress(UploadProgress {
                current: p.current as u64,
                total: p.total as u64,
            }),
            Either::Right((Some(_), _)) => {}
            Either::Right((None, _)) => return upload.await,
        }
    }
}

/// What kind of text message to send
#[derive(Clone, Copy, Debug, Default, serde::Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum MessageKind {
    #[default]
    Text,
    Emote,
    Notice,
}

/// Who a message mentions on purpose (`m.mentions`)
#[derive(Clone, Debug, Default, serde::Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
#[cfg_attr(feature = "typegen", serde(rename = "Mentions"))]
pub struct MentionsInput {
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub user_ids: Vec<String>,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub room: bool,
}

/// History loaded when a timeline opens with no message to show
const FIRST_PAGE: u16 = 40;
/// A thread opens with a smaller batch so its panel paints sooner; the rest follows at once
const THREAD_FIRST_PAGE: u16 = 20;

/// Updates that end without a single update, in a row, before a watch backs off before rebuilding
const MAX_IDLE_REBUILDS: u32 = 3;

/// Whether a timeline whose updates ended should be built again at once, given how many times in
/// a row its updates ended without delivering anything. Past this the watch backs off first
/// (see [`rebuild_backoff`]) instead of giving up, which would freeze the room silently.
fn should_rebuild(idle_ends: u32) -> bool {
    idle_ends < MAX_IDLE_REBUILDS
}

/// How long to pause before rebuilding a timeline after `idle_ends` empty stream endings (or
/// failed rebuilds) in a row: doubling from a second, capped, so a timeline that keeps ending
/// at once can't spin the watch loop.
fn rebuild_backoff(idle_ends: u32) -> Duration {
    let shift = idle_ends.saturating_sub(1).min(5);
    Duration::from_secs((1u64 << shift).min(30))
}

/// Whether the items hold a message, or another message-like event, to show
fn has_messages(items: &Vector<Arc<TimelineItem>>) -> bool {
    items.iter().any(|item| {
        item.as_event()
            .is_some_and(|event| matches!(event.content(), TimelineItemContent::MsgLike(_)))
    })
}

impl RoomTimeline {
    /// The SDK timeline as it is now
    fn timeline(&self) -> Arc<Timeline> {
        self.current
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Replaces the SDK timeline with a fresh one for the same view
    async fn rebuild(&self) -> Result<()> {
        let timeline = build_timeline(&self.room, &self.kind).await?;
        *self.current.lock().unwrap_or_else(PoisonError::into_inner) = Arc::new(timeline);
        Ok(())
    }

    /// Streams the timeline as diffs, starting with a `Reset` of the current items. A timeline with
    /// no message yet loads a page of history first, and a fresh one replaces it when the SDK ends
    /// its updates while the watch still runs.
    pub async fn watch(&self, on_update: impl FnMut(Vec<ListDiff<TimelineEntry>>)) {
        self.stream(None, on_update).await;
    }

    /// Like `watch`, but streams whichever timeline is shown: the messages around the read marker
    /// first when the room opened there, then the live timeline once `go_live` switches to it.
    pub async fn watch_shown(&self, mut on_update: impl FnMut(ShownUpdate)) {
        use futures_util::future::{select, Either};
        let mut changes = self.focused.subscribe();
        let mut first = true;
        let first_unread = self
            .unread
            .as_ref()
            .and_then(|unread| unread.start.event_id.as_deref());
        loop {
            let focused = changes.borrow_and_update().clone();
            let live = focused.is_none();
            let mut open = if first && self.unread.is_some() {
                let timeline = focused.clone().unwrap_or_else(|| self.timeline());
                Some(open_at(&timeline.items().await, first_unread))
            } else {
                None
            };
            first = false;
            // `Some(switched)` when the shown timeline changed (or can't anymore), `None` when
            // the stream ended
            let changed = {
                let streaming = std::pin::pin!(self.stream(focused, |diffs| {
                    let open_at = open.take().and_then(|unread| {
                        if self.display.borrow().is_none() {
                            return unread;
                        }
                        // Laid out by the core: the rows the app shows decide
                        diffs.iter().find_map(|diff| match diff {
                            ListDiff::Reset { values } => image_groups::first_unread(
                                values,
                                first_unread,
                                STAY_AT_BOTTOM_UNREAD,
                            ),
                            _ => None,
                        })
                    });
                    on_update(ShownUpdate {
                        diffs,
                        live,
                        open_at,
                    })
                }));
                let changed = std::pin::pin!(changes.changed());
                match select(streaming, changed).await {
                    Either::Left(_) => None,
                    Either::Right((result, _)) => Some(result.is_ok()),
                }
            };
            match changed {
                Some(true) => {}
                None if changes.has_changed().unwrap_or(false) => {}
                _ => return,
            }
        }
    }

    /// The timeline shown now: the messages around the read marker, or the live one
    fn shown(&self) -> Arc<Timeline> {
        let focused = self.focused.borrow().clone();
        focused.unwrap_or_else(|| self.timeline())
    }

    /// Shows the live timeline instead of the messages around the read marker.
    pub fn go_live(&self) {
        self.focused
            .send_if_modified(|focused| focused.take().is_some());
    }

    /// Where the unread messages started when the room was opened (`Unread` timelines only)
    pub fn unread_start(&self) -> Option<UnreadStart> {
        self.unread.as_ref().map(|unread| unread.start.clone())
    }

    /// Shows the part of the timeline with the first message that was unread when the room was
    /// opened, and returns that message.
    pub async fn show_unread(&self) -> Result<Option<String>> {
        let Some(UnreadSince { marker, start }) = &self.unread else {
            return Ok(None);
        };
        if let Some(first) = &start.event_id {
            let first = parse_event_id(first)?;
            if reveal(&self.shown(), &first).await? {
                return Ok(start.event_id.clone());
            }
            if reveal(&self.timeline(), &first).await? {
                self.go_live();
                return Ok(start.event_id.clone());
            }
        }
        let Some((focused, start)) = first_unread(&self.room, marker).await? else {
            // The SDK keeps what it once loaded around the marker, which misses all that came since
            let live = self.timeline();
            let first = unread_start_after(&live, marker).await;
            let Some(first) = first.and_then(|start| start.event_id) else {
                return Ok(None);
            };
            reveal(&live, &parse_event_id(&first)?).await?;
            self.go_live();
            return Ok(Some(first));
        };
        self.focused.send_replace(Some(Arc::new(focused)));
        Ok(start.event_id)
    }

    /// Shows the part of the timeline with this message, however old it is. `false` if it isn't in
    /// the room, or this timeline can't show another part (only `Unread` ones can).
    pub async fn show_event(&self, event_id: &str) -> Result<bool> {
        let event_id = parse_event_id(event_id)?;
        if reveal(&self.shown(), &event_id).await? {
            return Ok(true);
        }
        if !matches!(self.kind, TimelineKind::Unread) {
            return Ok(false);
        }
        if reveal(&self.timeline(), &event_id).await? {
            self.go_live();
            return Ok(true);
        }
        let focused =
            build_focused(&self.room, event_focus(event_id.clone(), EVENT_CONTEXT)).await?;
        let found = has_event(&focused, &event_id).await;
        if found {
            self.focused.send_replace(Some(Arc::new(focused)));
        }
        Ok(found)
    }

    /// Loads a thread's older replies until `event_id` shows. `false` if the message isn't part of
    /// this thread, so it is in the room.
    pub async fn show_in_thread(&self, event_id: &str) -> Result<bool> {
        let Some(root) = &self.thread_root else {
            return Ok(false);
        };
        let event_id = parse_event_id(event_id)?;
        if has_event(&self.shown(), &event_id).await {
            return Ok(true);
        }
        if event_id != *root {
            let event = self.room.load_or_fetch_event(&event_id, None).await?;
            let event_root = matrix_sdk::serde_helpers::extract_thread_root(event.raw());
            if event_root.as_ref() != Some(root) {
                return Ok(false);
            }
        }
        loop {
            let at_start = self.paginate_back(THREAD_PAGE).await?;
            if has_event(&self.shown(), &event_id).await {
                return Ok(true);
            }
            if at_start {
                break;
            }
        }
        // The SDK adds what it loaded to the timeline in a task of its own, a moment later
        let timeline = self.shown();
        let (_, updates) = timeline.subscribe().await;
        let mut updates = std::pin::pin!(updates);
        let shows = async {
            while !has_event(&timeline, &event_id).await {
                if updates.next().await.is_none() {
                    return false;
                }
            }
            true
        };
        match matrix_sdk::timeout::timeout(shows, SHOWN_TIMEOUT).await {
            Ok(true) => Ok(true),
            _ => Err(Error::Sdk("the thread doesn't show this message".into())),
        }
    }

    /// Streams `focused` or, without it, the live timeline (built again whenever its updates end)
    async fn stream(
        &self,
        focused: Option<Arc<Timeline>>,
        mut on_update: impl FnMut(Vec<ListDiff<TimelineEntry>>),
    ) {
        use futures_util::future::{select, Either};
        let own = self.own_user.as_ref();
        // Threads and the pinned list show every image on its own
        let groupable = matches!(
            self.kind,
            TimelineKind::Main | TimelineKind::Unread | TimelineKind::Event { .. }
        );
        let mut display_changes = self.display.subscribe();
        let mut server_thread_changes = self.threads.changes();
        let _server_threads_guard = groupable.then(|| {
            let threads = self.threads.clone();
            let room = self.room.clone();
            matrix_sdk::executor::AbortOnDrop::new(matrix_sdk::executor::spawn(async move {
                threads.keep_up(&room).await;
            }))
        });
        crate::live_location::load(&self.room, &self.live_locations).await;
        let mut live_changes = self.live_locations.subscribe();
        let mut live = live_changes.borrow_and_update().clone();
        let _live_locations_guard = {
            let views = self.live_locations.clone();
            let room = self.room.clone();
            matrix_sdk::executor::AbortOnDrop::new(matrix_sdk::executor::spawn(async move {
                crate::live_location::keep_up(&room, &views).await;
            }))
        };
        let mut shaper = Shaper::new(groupable, display_changes.borrow_and_update().clone());
        let mut deleted_replies = DeletedReplies::default();
        let mut ends_without_updates = 0;
        let mut rebuild_failures = 0;
        let (poll_tx, mut poll_rx) =
            futures_channel::mpsc::unbounded::<(OwnedEventId, serde_json::Value)>();
        let sdk = self.room.client();
        let room_id = self.room.room_id();
        let mut room_updates = sdk.subscribe_to_room_updates(room_id);
        let _poll_response_guard =
            sdk.event_handler_drop_guard(sdk.add_room_event_handler(room_id, {
                let poll_tx = poll_tx.clone();
                move |event: OriginalSyncPollResponseEvent| {
                    let poll_tx = poll_tx.clone();
                    async move {
                        let raw = serde_json::json!({
                            "type": "m.poll.response",
                            "event_id": event.event_id,
                            "sender": event.sender,
                            "origin_server_ts": event.origin_server_ts,
                            "content": event.content,
                        });
                        let _ = poll_tx
                            .unbounded_send((event.content.relates_to.event_id.clone(), raw));
                    }
                }
            }));
        let _poll_end_guard = sdk.event_handler_drop_guard(sdk.add_room_event_handler(room_id, {
            let poll_tx = poll_tx.clone();
            move |event: OriginalSyncPollEndEvent| {
                let poll_tx = poll_tx.clone();
                async move {
                    let raw = serde_json::json!({
                        "type": "m.poll.end",
                        "event_id": event.event_id,
                        "sender": event.sender,
                        "origin_server_ts": event.origin_server_ts,
                        "content": event.content,
                    });
                    let _ =
                        poll_tx.unbounded_send((event.content.relates_to.event_id.clone(), raw));
                }
            }
        }));
        let _poll_edit_guard = sdk.event_handler_drop_guard(sdk.add_room_event_handler(room_id, {
            let poll_tx = poll_tx.clone();
            move |event: OriginalSyncPollStartEvent| {
                let poll_tx = poll_tx.clone();
                async move {
                    if let Some(Relation::Replacement(replacement)) = &event.content.relates_to {
                        let raw = serde_json::json!({
                            "type": "m.poll.start",
                            "event_id": event.event_id,
                            "sender": event.sender,
                            "origin_server_ts": event.origin_server_ts,
                            "content": event.content,
                        });
                        let _ = poll_tx.unbounded_send((replacement.event_id.clone(), raw));
                    }
                }
            }
        }));
        loop {
            let timeline = focused.clone().unwrap_or_else(|| self.timeline());
            // A thread paints after a small batch; the rest of the page follows once its first
            // rows are out, instead of holding the panel on "Loading" for the whole batch
            let first = match self.kind {
                TimelineKind::Thread { .. } => THREAD_FIRST_PAGE,
                _ => FIRST_PAGE,
            };
            let mut rest = 0;
            if !has_messages(&timeline.items().await) {
                if let Err(error) = self.paginate_back(first).await {
                    tracing::debug!(room = %self.room.room_id(), %error, "couldn't load the first page");
                }
                rest = FIRST_PAGE.saturating_sub(first);
            }
            let (items, stream) = timeline.subscribe().await;
            tracing::debug!(room = %self.room.room_id(), items = items.len(), "timeline subscribed");
            let mut shown = items.clone();
            let mut calls = self.call_tiles(&shown).await;
            let mut outside = OutsidePersonas::new();
            load_outside_personas(&self.room, &items, &mut outside).await;
            let personas = persona_lookup(&items, &outside);
            let mut echoes = Echoes::default();
            echoes.pair(&shown, own, &personas);
            if groupable {
                deleted_replies.update(&self.room, &shown).await;
            }
            let mut readers = match self.kind {
                TimelineKind::Pinned => Readers::off(),
                TimelineKind::Event { .. } => Readers::new(None, false),
                _ => Readers::new(self.thread_root.as_deref(), focused.is_none()),
            };
            readers.update(&self.room, &shown, &deleted_replies).await;
            let mut threads = ThreadCounts::default();
            let mut thread_counts = FuturesUnordered::new();
            let outdated = threads.outdated(&shown);
            if !outdated.is_empty() {
                thread_counts.push(load_thread_counts(self.room.clone(), outdated));
            }
            let mut polls = StablePolls::default();
            let mut poll_updates = FuturesUnordered::new();
            for (poll_id, sender, block, extra) in polls.outdated(&shown) {
                poll_updates.push(load_stable_poll(
                    self.room.clone(),
                    poll_id,
                    sender,
                    block,
                    extra,
                    own.cloned(),
                ));
            }
            let mut entries: Vec<TimelineEntry> = items
                .iter()
                .map(|item| {
                    deleted_replies
                        .hide(echoes.entry(item, own, &personas))
                        .with_call(calls.get(item_id(item)))
                        .with_poll(polls.poll_view(item))
                        .with_live_location(&live)
                        .with_readers(readers.of(item_id(item)))
                })
                .collect();
            drop(personas);
            if groupable {
                for entry in &mut entries {
                    self.threads.apply_entry(&self.room, entry).await;
                }
            }
            if let Some(root) = &self.thread_root {
                shaper.deleted.update(&self.room, root, &entries).await;
            }
            on_update(shaper.reset(entries));
            if rest > 0 {
                // The diffs this produces reach the app through `stream` below
                if let Err(error) = self.paginate_back(rest).await {
                    tracing::debug!(room = %self.room.room_id(), %error, "couldn't load the rest of the first page");
                }
            }
            pin_mut!(stream);
            let mut delivered = false;
            loop {
                enum Wake {
                    Diffs(Option<Vec<VectorDiff<Arc<TimelineItem>>>>),
                    DisplayChanged,
                    ThreadCounts(Vec<(OwnedEventId, u32)>),
                    ServerThreads,
                    PollUpdated(OwnedEventId, PollView),
                    PollEvent(OwnedEventId, serde_json::Value),
                    LiveLocations,
                    Readers,
                }
                let next_wake = {
                    let display_changed = std::pin::pin!(display_changes.changed());
                    let counted = std::pin::pin!(async {
                        match thread_counts.next().await {
                            Some(counts) => counts,
                            None => std::future::pending().await,
                        }
                    });
                    let server_threads = std::pin::pin!(async {
                        if groupable && server_thread_changes.changed().await.is_ok() {
                            return;
                        }
                        std::future::pending::<()>().await;
                    });
                    let poll_loaded = std::pin::pin!(async {
                        match poll_updates.next().await {
                            Some(update) => update,
                            None => std::future::pending().await,
                        }
                    });
                    let poll_arrived = std::pin::pin!(async {
                        match poll_rx.next().await {
                            Some(ev) => ev,
                            None => std::future::pending().await,
                        }
                    });
                    let live_changed = std::pin::pin!(live_changes.changed());
                    let read = std::pin::pin!(async {
                        loop {
                            match room_updates.recv().await {
                                Ok(update) if readers.receive(&update) => return,
                                Ok(_) => {}
                                Err(RecvError::Lagged(_)) => {
                                    readers.outdate();
                                    return;
                                }
                                Err(RecvError::Closed) => std::future::pending().await,
                            }
                        }
                    });
                    match select(
                        stream.next(),
                        select(
                            select(display_changed, select(counted, server_threads)),
                            select(
                                select(poll_loaded, live_changed),
                                select(poll_arrived, read),
                            ),
                        ),
                    )
                    .await
                    {
                        Either::Left((diffs, _)) => Wake::Diffs(diffs),
                        Either::Right((Either::Left((Either::Left(_), _)), _)) => {
                            Wake::DisplayChanged
                        }
                        Either::Right((
                            Either::Left((Either::Right((Either::Left((counts, _)), _)), _)),
                            _,
                        )) => Wake::ThreadCounts(counts),
                        Either::Right((
                            Either::Left((Either::Right((Either::Right(_), _)), _)),
                            _,
                        )) => Wake::ServerThreads,
                        Either::Right((
                            Either::Right((
                                Either::Left((Either::Left(((poll_id, view), _)), _)),
                                _,
                            )),
                            _,
                        )) => Wake::PollUpdated(poll_id, view),
                        Either::Right((
                            Either::Right((Either::Left((Either::Right(_), _)), _)),
                            _,
                        )) => Wake::LiveLocations,
                        Either::Right((
                            Either::Right((Either::Right((Either::Left((event, _)), _)), _)),
                            _,
                        )) => Wake::PollEvent(event.0, event.1),
                        Either::Right((
                            Either::Right((Either::Right((Either::Right(_), _)), _)),
                            _,
                        )) => Wake::Readers,
                    }
                };
                let diffs = match next_wake {
                    Wake::Diffs(Some(diffs)) => diffs,
                    Wake::Diffs(None) => break,
                    Wake::DisplayChanged => {
                        let display = display_changes.borrow_and_update().clone();
                        let update = shaper.set_display(display);
                        if !update.is_empty() {
                            on_update(update);
                        }
                        continue;
                    }
                    Wake::ThreadCounts(counts) => {
                        for (id, count) in counts {
                            threads.answered(&id, count);
                            let Some(index) = shown.iter().position(|item| {
                                item.as_event().and_then(|event| event.event_id()) == Some(&*id)
                            }) else {
                                continue;
                            };
                            let item = &shown[index];
                            let personas = persona_lookup(&shown, &outside);
                            let mut value = echoes
                                .entry(item, own, &personas)
                                .with_call(calls.get(item_id(item)))
                                .with_replies(threads.replies(item))
                                .with_poll(polls.poll_view(item))
                                .with_live_location(&live)
                                .with_readers(readers.of(item_id(item)));
                            if groupable {
                                self.threads.apply_entry(&self.room, &mut value).await;
                            }
                            let update = shaper.apply(vec![ListDiff::Set { index, value }]);
                            if !update.is_empty() {
                                on_update(update);
                            }
                        }
                        continue;
                    }
                    Wake::ServerThreads => {
                        let mut updated = Vec::new();
                        let personas = persona_lookup(&shown, &outside);
                        for (index, item) in shown.iter().enumerate() {
                            let id = item_id(item);
                            let mut value = deleted_replies
                                .hide(echoes.entry(item, own, &personas))
                                .with_call(calls.get(id))
                                .with_replies(threads.replies(item))
                                .with_poll(polls.poll_view(item))
                                .with_live_location(&live)
                                .with_readers(readers.of(item_id(item)));
                            if self.threads.apply_entry(&self.room, &mut value).await {
                                updated.push(ListDiff::Set { index, value });
                            }
                        }
                        if !updated.is_empty() {
                            let update = shaper.apply(updated);
                            if !update.is_empty() {
                                on_update(update);
                            }
                        }
                        continue;
                    }
                    Wake::LiveLocations => {
                        let before =
                            std::mem::replace(&mut live, live_changes.borrow_and_update().clone());
                        let find = |views: &[LiveLocationView], id: &str| {
                            views.iter().find(|view| view.event_id == id).cloned()
                        };
                        let personas = persona_lookup(&shown, &outside);
                        let mut updated = Vec::new();
                        for (index, item) in shown.iter().enumerate() {
                            let Some(id) = item
                                .as_event()
                                .filter(|event| event.content().as_live_location_state().is_some())
                                .and_then(|event| event.event_id())
                            else {
                                continue;
                            };
                            if find(&before, id.as_str()) != find(&live, id.as_str()) {
                                let value = echoes
                                    .entry(item, own, &personas)
                                    .with_live_location(&live)
                                    .with_readers(readers.of(item_id(item)));
                                updated.push(ListDiff::Set { index, value });
                            }
                        }
                        if !updated.is_empty() {
                            let update = shaper.apply(updated);
                            if !update.is_empty() {
                                on_update(update);
                            }
                        }
                        continue;
                    }
                    Wake::Readers => {
                        let changed = readers.update(&self.room, &shown, &deleted_replies).await;
                        let mut updated = Vec::with_capacity(changed.len());
                        let personas = persona_lookup(&shown, &outside);
                        for index in changed {
                            let item = &shown[index];
                            let mut value = deleted_replies
                                .hide(echoes.entry(item, own, &personas))
                                .with_call(calls.get(item_id(item)))
                                .with_replies(threads.replies(item))
                                .with_poll(polls.poll_view(item))
                                .with_readers(readers.of(item_id(item)))
                                .with_live_location(&live);
                            if groupable {
                                self.threads.apply_entry(&self.room, &mut value).await;
                            }
                            updated.push(ListDiff::Set { index, value });
                        }
                        if !updated.is_empty() {
                            let update = shaper.apply(updated);
                            if !update.is_empty() {
                                on_update(update);
                            }
                        }
                        continue;
                    }
                    Wake::PollEvent(poll_id, raw) => {
                        if let Some((poll_id, sender, block, extra)) =
                            polls.record_live(&poll_id, raw)
                        {
                            poll_updates.push(load_stable_poll(
                                self.room.clone(),
                                poll_id,
                                sender,
                                block,
                                extra,
                                own.cloned(),
                            ));
                        }
                        continue;
                    }
                    Wake::PollUpdated(poll_id, view) => {
                        polls.views.insert(poll_id.clone(), view);
                        let Some(index) = shown.iter().position(|item| {
                            item.as_event().and_then(|event| event.event_id()) == Some(&*poll_id)
                        }) else {
                            continue;
                        };
                        let item = &shown[index];
                        let personas = persona_lookup(&shown, &outside);
                        let mut value = deleted_replies
                            .hide(echoes.entry(item, own, &personas))
                            .with_call(calls.get(item_id(item)))
                            .with_replies(threads.replies(item))
                            .with_poll(polls.poll_view(item))
                            .with_live_location(&live)
                            .with_readers(readers.of(item_id(item)));
                        if groupable {
                            self.threads.apply_entry(&self.room, &mut value).await;
                        }
                        let update = shaper.apply(vec![ListDiff::Set { index, value }]);
                        if !update.is_empty() {
                            on_update(update);
                        }
                        continue;
                    }
                };
                delivered = true;
                tracing::debug!(room = %self.room.room_id(), diffs = diffs.len(), "timeline updates");
                let mut touched: HashSet<String> = HashSet::new();
                for diff in &diffs {
                    diff_values(diff, |item| {
                        touched.insert(item_id(item).to_owned());
                    });
                    diff.clone().apply(&mut shown);
                }
                load_outside_personas(&self.room, &shown, &mut outside).await;
                let personas = persona_lookup(&shown, &outside);
                let mut changed = echoes.pair(&shown, own, &personas);
                if groupable {
                    let found = deleted_replies.update(&self.room, &shown).await;
                    changed.extend(shown.iter().enumerate().filter_map(|(index, item)| {
                        let id = item.as_event()?.event_id()?;
                        found.iter().any(|found| found == id).then_some(index)
                    }));
                }
                changed.extend(readers.update(&self.room, &shown, &deleted_replies).await);
                changed.sort_unstable();
                changed.dedup();
                let outdated = threads.outdated(&shown);
                if !outdated.is_empty() {
                    thread_counts.push(load_thread_counts(self.room.clone(), outdated));
                }
                for (poll_id, sender, block, extra) in polls.outdated(&shown) {
                    poll_updates.push(load_stable_poll(
                        self.room.clone(),
                        poll_id,
                        sender,
                        block,
                        extra,
                        own.cloned(),
                    ));
                }
                // New messages at the end and changed ones leave the deleted replies where they are
                let moved = diffs.iter().any(|diff| {
                    !matches!(
                        diff,
                        VectorDiff::Set { .. }
                            | VectorDiff::PushBack { .. }
                            | VectorDiff::Append { .. }
                    )
                });
                let mut mapped: Vec<ListDiff<TimelineEntry>> = diffs
                    .into_iter()
                    .map(|diff| {
                        ListDiff::map(diff, |item: &Arc<TimelineItem>| {
                            deleted_replies
                                .hide(echoes.entry(item, own, &personas))
                                .with_replies(threads.replies(item))
                                .with_poll(polls.poll_view(item))
                                .with_live_location(&live)
                                .with_readers(readers.of(item_id(item)))
                        })
                    })
                    .collect();
                // Indices are of `shown` after the diffs, so these go last
                for index in changed {
                    let item = &shown[index];
                    let id = item_id(item);
                    touched.insert(id.to_owned());
                    mapped.push(ListDiff::Set {
                        index,
                        value: deleted_replies
                            .hide(echoes.entry(item, own, &personas))
                            .with_call(calls.get(id))
                            .with_replies(threads.replies(item))
                            .with_poll(polls.poll_view(item))
                            .with_live_location(&live)
                            .with_readers(readers.of(item_id(item))),
                    });
                }
                if groupable {
                    for diff in &mut mapped {
                        match diff {
                            ListDiff::Reset { values } | ListDiff::Append { values } => {
                                for value in values {
                                    self.threads.apply_entry(&self.room, value).await;
                                }
                            }
                            ListDiff::PushFront { value }
                            | ListDiff::PushBack { value }
                            | ListDiff::Insert { value, .. }
                            | ListDiff::Set { value, .. } => {
                                self.threads.apply_entry(&self.room, value).await;
                            }
                            ListDiff::Remove { .. }
                            | ListDiff::PopFront
                            | ListDiff::PopBack
                            | ListDiff::Truncate { .. }
                            | ListDiff::Clear => {}
                        }
                    }
                }
                if let Some(root) = self.thread_root.as_ref().filter(|_| moved) {
                    let flat = std::mem::take(&mut shaper.flat);
                    shaper.deleted.update(&self.room, root, &flat).await;
                    shaper.flat = flat;
                }
                // The diffs go out first; the call tiles are worked out after and sent as their
                // own update, so computing them never holds this batch (or the next poll) up.
                let update = shaper.apply(mapped);
                if !update.is_empty() {
                    on_update(update);
                }
                let fresh = self.call_tiles(&shown).await;
                if !fresh.is_empty() || !calls.is_empty() {
                    let mut tiles = Vec::new();
                    for (index, item) in shown.iter().enumerate() {
                        let id = item_id(item);
                        let tile = fresh.get(id);
                        if tile != calls.get(id) || (tile.is_some() && touched.contains(id)) {
                            let mut value = echoes
                                .entry(item, own, &personas)
                                .with_call(tile)
                                .with_replies(threads.replies(item))
                                .with_poll(polls.poll_view(item))
                                .with_live_location(&live)
                                .with_readers(readers.of(item_id(item)));
                            if groupable {
                                self.threads.apply_entry(&self.room, &mut value).await;
                            }
                            tiles.push(ListDiff::Set { index, value });
                        }
                    }
                    if !tiles.is_empty() {
                        let update = shaper.apply(tiles);
                        if !update.is_empty() {
                            on_update(update);
                        }
                    }
                }
                calls = fresh;
            }
            if focused.is_some() {
                // The messages around the read marker stopped updating: show the live ones
                self.go_live();
                return;
            }
            ends_without_updates = if delivered {
                0
            } else {
                ends_without_updates + 1
            };
            if should_rebuild(ends_without_updates) {
                tracing::warn!(room = %self.room.room_id(), "timeline updates ended, rebuilding the timeline");
            } else {
                // Never return (and freeze the room on the last frame): pause with backoff,
                // then rebuild below. `ends_without_updates` keeps counting past the threshold,
                // so a stream that keeps ending empty waits longer each time until it delivers.
                let wait = rebuild_backoff(ends_without_updates);
                tracing::warn!(room = %self.room.room_id(), wait = ?wait, ends_without_updates, "timeline updates keep ending, backing off before rebuilding");
                matrix_sdk::sleep::sleep(wait).await;
            }
            match self.rebuild().await {
                Ok(()) => rebuild_failures = 0,
                Err(error) => {
                    rebuild_failures += 1;
                    let wait = rebuild_backoff(rebuild_failures);
                    tracing::warn!(room = %self.room.room_id(), wait = ?wait, %error, "couldn't rebuild the timeline, backing off");
                    matrix_sdk::sleep::sleep(wait).await;
                }
            }
        }
    }

    /// Tells the core what the app shows, so it lays the timeline out to match: images sent
    /// together as one grid, hidden events left out, `grouped` set on messages that continue the
    /// one above. Until the app calls it, entries go out as the timeline has them.
    pub fn set_display(&self, display: TimelineDisplay) {
        self.display.send_if_modified(|current| {
            let changed = current.as_ref() != Some(&display);
            *current = Some(display);
            changed
        });
    }

    /// The tile of every call in the loaded items, keyed by the item showing it
    async fn call_tiles(
        &self,
        items: &Vector<Arc<TimelineItem>>,
    ) -> HashMap<String, crate::call_history::CallHistoryView> {
        let calls = crate::call_history::call_items(items.iter());
        if calls.is_empty() {
            return HashMap::new();
        }
        let timeline = self.timeline();
        let room = timeline.room();
        let client = room.client();
        let own = (
            client
                .user_id()
                .map(ToString::to_string)
                .unwrap_or_default(),
            client
                .device_id()
                .map(ToString::to_string)
                .unwrap_or_default(),
        );
        let membership = crate::call_history::own_membership(items.iter(), &own.0);
        let live = crate::calls::has_live_call_members(room, own.clone()).await;
        crate::call_history::call_tiles(&calls, live, &own.0, &membership)
    }

    /// Loads older events until a few more items show. Returns `true` once the start has been
    /// reached.
    pub async fn paginate_back(&self, events: u16) -> Result<bool> {
        let _paginating = self.paginating.lock().await;
        let timeline = self.shown();
        let wanted = shown_count(&timeline).await + MIN_NEW_ITEMS;
        let (rounds, max_batch) = if self.thread_root.is_some() {
            (THREAD_ROUNDS, events.max(1))
        } else {
            (MAIN_ROUNDS, MAX_MAIN_BATCH.max(events))
        };
        let mut batch = events.max(1);
        for _ in 0..rounds {
            if timeline.paginate_backwards(batch).await? {
                return Ok(true);
            }
            if shown_count(&timeline).await >= wanted {
                return Ok(false);
            }
            batch = batch.saturating_mul(2).min(max_batch);
        }
        Ok(false)
    }

    /// How many events the timeline holds now
    async fn shown_count(&self) -> usize {
        shown_count(&self.shown()).await
    }

    /// Loads newer messages in a timeline opened at an event or at the read marker; true once it
    /// reached the latest (and, from the read marker, shows the live timeline).
    pub async fn paginate_forward(&self, events: u16) -> Result<bool> {
        let focused = self.focused.borrow().clone();
        let Some(focused) = focused
            .or_else(|| matches!(self.kind, TimelineKind::Event { .. }).then(|| self.timeline()))
        else {
            return Ok(true);
        };
        let _paginating = self.paginating.lock().await;
        let before = shown_count(&focused).await;
        for _ in 0..MAIN_ROUNDS {
            let at_end = focused.paginate_forwards(events.max(1)).await?;
            if shown_count(&focused).await > before {
                return Ok(false);
            }
            if at_end {
                // It misses whatever comes from now on, so the next visit loads it again
                self.around_marker
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .take();
                self.go_live();
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Sends a text message (Markdown is rendered to HTML), optionally as a reply.
    /// Sends a text, emote or notice. Without `html` the body is read as Markdown.
    pub async fn send_message(
        &self,
        kind: MessageKind,
        body: &str,
        html: Option<&str>,
        reply_to: Option<&str>,
        mentions: Option<MentionsInput>,
        link_preview: Option<crate::LinkPreviewChoice>,
    ) -> Result<()> {
        use matrix_sdk::ruma::events::room::message::MessageType;
        self.go_live();
        let room = self.timeline().room().clone();
        // A trigger picks a persona and comes off the text; otherwise the defaults apply
        let (persona, body, html) = crate::personas::outgoing_text(&room, body, html).await;
        let html = html.or_else(|| crate::content::markdown_to_html(&body));
        let (body, html) = (body.as_str(), html.as_deref());
        let msgtype = match (kind, html) {
            (MessageKind::Text, Some(html)) => MessageType::text_html(body, html),
            (MessageKind::Text, None) => MessageType::text_plain(body),
            (MessageKind::Emote, Some(html)) => MessageType::emote_html(body, html),
            (MessageKind::Emote, None) => MessageType::emote_plain(body),
            (MessageKind::Notice, Some(html)) => MessageType::notice_html(body, html),
            (MessageKind::Notice, None) => MessageType::notice_plain(body),
        };
        let mut extra = None;
        let msgtype = match persona {
            Some(persona) => {
                let outgoing = crate::personas::Outgoing::new(&room, &persona, true).await;
                let map = extra.get_or_insert_with(Default::default);
                crate::personas::stamped(msgtype, None, &outgoing, map)?
            }
            None => msgtype,
        };
        let mut content = RoomMessageEventContentWithoutRelation::new(msgtype);
        if let Some(input) = mentions {
            content = content.add_mentions(mentions_of(input));
        }
        if let Some(choice) = link_preview {
            if let Some(fields) =
                crate::link_previews::content_for(&room, &self.server_previews, choice).await
            {
                extra.get_or_insert_with(Default::default).extend(fields);
            }
        }
        let content = self.related(content, reply_to).await?;
        self.timeline()
            .send_with_extra_content(content.into(), extra)
            .await?;
        Ok(())
    }

    /// Adds the relation to the message replied to and the thread. Without any the SDK adds the
    /// open thread itself.
    async fn related(
        &self,
        content: RoomMessageEventContentWithoutRelation,
        reply_to: Option<&str>,
    ) -> Result<RoomMessageEventContent> {
        use matrix_sdk::{
            room::reply::{EnforceThread, Reply},
            ruma::events::room::message::{AddMentions, ReplyWithinThread},
        };
        let Some(event_id) = self.reply_target(reply_to).await? else {
            return Ok(content.with_relation(None));
        };
        // Built here rather than with `send_reply`, which can't carry extra fields
        let reply = Reply {
            event_id,
            enforce_thread: if self.thread_root.is_some() {
                EnforceThread::Threaded(ReplyWithinThread::Yes)
            } else {
                EnforceThread::MaybeThreaded
            },
            add_mentions: AddMentions::Yes,
        };
        self.room
            .make_reply_event(content, reply)
            .await
            .map_err(|e| Error::Sdk(e.to_string()))
    }

    /// The message to reply to. In a thread, none once it is deleted: it no longer names its
    /// thread, so the SDK would start a new one under it.
    async fn reply_target(&self, reply_to: Option<&str>) -> Result<Option<OwnedEventId>> {
        let Some(id) = reply_to.map(parse_event_id).transpose()? else {
            return Ok(None);
        };
        if self.thread_root.is_none() || self.thread_root.as_ref() == Some(&id) {
            return Ok(Some(id));
        }
        let Ok(event) = self.room.load_or_fetch_event(&id, None).await else {
            return Ok(Some(id));
        };
        let deleted = event
            .raw()
            .deserialize()
            .is_ok_and(|event| event.is_redacted());
        Ok((!deleted).then_some(id))
    }

    /// Sends any message-like event content (stickers, edits, custom types) with a local echo.
    /// Relations (`m.relates_to`) in the content are kept as given.
    pub async fn send_event(&self, event_type: &str, content: serde_json::Value) -> Result<()> {
        use matrix_sdk::ruma::events::EventContentFromType;
        let mut content = content;
        let is_edit = content
            .pointer("/m.relates_to/rel_type")
            .and_then(serde_json::Value::as_str)
            == Some("m.replace");
        let room = self.timeline().room().clone();
        if is_edit && event_type == "m.room.message" {
            // An edit keeps the persona the message was sent with
            let original = content
                .pointer("/m.relates_to/event_id")
                .and_then(serde_json::Value::as_str)
                .map(ToOwned::to_owned);
            if let Some(outgoing) = match original {
                Some(id) => self.kept_persona(&id).await,
                None => None,
            } {
                crate::personas::stamp_edit(&mut content, &outgoing);
            }
        } else if matches!(event_type, "m.room.message" | "m.sticker") {
            if let Some(persona) = crate::personas::outgoing_default(&room).await {
                let outgoing = crate::personas::Outgoing::new(&room, &persona, true).await;
                crate::personas::stamp_content(&mut content, &outgoing);
                if let Some(body) = content.get("body").and_then(serde_json::Value::as_str) {
                    crate::personas::remember_sent(body, outgoing.view());
                }
            }
        }
        let raw =
            serde_json::value::to_raw_value(&content).map_err(|e| Error::Sdk(e.to_string()))?;
        if is_edit {
            // Sent as given: typed contents drop the fallback text and stable blocks of edits
            self.timeline()
                .room()
                .send_queue()
                .send_raw(Raw::from_json(raw), event_type.to_owned())
                .await
                .map_err(|e| Error::Sdk(e.to_string()))?;
            return Ok(());
        }
        self.go_live();
        let typed = AnyMessageLikeEventContent::from_parts(event_type, &raw)
            .map_err(|e| Error::Sdk(e.to_string()))?;
        let extra = match content {
            serde_json::Value::Object(map) => unshadowed(&typed, map),
            _ => None,
        };
        self.timeline()
            .send_with_extra_content(typed, extra)
            .await?;
        Ok(())
    }

    /// Tries a failed message again.
    pub async fn retry_send(&self, item_key: &str) -> Result<()> {
        self.go_live();
        let id = parse_item_key(item_key)?;
        let item = self
            .timeline()
            .items()
            .await
            .iter()
            .find_map(|item| item.as_event().filter(|e| e.identifier() == id).cloned())
            .ok_or_else(|| Error::InvalidId("no such message".into()))?;
        let handle = item
            .local_echo_send_handle()
            .ok_or_else(|| Error::InvalidId("already sent".into()))?;
        handle
            .unwedge()
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?;
        // An earlier network failure may have turned the queue off: the retry goes out now
        self.room.send_queue().set_enabled(true);
        Ok(())
    }

    /// Shares a location (`geo:lat,long`).
    pub async fn send_location(
        &self,
        body: &str,
        geo_uri: &str,
        description: Option<&str>,
    ) -> Result<()> {
        self.go_live();
        use matrix_sdk::ruma::events::location::AssetType;
        use matrix_sdk::ruma::events::{
            location::LocationContent,
            room::message::{LocationMessageEventContent, MessageType},
        };
        let mut location = LocationMessageEventContent::new(body.to_owned(), geo_uri.to_owned())
            .with_asset_type(AssetType::Self_)
            .with_ts(MilliSecondsSinceUnixEpoch::now());
        let mut details = LocationContent::new(geo_uri.to_owned());
        details.description = description.map(ToOwned::to_owned);
        location.location = Some(details);
        let content = RoomMessageEventContent::new(MessageType::Location(location));
        self.timeline().send(content.into()).await?;
        Ok(())
    }

    pub async fn send_text(&self, body: &str, reply_to: Option<&str>) -> Result<()> {
        self.send_message(MessageKind::Text, body, None, reply_to, None, None)
            .await
    }

    /// Sends a message with ready-made HTML (custom emoji). The HTML is sanitised by receivers.
    pub async fn send_html(&self, body: &str, html: &str, reply_to: Option<&str>) -> Result<()> {
        self.send_message(MessageKind::Text, body, Some(html), reply_to, None, None)
            .await
    }

    /// Sends a sticker from a pack.
    pub async fn send_sticker(&self, body: &str, url: &str) -> Result<()> {
        self.go_live();
        use matrix_sdk::ruma::events::{room::ImageInfo, sticker::StickerEventContent};
        let content = StickerEventContent::new(body.to_owned(), ImageInfo::new(), url.into());
        let room = self.timeline().room().clone();
        let extra = match crate::personas::outgoing_default(&room).await {
            Some(persona) => {
                let outgoing = crate::personas::Outgoing::new(&room, &persona, false).await;
                crate::personas::remember_sent(body, outgoing.view());
                Some(outgoing.extra())
            }
            None => None,
        };
        self.timeline()
            .send_with_extra_content(content.into(), extra)
            .await?;
        Ok(())
    }

    /// Replaces the text of one of the user's own messages.
    pub async fn edit_text(
        &self,
        item_key: &str,
        body: &str,
        html: Option<&str>,
        mentions: Option<MentionsInput>,
    ) -> Result<()> {
        let edited = self.with_spoilers(item_key, body, html).await;
        let html = edited
            .html
            .filter(|h| !h.trim().is_empty())
            .or_else(|| crate::content::markdown_to_html(&edited.body));
        let mut content = match html {
            Some(html) => RoomMessageEventContentWithoutRelation::text_html(edited.body, html),
            None => RoomMessageEventContentWithoutRelation::text_plain(edited.body),
        };
        if let Some(mentions) = mentions {
            content = content.add_mentions(mentions_of(mentions));
        }
        // The SDK's edit would drop the persona: send the edit with it kept
        if let Some((event_id, _, outgoing)) = self.persona_edit(item_key).await {
            let new_content =
                serde_json::to_value(&content).map_err(|e| Error::Sdk(e.to_string()))?;
            return self
                .send_persona_edit(&event_id, new_content, &outgoing)
                .await;
        }
        self.shown()
            .edit(
                &parse_item_key(item_key)?,
                EditedContent::RoomMessage(content),
            )
            .await?;
        Ok(())
    }

    /// The ID and current content of the gallery message `item_key`; none for other messages and
    /// for one that isn't sent yet.
    async fn gallery(&self, item_key: &str) -> Result<Option<(String, serde_json::Value)>> {
        let id = parse_item_key(item_key)?;
        let items = self.timeline().items().await;
        let Some(event) = items
            .iter()
            .find_map(|item| item.as_event().filter(|e| e.identifier() == id))
        else {
            return Ok(None);
        };
        let content = event
            .latest_json()
            .or_else(|| event.original_json())
            .and_then(|raw| raw.get_field::<serde_json::Value>("content").ok().flatten())
            .map(|content| content.get("m.new_content").cloned().unwrap_or(content));
        Ok(match (event.event_id(), content) {
            (Some(event_id), Some(content)) if is_gallery(&content) => {
                Some((event_id.to_string(), content))
            }
            _ => None,
        })
    }

    pub async fn edit_caption(
        &self,
        item_key: &str,
        caption: &str,
        html: Option<&str>,
        mentions: Option<MentionsInput>,
    ) -> Result<()> {
        use matrix_sdk::ruma::events::room::message::FormattedBody;
        let edited = self.with_spoilers(item_key, caption, html).await;
        let html = edited.html.as_deref();
        let caption = Some(edited.body.trim()).filter(|c| !c.is_empty());
        if let Some((event_id, current)) = self.gallery(item_key).await? {
            let edit = gallery_caption_edit(&current, &event_id, caption, html, mentions.as_ref())
                .ok_or_else(|| Error::Sdk("this gallery can't be edited".into()))?;
            return self.send_event("m.room.message", edit).await;
        }
        let formatted_caption = caption.and_then(|c| match html.filter(|h| !h.trim().is_empty()) {
            Some(html) => Some(FormattedBody::html(html)),
            None => crate::content::markdown_to_html(c).map(FormattedBody::html),
        });
        if let Some((event_id, current, outgoing)) = self.persona_edit(item_key).await {
            let mut new_content = current;
            let map = new_content
                .as_object_mut()
                .ok_or_else(|| Error::InvalidId("message".into()))?;
            for key in ["m.relates_to", "m.new_content", "format", "formatted_body"] {
                map.remove(key);
            }
            let filename = map
                .get("filename")
                .or_else(|| map.get("body"))
                .cloned()
                .unwrap_or_default();
            map.insert("filename".into(), filename.clone());
            match caption {
                Some(caption) => {
                    map.insert("body".into(), serde_json::json!(caption));
                    if let Some(formatted) = formatted_caption {
                        map.insert("format".into(), serde_json::json!("org.matrix.custom.html"));
                        map.insert("formatted_body".into(), serde_json::json!(formatted.body));
                    }
                }
                None => {
                    map.insert("body".into(), filename);
                }
            }
            if let Some(mentions) = mentions {
                let mentions = serde_json::to_value(mentions_of(mentions))
                    .map_err(|e| Error::Sdk(e.to_string()))?;
                map.insert("m.mentions".into(), mentions);
            }
            return self
                .send_persona_edit(&event_id, new_content, &outgoing)
                .await;
        }
        self.shown()
            .edit(
                &parse_item_key(item_key)?,
                EditedContent::MediaCaption {
                    caption: caption.map(str::to_owned),
                    formatted_caption,
                    mentions: mentions.map(mentions_of),
                },
            )
            .await?;
        Ok(())
    }

    /// The persona an edit of `event_id` keeps, when the message was sent with one
    async fn kept_persona(&self, event_id: &str) -> Option<crate::personas::Outgoing> {
        let item = self
            .shown()
            .item_by_event_id(&parse_event_id(event_id).ok()?)
            .await?;
        let original: serde_json::Value = item.original_json()?.deserialize_as_unchecked().ok()?;
        let profile = crate::personas::profile_of(original.get("content")?)?;
        Some(crate::personas::Outgoing::kept(profile))
    }

    /// What was typed for an edit, with the `||text||` of the original's spoilers covered again
    async fn with_spoilers(
        &self,
        item_key: &str,
        body: &str,
        html: Option<&str>,
    ) -> crate::spoilers::EditedText {
        let original = match parse_item_key(item_key) {
            Ok(TimelineEventItemId::EventId(id)) => self.shown().item_by_event_id(&id).await,
            Ok(id) => self
                .shown()
                .items()
                .await
                .iter()
                .filter_map(|item| item.as_event())
                .find(|event| event.identifier() == id)
                .cloned(),
            Err(_) => None,
        }
        .and_then(|event| serde_json::to_value(event.content().as_message()?.msgtype()).ok());
        let original = original
            .as_ref()
            .and_then(|content| content.get("formatted_body")?.as_str());
        crate::spoilers::restore(body, html, original)
    }

    /// The event ID, current content and persona of a message sent with a persona
    async fn persona_edit(
        &self,
        item_key: &str,
    ) -> Option<(String, serde_json::Value, crate::personas::Outgoing)> {
        let TimelineEventItemId::EventId(event_id) = parse_item_key(item_key).ok()? else {
            return None;
        };
        let item = self.shown().item_by_event_id(&event_id).await?;
        let original: serde_json::Value = item.original_json()?.deserialize_as_unchecked().ok()?;
        let profile = crate::personas::profile_of(original.get("content")?)?;
        let latest: Option<serde_json::Value> = item
            .latest_json()
            .and_then(|raw| raw.deserialize_as_unchecked().ok());
        let current = latest
            .as_ref()
            .and_then(|l| l.pointer("/content/m.new_content"))
            .or_else(|| original.get("content"))?
            .clone();
        Some((
            event_id.to_string(),
            current,
            crate::personas::Outgoing::kept(profile),
        ))
    }

    async fn send_persona_edit(
        &self,
        event_id: &str,
        new_content: serde_json::Value,
        outgoing: &crate::personas::Outgoing,
    ) -> Result<()> {
        let mut content = serde_json::json!({
            "msgtype": new_content.get("msgtype").cloned().unwrap_or_default(),
            "m.new_content": new_content,
            "m.relates_to": { "rel_type": "m.replace", "event_id": event_id },
        });
        if let Some(format) = content.pointer("/m.new_content/format").cloned() {
            content["format"] = format;
        }
        crate::personas::stamp_edit(&mut content, outgoing);
        let raw =
            serde_json::value::to_raw_value(&content).map_err(|e| Error::Sdk(e.to_string()))?;
        self.timeline()
            .room()
            .send_queue()
            .send_raw(Raw::from_json(raw), "m.room.message".to_owned())
            .await
            .map_err(|e| Error::Sdk(e.to_string()))?;
        Ok(())
    }

    /// The persona a captioned upload goes out with: a trigger in the caption (which comes off
    /// it), otherwise the defaults
    async fn caption_persona(
        &self,
        caption: &mut Option<String>,
        caption_html: &mut Option<String>,
    ) -> Option<crate::SavedPersona> {
        let room = self.timeline().room().clone();
        match caption.clone().filter(|c| !c.trim().is_empty()) {
            Some(text) => {
                let (persona, text, html) =
                    crate::personas::outgoing_text(&room, &text, caption_html.as_deref()).await;
                *caption = Some(text);
                *caption_html = html;
                persona
            }
            None => crate::personas::outgoing_default(&room).await,
        }
    }

    /// Adds the persona to message content about to be sent
    async fn stamp_persona(&self, json: &mut serde_json::Value, persona: crate::SavedPersona) {
        let room = self.timeline().room().clone();
        let outgoing = crate::personas::Outgoing::new(&room, &persona, true).await;
        crate::personas::stamp_content(json, &outgoing);
        if let Some(body) = json.get("body").and_then(serde_json::Value::as_str) {
            crate::personas::remember_sent(body, outgoing.view());
        }
    }

    /// Deletes (redacts) a message.
    pub async fn redact(&self, item_key: &str, reason: Option<&str>) -> Result<()> {
        self.shown()
            .redact(&parse_item_key(item_key)?, reason)
            .await?;
        Ok(())
    }

    /// Adds the reaction, or removes it if the user already reacted with it.
    pub async fn toggle_reaction(&self, item_key: &str, key: &str) -> Result<()> {
        self.shown()
            .toggle_reaction(&parse_item_key(item_key)?, key)
            .await?;
        Ok(())
    }

    /// Toggles a reaction on a group of images: removes the user's own reactions with `key`
    /// from them, or else adds it to the first image.
    pub async fn toggle_group_reaction(&self, item_keys: &[String], key: &str) -> Result<()> {
        let timeline = self.shown();
        let own = self.own_user.as_ref();
        let items = timeline.items().await;
        let mut ids = Vec::with_capacity(item_keys.len());
        let mut mine = Vec::with_capacity(item_keys.len());
        for item_key in item_keys {
            let id = parse_item_key(item_key)?;
            let reacted = items
                .iter()
                .filter_map(|item| item.as_event())
                .find(|event| event.identifier() == id)
                .is_some_and(|event| {
                    own.is_some_and(|own| {
                        event
                            .reactions()
                            .get(key)
                            .is_some_and(|senders| senders.contains_key(own))
                    })
                });
            ids.push(id);
            mine.push(reacted);
        }
        for index in image_groups::reaction_targets(&mine) {
            timeline.toggle_reaction(&ids[index], key).await?;
        }
        Ok(())
    }

    /// Fetches the message that `event_id`, a reply, points at when its preview is `unavailable`.
    pub async fn load_reply_details(&self, event_id: &str) -> Result<()> {
        self.shown()
            .fetch_details_for_event(&parse_event_id(event_id)?)
            .await?;
        Ok(())
    }

    /// Sends a file through the send queue: its local echo shows at once from the media cache
    /// while it uploads, and it is retried like text when the upload fails. Images, video and
    /// audio are shown inline by clients.
    pub async fn send_attachment(
        &self,
        mut attachment: Attachment,
        reply_to: Option<&str>,
    ) -> Result<()> {
        self.go_live();
        let mimetype: mime::Mime = attachment
            .mimetype
            .parse()
            .unwrap_or(mime::APPLICATION_OCTET_STREAM);
        if mimetype.type_() == mime::IMAGE && mimetype.subtype() == mime::SVG {
            // The send queue would make it an `m.image`; SVGs go out as plain files
            let size = attachment.bytes.len() as u64;
            let source = self
                .upload_file(attachment.bytes, &attachment.mimetype, None, |_| {})
                .await?;
            let uploaded = UploadedAttachment {
                source,
                size,
                filename: attachment.filename,
                mimetype: attachment.mimetype,
                caption: attachment.caption,
                caption_html: attachment.caption_html,
                spoiler: attachment.spoiler,
                spoiler_reason: attachment.spoiler_reason,
                mentions: attachment.mentions,
                ..Default::default()
            };
            return self.send_uploaded(uploaded, reply_to).await;
        }
        crate::content::remember_spoiler(
            &attachment.filename,
            attachment.bytes.len() as u64,
            attachment.spoiler,
            attachment.spoiler_reason.as_deref(),
        );
        let mut config = AttachmentConfig {
            info: Some(AttachmentInfo::File(matrix_sdk::attachment::BaseFileInfo {
                size: UInt::new(attachment.bytes.len() as u64),
            })),
            ..Default::default()
        };
        if attachment.voice || mimetype.type_() == mime::AUDIO {
            let audio = matrix_sdk::attachment::BaseAudioInfo {
                duration: attachment.duration_ms.map(std::time::Duration::from_millis),
                size: UInt::new(attachment.bytes.len() as u64),
                waveform: attachment
                    .waveform
                    .as_ref()
                    .map(|w| w.iter().map(|v| f32::from(*v) / 1024.0).collect()),
            };
            config.info = Some(if attachment.voice {
                AttachmentInfo::Voice(audio)
            } else {
                AttachmentInfo::Audio(audio)
            });
        }
        if attachment.spoiler {
            let mut extra = serde_json::Map::new();
            extra.insert("m.spoiler".into(), serde_json::json!(true));
            extra.insert(
                "page.codeberg.everypizza.msc4193.spoiler".into(),
                serde_json::json!(true),
            );
            if let Some(reason) = attachment
                .spoiler_reason
                .clone()
                .filter(|r| !r.trim().is_empty())
            {
                extra.insert("m.spoiler.reason".into(), serde_json::json!(reason));
                extra.insert(
                    "page.codeberg.everypizza.msc4193.spoiler.reason".into(),
                    serde_json::json!(reason),
                );
            }
            config.extra_content = Some(extra);
        }
        if let Some((data, thumb_type, width, height)) = attachment.thumbnail.take() {
            let size = UInt::new(data.len() as u64).unwrap_or_default();
            config.thumbnail = Some(matrix_sdk::attachment::Thumbnail {
                data,
                content_type: thumb_type.parse().unwrap_or(mime::IMAGE_JPEG),
                width: UInt::from(width),
                height: UInt::from(height),
                size,
            });
        }
        if mimetype.type_() == mime::VIDEO {
            config.info = Some(AttachmentInfo::Video(
                matrix_sdk::attachment::BaseVideoInfo {
                    duration: attachment
                        .duration_ms_video
                        .map(std::time::Duration::from_millis),
                    width: attachment.width.map(UInt::from),
                    height: attachment.height.map(UInt::from),
                    size: UInt::new(attachment.bytes.len() as u64),
                    blurhash: attachment.blurhash.clone(),
                },
            ));
        }
        if let Some(input) = attachment.mentions.take() {
            config.mentions = Some(mentions_of(input));
        }
        if mimetype.type_() == mime::IMAGE {
            config.info = Some(AttachmentInfo::Image(BaseImageInfo {
                width: attachment.width.map(UInt::from),
                height: attachment.height.map(UInt::from),
                size: UInt::new(attachment.bytes.len() as u64),
                is_animated: Some(attachment.is_animated),
                blurhash: attachment.blurhash.clone(),
            }));
        }
        let room = self.timeline().room().clone();
        let mut caption = attachment.caption.filter(|c| !c.trim().is_empty());
        let mut caption_html = attachment.caption_html;
        let persona = self.caption_persona(&mut caption, &mut caption_html).await;
        let outgoing = match &persona {
            Some(persona) => {
                Some(crate::personas::Outgoing::new(&room, persona, caption.is_some()).await)
            }
            None => None,
        };
        if let Some(caption) = caption {
            use matrix_sdk::ruma::events::room::message::TextMessageEventContent;
            let text = match caption_html.filter(|h| !h.trim().is_empty()) {
                Some(html) => TextMessageEventContent::html(caption, html),
                None => TextMessageEventContent::markdown(caption),
            };
            config.caption = Some(match &outgoing {
                Some(outgoing) => {
                    let extra = config.extra_content.get_or_insert_with(Default::default);
                    crate::personas::stamped(text, Some("m.text"), outgoing, extra)?
                }
                None => text,
            });
        } else if let Some(outgoing) = &outgoing {
            crate::personas::remember_sent(&attachment.filename, outgoing.view());
            config
                .extra_content
                .get_or_insert_with(Default::default)
                .extend(outgoing.extra());
        }
        config.in_reply_to = self.reply_target(reply_to).await?;
        let source = AttachmentSource::Data {
            bytes: attachment.bytes,
            filename: attachment.filename,
        };
        self.timeline()
            .send_attachment(source, mimetype, config)
            .use_send_queue()
            .await?;
        Ok(())
    }

    /// Uploads a file for this room (encrypted when the room is), reporting progress where
    /// the platform can; returns its source (`{ url }` or `{ file }`) for `send_uploaded`.
    /// Passing a unique `cancel_token` lets `cancel_upload` abort the upload with [`Error::Cancelled`].
    pub async fn upload_file(
        &self,
        mut data: Vec<u8>,
        mimetype: &str,
        cancel_token: Option<&str>,
        mut on_progress: impl FnMut(UploadProgress),
    ) -> Result<serde_json::Value> {
        let work = async {
            let timeline = self.timeline();
            let room = timeline.room();
            let client = room.client();
            let total = data.len() as u64;
            if matches!(mimetype, "video/mp4" | "video/quicktime" | "audio/mp4") {
                crate::faststart::move_index_first(&mut data);
            }
            let encrypted = room.latest_encryption_state().await?.is_encrypted();
            on_progress(UploadProgress { current: 0, total });
            let source = if encrypted {
                let mut reader = std::io::Cursor::new(data);
                let mut upload = client.upload_encrypted_file(&mut reader);
                let progress = upload.subscribe_to_send_progress();
                let file = with_progress(upload.into_future(), progress, &mut on_progress).await?;
                serde_json::json!({ "file": file })
            } else {
                let mime: mime::Mime = mimetype.parse().unwrap_or(mime::APPLICATION_OCTET_STREAM);
                let mut upload = client.media().upload(&mime, data, None);
                let progress = upload.subscribe_to_send_progress();
                let response =
                    with_progress(upload.into_future(), progress, &mut on_progress).await?;
                serde_json::json!({ "url": response.content_uri })
            };
            on_progress(UploadProgress {
                current: total,
                total,
            });
            Ok(source)
        };
        match cancel_token {
            Some(token) => crate::media_download::run_cancellable(&self.uploads, token, work).await,
            None => work.await,
        }
    }

    /// Stops the in-flight `upload_file` started with `token`. Returns true if a running upload
    /// was aborted; otherwise records an early cancel for that token.
    pub fn cancel_upload(&self, token: &str) -> bool {
        self.uploads.lock().unwrap().cancel(token)
    }

    /// Sends a file uploaded with `upload_file`, optionally as a reply (threads are kept).
    pub async fn send_uploaded(
        &self,
        mut attachment: UploadedAttachment,
        reply_to: Option<&str>,
    ) -> Result<()> {
        let persona = self
            .caption_persona(&mut attachment.caption, &mut attachment.caption_html)
            .await;
        crate::content::remember_spoiler(
            &attachment.filename,
            attachment.size,
            attachment.spoiler,
            attachment.spoiler_reason.as_deref(),
        );
        let mut json = attachment.content();
        if let Some(persona) = persona {
            self.stamp_persona(&mut json, persona).await;
        }
        self.send_content(json, reply_to).await
    }

    /// Sends files uploaded with `upload_file` as one gallery message (MSC4274), optionally as a
    /// reply. It is queued, sent and retried as a single message.
    pub async fn send_gallery(
        &self,
        gallery: UploadedGallery,
        reply_to: Option<&str>,
    ) -> Result<()> {
        if gallery.items.is_empty() {
            return Err(Error::Sdk("a gallery needs at least one item".into()));
        }
        let mut gallery = gallery;
        let persona = self
            .caption_persona(&mut gallery.caption, &mut gallery.caption_html)
            .await;
        let mut json = gallery.content();
        if let Some(persona) = persona {
            self.stamp_persona(&mut json, persona).await;
        }
        self.send_content(json, reply_to).await
    }

    /// Sends message content with a local echo, optionally as a reply (threads are kept).
    async fn send_content(
        &self,
        mut json: serde_json::Value,
        reply_to: Option<&str>,
    ) -> Result<()> {
        self.go_live();
        // Types the SDK doesn't know keep every key they were given, so mentions left in there
        // would be written twice
        let mentions = json
            .as_object_mut()
            .and_then(|content| content.remove("m.mentions"));
        let mut typed: RoomMessageEventContentWithoutRelation =
            serde_json::from_value(json.clone()).map_err(|e| Error::Sdk(e.to_string()))?;
        typed.mentions = mentions
            .map(serde_json::from_value)
            .transpose()
            .map_err(|e| Error::Sdk(e.to_string()))?;
        let extra = match json {
            serde_json::Value::Object(map) => Some(map),
            _ => None,
        };
        let content = self.related(typed, reply_to).await?;
        let extra = extra.and_then(|map| unshadowed(&content, map));
        self.timeline()
            .send_with_extra_content(content.into(), extra)
            .await?;
        Ok(())
    }

    /// Starts a poll. `max_selections` 1 is a single-choice poll; undisclosed polls show
    /// results only once ended.
    pub async fn send_poll(
        &self,
        question: &str,
        answers: &[String],
        max_selections: u64,
        undisclosed: bool,
    ) -> Result<()> {
        self.go_live();
        use matrix_sdk::ruma::events::poll::{
            start::PollKind,
            unstable_start::{
                NewUnstablePollStartEventContent, UnstablePollAnswer, UnstablePollAnswers,
                UnstablePollStartContentBlock, UnstablePollStartEventContent,
            },
        };
        let answers: Vec<UnstablePollAnswer> = answers
            .iter()
            .filter(|a| !a.trim().is_empty())
            .enumerate()
            .map(|(i, text)| UnstablePollAnswer::new(format!("a{i}"), text.trim()))
            .collect();
        let answers =
            UnstablePollAnswers::try_from(answers).map_err(|e| Error::InvalidId(e.to_string()))?;
        let mut block = UnstablePollStartContentBlock::new(question.trim(), answers);
        block.kind = if undisclosed {
            PollKind::Undisclosed
        } else {
            PollKind::Disclosed
        };
        block.max_selections = UInt::new(max_selections.max(1)).unwrap_or(UInt::MIN);
        let content =
            UnstablePollStartEventContent::New(NewUnstablePollStartEventContent::new(block));
        self.timeline().send(content.into()).await?;
        Ok(())
    }

    async fn poll_event_type(&self, poll_event_id: &EventId) -> Option<String> {
        let items = self.shown().items().await;
        if let Some(event) = items
            .iter()
            .filter_map(|item| item.as_event())
            .find(|event| event.event_id() == Some(poll_event_id))
        {
            if let Some(event_type) = event
                .original_json()
                .or_else(|| event.latest_json())
                .and_then(|raw| raw.get_field::<String>("type").ok().flatten())
            {
                return Some(event_type);
            }
            if let TimelineItemContent::MsgLike(msg_like) = event.content() {
                return match &msg_like.kind {
                    MsgLikeKind::Poll(_) => Some("org.matrix.msc3381.poll.start".to_owned()),
                    MsgLikeKind::Other(other) => Some(other.event_type().to_string()),
                    _ => None,
                };
            }
        }
        self.room
            .load_or_fetch_event(poll_event_id, None)
            .await
            .ok()?
            .raw()
            .get_field::<String>("type")
            .ok()
            .flatten()
    }

    /// Votes in a poll (replacing earlier votes); an empty list withdraws the vote.
    pub async fn vote(&self, poll_event_id: &str, answer_ids: &[String]) -> Result<()> {
        let id = parse_event_id(poll_event_id)?;
        let content: AnyMessageLikeEventContent = if is_stable_poll_event_type(
            self.poll_event_type(&id).await.as_deref(),
        ) {
            use matrix_sdk::ruma::events::poll::response::{
                PollResponseEventContent, SelectionsContentBlock,
            };
            PollResponseEventContent::new(SelectionsContentBlock::from(answer_ids.to_vec()), id)
                .into()
        } else {
            use matrix_sdk::ruma::events::poll::unstable_response::UnstablePollResponseEventContent;
            UnstablePollResponseEventContent::new(answer_ids.to_vec(), id).into()
        };
        self.timeline().send(content).await?;
        Ok(())
    }

    pub async fn end_poll(&self, poll_event_id: &str) -> Result<()> {
        let id = parse_event_id(poll_event_id)?;
        let content: AnyMessageLikeEventContent =
            if is_stable_poll_event_type(self.poll_event_type(&id).await.as_deref()) {
                use matrix_sdk::ruma::events::poll::end::PollEndEventContent;
                PollEndEventContent::with_plain_text("The poll has ended", id).into()
            } else {
                use matrix_sdk::ruma::events::poll::unstable_end::UnstablePollEndEventContent;
                UnstablePollEndEventContent::new("The poll has ended", id).into()
            };
        self.timeline().send(content).await?;
        Ok(())
    }

    pub async fn pin(&self, event_id: &str) -> Result<()> {
        self.timeline()
            .room()
            .pin_event(&parse_event_id(event_id)?)
            .await?;
        Ok(())
    }

    pub async fn unpin(&self, event_id: &str) -> Result<()> {
        self.timeline()
            .room()
            .unpin_event(&parse_event_id(event_id)?)
            .await?;
        Ok(())
    }

    /// Marks the room's main timeline read up to its latest message (a main-timeline receipt and
    /// the fully-read marker), leaving its threads unread; in a thread, sends only that thread's
    /// receipt on its latest message, so the main timeline stays unread.
    pub async fn mark_as_read(&self, private: bool) -> Result<()> {
        // Opened at the read marker, the user hasn't seen the latest messages yet
        if self.focused.borrow().is_some() {
            return Ok(());
        }
        let timeline = self.timeline();
        let room = timeline.room();
        let Some(root) = &self.thread_root else {
            return mark_room_read(room, private, &self.row_changed, false).await;
        };
        use matrix_sdk::ruma::events::receipt::{ReceiptThread, ReceiptType as StoredReceiptType};
        let (receipt, stored) = if private {
            (ReceiptType::ReadPrivate, StoredReceiptType::ReadPrivate)
        } else {
            (ReceiptType::Read, StoredReceiptType::Read)
        };
        let thread = ReceiptThread::Thread(root.clone());
        let mut refused = None;
        let mut fallback = None;
        let event_id = loop {
            let candidate = match fallback.take() {
                Some(id) => Some(id),
                None => self.latest_receiptable().await,
            };
            let Some(event_id) = candidate else {
                return Ok(());
            };
            let current = room
                .load_user_receipt(stored.clone(), &thread, room.own_user_id())
                .await?
                .map(|(id, _)| id);
            if current.as_ref() == Some(&event_id) {
                return Ok(());
            }
            match room
                .send_single_receipt(receipt.clone(), thread.clone(), event_id.clone())
                .await
            {
                Ok(()) => break event_id,
                // The server refuses a receipt targeting a reply redacted without us noticing.
                Err(error) if error.as_client_api_error().is_some() && refused.is_none() => {
                    refused = Some(event_id);
                    let next = server_latest_receiptable(room, root).await;
                    if next.is_none() || next == refused {
                        return Err(error.into());
                    }
                    fallback = next;
                }
                Err(error) => return Err(error.into()),
            }
        };
        // The thread's unread count and the room's row read the stored receipt: save it now
        // rather than at its sync echo
        store_own_receipt(room, stored, thread, event_id).await;
        let _ = self.row_changed.send(room.room_id().to_owned());
        Ok(())
    }

    async fn latest_receiptable(&self) -> Option<OwnedEventId> {
        self.timeline().items().await.iter().rev().find_map(|item| {
            item.as_event()
                .and_then(|event| event.original_json())
                .and_then(receiptable)
        })
    }

    /// Tells the room the user is (or stopped) typing. Does nothing in a thread: typing notices
    /// can't name one, so the whole room would see it.
    pub async fn set_typing(&self, typing: bool) -> Result<()> {
        if self.thread_root.is_some() {
            return Ok(());
        }
        self.timeline().room().typing_notice(typing).await?;
        Ok(())
    }

    /// Reports the live locations shared in the room now, on every change, while the timeline is
    /// watched. Their messages may be further up than what is loaded.
    pub async fn watch_live_locations(&self, mut on_change: impl FnMut(Vec<LiveLocationView>)) {
        let mut changes = self.live_locations.subscribe();
        loop {
            let views = changes.borrow_and_update().clone();
            on_change(views);
            if changes.changed().await.is_err() {
                return;
            }
        }
    }

    /// Ends the user's own live location in this room, whichever of their devices shares it.
    pub async fn stop_live_location(&self) -> Result<()> {
        match self.room.stop_live_location_share().await {
            Ok(_) | Err(matrix_sdk::BeaconError::NotLive) => Ok(()),
            Err(error) => Err(Error::Sdk(error.to_string())),
        }
    }

    /// Reports who else is typing, on every change.
    pub async fn watch_typing(&self, mut on_change: impl FnMut(Vec<TypingUser>)) {
        let timeline = self.timeline();
        let room = timeline.room();
        let (_guard, mut receiver) = room.subscribe_to_typing_notifications();
        loop {
            match receiver.recv().await {
                Ok(user_ids) => {
                    let mut users = Vec::with_capacity(user_ids.len());
                    for user_id in user_ids {
                        if Some(&user_id) == self.own_user.as_ref() {
                            continue;
                        }
                        let display_name = room
                            .get_member_no_sync(&user_id)
                            .await
                            .ok()
                            .flatten()
                            .and_then(|m| m.display_name().map(ToOwned::to_owned));
                        users.push(TypingUser {
                            user_id: user_id.to_string(),
                            display_name,
                        });
                    }
                    on_change(users);
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    }
}

pub(crate) fn mentions_of(input: MentionsInput) -> matrix_sdk::ruma::events::Mentions {
    let mut mentions = matrix_sdk::ruma::events::Mentions::with_user_ids(
        input
            .user_ids
            .iter()
            .filter_map(|id| OwnedUserId::try_from(id.as_str()).ok()),
    );
    mentions.room = input.room;
    mentions
}

fn unshadowed(
    content: &impl serde::Serialize,
    extra: serde_json::Map<String, serde_json::Value>,
) -> Option<serde_json::Map<String, serde_json::Value>> {
    let own = serde_json::to_value(content).ok()?;
    let rest = without_fields_of(&own, extra);
    (!rest.is_empty()).then_some(rest)
}

fn without_fields_of(
    own: &serde_json::Value,
    extra: serde_json::Map<String, serde_json::Value>,
) -> serde_json::Map<String, serde_json::Value> {
    extra
        .into_iter()
        .filter_map(|(key, value)| match (own.get(&key), value) {
            (None, value) => Some((key, value)),
            (Some(nested @ serde_json::Value::Object(_)), serde_json::Value::Object(map)) => {
                let rest = without_fields_of(nested, map);
                (!rest.is_empty()).then_some((key, serde_json::Value::Object(rest)))
            }
            _ => None,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn raw_event(event: serde_json::Value) -> Raw<AnySyncTimelineEvent> {
        Raw::new(&event).unwrap().cast_unchecked()
    }

    fn message(id: &str) -> serde_json::Value {
        json!({ "type": "m.room.message", "event_id": id, "sender": "@a:x", "origin_server_ts": 1,
            "content": { "msgtype": "m.text", "body": "hi" } })
    }

    fn thread_reply(id: &str) -> serde_json::Value {
        json!({ "type": "m.room.message", "event_id": id, "sender": "@a:x", "origin_server_ts": 1,
            "content": { "msgtype": "m.text", "body": "hi",
                "m.relates_to": { "rel_type": "m.thread", "event_id": "$root" } } })
    }

    #[test]
    fn the_server_count_of_thread_replies_is_read() {
        let unsigned = json!({ "m.relations": { "m.thread": { "count": 130 } } });
        assert_eq!(replies_in(&unsigned), Some(130));
        assert_eq!(replies_in(&json!({ "m.relations": {} })), None);
    }

    #[test]
    fn a_thread_is_asked_about_again_only_while_replies_are_missing() {
        let first = OwnedEventId::try_from("$first").unwrap();
        let next = OwnedEventId::try_from("$next").unwrap();
        let asked = |server| AskedThread {
            server,
            stored: 19,
            latest: Some(first.clone()),
        };
        // Nothing new, or the answer is still on its way
        assert!(!asked(Some(61)).is_outdated(19, Some(&first)));
        assert!(!asked(None).is_outdated(20, Some(&next)));
        // A new reply in a thread with a gap, and one in a complete thread
        assert!(asked(Some(61)).is_outdated(20, Some(&next)));
        assert!(!asked(Some(19)).is_outdated(20, Some(&next)));
        // A reply was deleted
        assert!(asked(Some(19)).is_outdated(18, Some(&first)));
    }

    fn member(id: &str) -> serde_json::Value {
        json!({ "type": "m.room.member", "event_id": id, "sender": "@a:x", "state_key": "@a:x",
            "origin_server_ts": 1, "content": { "membership": "join" } })
    }

    #[test]
    fn receipts_may_point_at_messages_and_thread_replies_but_not_state_or_redactions() {
        assert_eq!(
            receiptable(&raw_event(message("$m"))).map(|id| id.to_string()),
            Some("$m".to_owned())
        );
        // An unthreaded receipt covers threads, so a thread reply is a valid target
        assert_eq!(
            receiptable(&raw_event(thread_reply("$t"))).map(|id| id.to_string()),
            Some("$t".to_owned())
        );
        assert_eq!(receiptable(&raw_event(member("$s"))), None);
        let mut redacted = message("$r");
        redacted["unsigned"] = json!({ "redacted_because": {} });
        assert_eq!(receiptable(&raw_event(redacted)), None);
    }

    #[test]
    fn mark_as_read_targets_the_newest_message_even_in_a_thread() {
        let target = |events: Vec<serde_json::Value>, whole_room: bool| {
            let raws: Vec<_> = events.into_iter().map(raw_event).collect();
            receipt_target(raws.iter(), whole_room).map(|id| id.to_string())
        };
        // Newest first: a thread reply newer than the main timeline's latest message wins
        assert_eq!(
            target(vec![member("$s"), thread_reply("$t"), message("$m")], true),
            Some("$t".to_owned())
        );
        assert_eq!(
            target(vec![message("$m"), thread_reply("$t")], true),
            Some("$m".to_owned())
        );
        // Only state loaded: the newest event, so the room still ends up read
        assert_eq!(
            target(vec![member("$s2"), member("$s1")], true),
            Some("$s2".to_owned())
        );
        assert_eq!(target(Vec::new(), true), None);
    }

    #[test]
    fn opening_the_room_reads_only_its_main_timeline() {
        let target = |events: Vec<serde_json::Value>| {
            let raws: Vec<_> = events.into_iter().map(raw_event).collect();
            receipt_target(raws.iter(), false).map(|id| id.to_string())
        };
        // A main-timeline receipt skips the newer thread reply, so the thread stays unread
        assert_eq!(
            target(vec![thread_reply("$t"), message("$m")]),
            Some("$m".to_owned())
        );
        assert_eq!(
            target(vec![thread_reply("$t"), member("$s")]),
            Some("$s".to_owned())
        );
        assert_eq!(target(vec![thread_reply("$t")]), None);
    }

    #[test]
    fn what_follows_the_read_marker_is_found_by_time_when_it_is_not_a_row() {
        // The rows, oldest first, and when each was sent
        let rows = [("$a", 10), ("$b", 20), ("$c", 30)];
        let after = |read_up_to: ReadUpTo| -> Vec<&str> {
            let sent = |ts: u32| MilliSecondsSinceUnixEpoch(ts.into());
            let rows = rows.iter().enumerate();
            rows.filter(|(index, (_, ts))| read_up_to.is_before(*index, sent(*ts)))
                .map(|(_, (id, _))| *id)
                .collect()
        };
        let sent = |ts: u32| ReadUpTo::Sent(MilliSecondsSinceUnixEpoch(ts.into()));
        // The marker is a row
        assert_eq!(after(ReadUpTo::Row(0)), ["$b", "$c"]);
        // It is a reaction to the first message, sent between the first two
        assert_eq!(after(sent(15)), ["$b", "$c"]);
        // A message sent in the same millisecond as the marker was read with it
        assert_eq!(after(sent(20)), ["$c"]);
        // Nothing follows it
        assert_eq!(after(ReadUpTo::Row(2)), Vec::<&str>::new());
        assert_eq!(after(sent(30)), Vec::<&str>::new());
    }

    #[test]
    fn a_room_is_read_up_to_whichever_marker_is_newest() {
        let from = |mut event: serde_json::Value, sender: &str| {
            event["sender"] = json!(sender);
            event
        };
        let me = OwnedUserId::try_from("@me:x").unwrap();
        // The events are listed newest first
        let since = |events: Vec<serde_json::Value>, markers: &[&str]| {
            let mut since = SinceRead::default();
            events
                .into_iter()
                .map(raw_event)
                .find_map(|raw| since.take(&raw, |id| markers.contains(&id.as_str()), &me));
            let unread: Vec<_> = since.unread.iter().map(|id| id.to_string()).collect();
            (since.read_up_to.map(|id| id.to_string()), unread)
        };
        let events = || {
            ["$d", "$c", "$b", "$a"]
                .map(|id| from(message(id), "@you:x"))
                .to_vec()
        };
        // The receipt is on the newest message while the fully-read marker stayed behind
        assert_eq!(since(events(), &["$a", "$d"]), (Some("$d".into()), vec![]));
        assert_eq!(
            since(events(), &["$b"]),
            (Some("$b".into()), vec!["$d".into(), "$c".into()])
        );
        // Replying read what came before
        let mut replied = events();
        replied[1] = from(message("$c"), "@me:x");
        assert_eq!(
            since(replied, &["$a"]),
            (Some("$c".into()), vec!["$d".into()])
        );
        // Thread replies, also the user's own, and state changes say nothing about the main timeline
        let around = vec![
            from(member("$s"), "@you:x"),
            from(thread_reply("$t"), "@you:x"),
            from(thread_reply("$u"), "@me:x"),
        ];
        assert_eq!(since(around, &["$old"]), (None, vec![]));
    }

    #[test]
    fn a_read_marker_only_moves_forward() {
        let id = |s: &str| OwnedEventId::try_from(s).unwrap();
        let (a, b, c) = (id("$a:x"), id("$b:x"), id("$c:x"));
        // Newest first
        let loaded = [c.as_ref(), b.as_ref(), a.as_ref()];
        let order = |target: &EventId, stored: Option<&EventId>| {
            marker_order(loaded.iter().copied(), target, stored)
        };
        // Newer than the stored receipt, or nothing stored
        assert_eq!(order(&c, Some(&a)), MarkerOrder::Ahead);
        assert_eq!(order(&a, None), MarkerOrder::Ahead);
        // Older or the same: leave it
        assert_eq!(order(&a, Some(&c)), MarkerOrder::NotAhead);
        assert_eq!(order(&b, Some(&b)), MarkerOrder::NotAhead);
        // The stored receipt (or the target) isn't loaded
        assert_eq!(order(&c, Some(&id("$old:x"))), MarkerOrder::Unknown);
        assert_eq!(order(&id("$new:x"), Some(&a)), MarkerOrder::Unknown);
        assert_eq!(
            marker_order(std::iter::empty(), &c, Some(&a)),
            MarkerOrder::Unknown
        );
    }

    #[test]
    fn a_timeline_is_built_again_until_its_updates_keep_ending_empty() {
        assert!(should_rebuild(0));
        assert!(should_rebuild(MAX_IDLE_REBUILDS - 1));
        assert!(!should_rebuild(MAX_IDLE_REBUILDS));
    }

    #[test]
    fn rebuild_backoff_doubles_from_a_second_and_is_capped() {
        assert_eq!(rebuild_backoff(0), Duration::from_secs(1));
        assert_eq!(rebuild_backoff(1), Duration::from_secs(1));
        assert_eq!(rebuild_backoff(2), Duration::from_secs(2));
        assert_eq!(rebuild_backoff(3), Duration::from_secs(4));
        assert_eq!(rebuild_backoff(6), Duration::from_secs(30));
        assert_eq!(rebuild_backoff(u32::MAX), Duration::from_secs(30));
    }

    #[test]
    fn shield_states_map_to_a_colour_and_a_reason() {
        assert_eq!(ShieldView::of(TimelineEventShieldState::None), None);
        assert_eq!(
            ShieldView::of(TimelineEventShieldState::Grey {
                code: TimelineEventShieldStateCode::UnverifiedIdentity
            }),
            Some(ShieldView {
                color: ShieldColor::Grey,
                code: ShieldCode::UnverifiedIdentity
            })
        );
        assert_eq!(
            ShieldView::of(TimelineEventShieldState::Red {
                code: TimelineEventShieldStateCode::SentInClear
            }),
            Some(ShieldView {
                color: ShieldColor::Red,
                code: ShieldCode::SentInClear
            })
        );
        let json = serde_json::to_value(ShieldView {
            color: ShieldColor::Red,
            code: ShieldCode::MismatchedSender,
        })
        .unwrap();
        assert_eq!(json, json!({ "color": "red", "code": "mismatchedSender" }));
    }

    #[test]
    fn custom_content_keeps_only_foreign_namespaced_keys() {
        let content = json!({
            "msgtype": "m.image",
            "body": "a.gif",
            "info": { "w": 1 },
            "m.relates_to": {},
            "org.matrix.msc1767.audio": { "waveform": [1, 2] },
            "xyz.mudrix.gif": { "provider": "giphy", "id": "abc" },
            "io.github.kapsikkum.mudrix.gallery": { "id": "g1", "index": 0, "count": 3 },
        });
        assert_eq!(
            custom_content(&content),
            Some(json!({
                "xyz.mudrix.gif": { "provider": "giphy", "id": "abc" },
                "io.github.kapsikkum.mudrix.gallery": { "id": "g1", "index": 0, "count": 3 },
            }))
        );
        assert_eq!(
            custom_content(&json!({ "msgtype": "m.text", "body": "hi" })),
            None
        );
        assert_eq!(custom_content(&json!("text")), None);
    }

    #[test]
    fn extra_content_never_replaces_the_message() {
        let mut content = json!({ "msgtype": "m.image", "body": "a.png" })
            .as_object()
            .cloned()
            .unwrap();
        merge_extra(
            &mut content,
            Some(json!({ "msgtype": "m.text", "body": "x", "xyz.mudrix.gif": { "id": "1" } })),
        );
        assert_eq!(
            serde_json::Value::Object(content.clone()),
            json!({ "msgtype": "m.image", "body": "a.png", "xyz.mudrix.gif": { "id": "1" } })
        );
        merge_extra(&mut content, Some(json!("not an object")));
        merge_extra(&mut content, None);
        assert_eq!(content.len(), 3);
    }

    #[test]
    fn uploaded_files_carry_their_extra_content() {
        let content = UploadedAttachment {
            source: json!({ "url": "mxc://example.org/abc" }),
            size: 3,
            filename: "a.png".into(),
            mimetype: "image/png".into(),
            extra_content: Some(json!({ "xyz.mudrix.gif": { "provider": "klipy", "id": "9" } })),
            ..Default::default()
        }
        .content();
        assert_eq!(content["xyz.mudrix.gif"]["id"], "9");
        assert_eq!(content["msgtype"], "m.image");
        assert_eq!(content["url"], "mxc://example.org/abc");
    }

    #[test]
    fn uploaded_images_and_videos_carry_their_blurhash() {
        let image = UploadedAttachment {
            source: json!({ "url": "mxc://example.org/abc" }),
            size: 3,
            filename: "a.png".into(),
            mimetype: "image/png".into(),
            blurhash: Some("LEHV6nWB2yk8pyo0adR*.7kCMdnj".into()),
            ..Default::default()
        }
        .content();
        assert_eq!(
            image["info"]["xyz.amorgan.blurhash"],
            "LEHV6nWB2yk8pyo0adR*.7kCMdnj"
        );

        let video = UploadedAttachment {
            source: json!({ "url": "mxc://example.org/vid" }),
            size: 3,
            filename: "a.mp4".into(),
            mimetype: "video/mp4".into(),
            blurhash: Some("LEHV6nWB2yk8".into()),
            ..Default::default()
        }
        .content();
        assert_eq!(video["info"]["xyz.amorgan.blurhash"], "LEHV6nWB2yk8");

        let file = UploadedAttachment {
            source: json!({ "url": "mxc://example.org/doc" }),
            size: 3,
            filename: "a.txt".into(),
            mimetype: "text/plain".into(),
            blurhash: Some("LEHV6nWB2yk8".into()),
            ..Default::default()
        }
        .content();
        assert!(file["info"].get("xyz.amorgan.blurhash").is_none());
    }

    fn sample_gallery() -> UploadedGallery {
        UploadedGallery {
            items: vec![
                UploadedAttachment {
                    source: json!({ "url": "mxc://example.org/a" }),
                    size: 3,
                    filename: "a.png".into(),
                    mimetype: "image/png".into(),
                    caption: Some("dropped".into()),
                    spoiler: true,
                    spoiler_reason: Some("ending".into()),
                    ..Default::default()
                },
                UploadedAttachment {
                    source: json!({ "url": "mxc://example.org/b" }),
                    size: 4,
                    filename: "b.mp4".into(),
                    mimetype: "video/mp4".into(),
                    duration_ms: Some(1500),
                    ..Default::default()
                },
            ],
            caption: Some("Trip **photos**".into()),
            mentions: Some(MentionsInput {
                user_ids: vec!["@bob:example.org".into()],
                room: false,
            }),
            ..Default::default()
        }
    }

    #[test]
    fn a_gallery_is_one_message_with_one_caption() {
        let content = sample_gallery().content();
        assert_eq!(content["msgtype"], "dm.filament.gallery");
        assert_eq!(content["body"], "Trip **photos**");
        assert_eq!(content["formatted_body"], "Trip <strong>photos</strong>");
        assert_eq!(content["m.mentions"]["user_ids"][0], "@bob:example.org");
        let items = content["itemtypes"].as_array().unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["itemtype"], "m.image");
        assert_eq!(items[0]["body"], "a.png");
        assert_eq!(items[0]["url"], "mxc://example.org/a");
        assert_eq!(items[0]["m.spoiler"], true);
        assert_eq!(items[0]["m.spoiler.reason"], "ending");
        assert!(items[0].get("msgtype").is_none());
        assert_eq!(items[1]["itemtype"], "m.video");
        assert_eq!(items[1]["info"]["duration"], 1500);

        let bare = UploadedGallery {
            caption: Some("  ".into()),
            mentions: None,
            ..sample_gallery()
        }
        .content();
        assert_eq!(bare["body"], "");
        assert!(bare.get("formatted_body").is_none());
        assert!(bare.get("m.mentions").is_none());
    }

    #[test]
    fn a_new_gallery_caption_keeps_the_items_as_sent() {
        let current = sample_gallery().content();
        let mentions = MentionsInput {
            user_ids: vec!["@bob:example.org".into(), "@eve:example.org".into()],
            room: false,
        };
        let edit =
            gallery_caption_edit(&current, "$g", Some("Day two"), None, Some(&mentions)).unwrap();
        assert_eq!(edit["m.relates_to"]["rel_type"], "m.replace");
        assert_eq!(edit["m.relates_to"]["event_id"], "$g");
        assert_eq!(edit["body"], "* Day two");
        assert_eq!(edit["m.mentions"]["user_ids"], json!(["@eve:example.org"]));
        let new = &edit["m.new_content"];
        assert_eq!(new["body"], "Day two");
        assert_eq!(new["msgtype"], "dm.filament.gallery");
        assert_eq!(new["itemtypes"], current["itemtypes"]);
        assert_eq!(new["m.mentions"]["user_ids"].as_array().unwrap().len(), 2);

        // The next edit starts from this one, and can take the caption away
        let again = gallery_caption_edit(new, "$g", None, None, None).unwrap();
        assert_eq!(again["m.new_content"]["body"], "");
        assert!(again["m.new_content"].get("formatted_body").is_none());
        assert_eq!(again["m.new_content"]["itemtypes"], current["itemtypes"]);
    }
}

#[cfg(test)]
mod unshadowed_tests {
    use super::unshadowed;

    #[test]
    fn keeps_only_fields_the_content_lacks() {
        let content = serde_json::json!({
            "msgtype": "m.image",
            "body": "a.png",
            "info": { "mimetype": "image/png", "w": 10 },
        });
        let extra = serde_json::json!({
            "msgtype": "m.image",
            "body": "a.png",
            "info": { "mimetype": "image/png", "xyz.amorgan.blurhash": "LEHV6n" },
            "m.spoiler": true,
        });
        let serde_json::Value::Object(extra) = extra else {
            unreachable!()
        };
        let rest = unshadowed(&content, extra).unwrap();
        assert_eq!(
            serde_json::Value::Object(rest),
            serde_json::json!({
                "info": { "xyz.amorgan.blurhash": "LEHV6n" },
                "m.spoiler": true,
            })
        );
    }

    #[test]
    fn nothing_left_is_none() {
        let content = serde_json::json!({ "body": "hi" });
        let serde_json::Value::Object(extra) = serde_json::json!({ "body": "hi" }) else {
            unreachable!()
        };
        assert!(unshadowed(&content, extra).is_none());
    }
}

#[cfg(test)]
mod stable_poll_tests {
    use matrix_sdk::ruma::owned_user_id;
    use serde_json::json;

    use super::{compile_stable_poll, is_stable_poll_event_type};
    use crate::content::parse_stable_poll;

    fn poll_block(
        question: &str,
        kind: &str,
        max_selections: u64,
    ) -> matrix_sdk::ruma::events::poll::start::PollContentBlock {
        parse_stable_poll(Some(&json!({
            "m.poll": {
                "question": { "m.text": [{ "body": question }] },
                "kind": kind,
                "max_selections": max_selections,
                "answers": [
                    { "m.id": "a", "m.text": [{ "body": "Alpha" }] },
                    { "m.id": "b", "m.text": [{ "body": "Beta" }] },
                    { "m.id": "c", "m.text": [{ "body": "Gamma" }] },
                ]
            }
        })))
        .unwrap()
    }

    fn vote(id: &str, sender: &str, ts: u64, selections: &[&str]) -> serde_json::Value {
        json!({
            "event_id": id,
            "type": "m.poll.response",
            "sender": sender,
            "origin_server_ts": ts,
            "content": {
                "m.selections": selections,
                "m.relates_to": { "rel_type": "m.reference", "event_id": "$poll" }
            }
        })
    }

    fn end(id: &str, sender: &str, ts: u64) -> serde_json::Value {
        json!({
            "event_id": id,
            "type": "m.poll.end",
            "sender": sender,
            "origin_server_ts": ts,
            "content": {
                "m.text": [{ "body": "Ended" }],
                "m.relates_to": { "rel_type": "m.reference", "event_id": "$poll" }
            }
        })
    }

    fn edit(id: &str, sender: &str, ts: u64, question: &str, kind: &str) -> serde_json::Value {
        json!({
            "event_id": id,
            "type": "m.poll.start",
            "sender": sender,
            "origin_server_ts": ts,
            "content": {
                "m.relates_to": { "rel_type": "m.replace", "event_id": "$poll" },
                "m.new_content": {
                    "m.poll": {
                        "question": { "m.text": [{ "body": question }] },
                        "kind": kind,
                        "max_selections": 1,
                        "answers": [
                            { "m.id": "a", "m.text": [{ "body": "Alpha 2" }] },
                            { "m.id": "b", "m.text": [{ "body": "Beta 2" }] },
                        ]
                    },
                    "m.text": [{ "body": question }]
                }
            }
        })
    }

    #[test]
    fn picks_response_and_end_family_from_start_event_type() {
        assert!(is_stable_poll_event_type(Some("m.poll.start")));
        assert!(!is_stable_poll_event_type(Some(
            "org.matrix.msc3381.poll.start"
        )));
        assert!(!is_stable_poll_event_type(None));
    }

    #[test]
    fn aggregates_responses_edits_redactions_and_end() {
        let owner = owned_user_id!("@owner:x");
        let bob = owned_user_id!("@bob:x");
        let initial = poll_block("Pick one?", "m.disclosed", 1);

        let mut redacted_vote = vote("$r_red", "@bob:x", 25, &["b"]);
        redacted_vote["unsigned"] = json!({ "redacted_because": { "sender": "@bob:x" } });

        let related = vec![
            vote("$r1", "@owner:x", 10, &["a"]),
            // Latest vote by owner replaces earlier vote
            vote("$r2", "@owner:x", 20, &["b"]),
            // Redacted copy overrides unredacted duplicate
            vote("$r_red", "@bob:x", 25, &["b"]),
            redacted_vote,
            // Unknown answer spoils vote
            vote("$r_bad", "@eve:x", 30, &["missing"]),
            // Non-owner end is ignored
            end("$e_other", "@bob:x", 35),
            // Valid replacement from owner updates text and kind
            edit("$ed1", "@owner:x", 40, "Pick again?", "m.undisclosed"),
            // Replacement from non-owner is ignored
            edit("$ed_bad", "@bob:x", 45, "Hijacked?", "m.disclosed"),
            // Owner closes poll at ts 50
            end("$e1", "@owner:x", 50),
            // Vote and edit after end are ignored
            vote("$r_late", "@bob:x", 60, &["a"]),
            edit("$ed_late", "@owner:x", 70, "Too late?", "m.disclosed"),
            // Bob voted before end
            vote("$r_bob", "@bob:x", 45, &["a"]),
        ];

        let view = compile_stable_poll(&owner, &initial, &related, Some(&owner));
        assert_eq!(view.question, "Pick again?");
        assert!(view.undisclosed);
        assert!(view.ended);
        assert_eq!(view.my_votes, vec!["b"]);
        assert_eq!(view.total_votes, 2);
        assert_eq!(
            view.answers
                .iter()
                .map(|a| (a.id.as_str(), a.text.as_str(), a.votes))
                .collect::<Vec<_>>(),
            vec![("a", "Alpha 2", 1), ("b", "Beta 2", 1)]
        );

        // Withdrawal (empty selections) clears prior vote
        let withdrawn = vec![
            vote("$w1", "@bob:x", 10, &["a"]),
            vote("$w2", "@bob:x", 20, &[]),
        ];
        let view = compile_stable_poll(&owner, &initial, &withdrawn, Some(&bob));
        assert!(!view.ended);
        assert!(view.my_votes.is_empty());
        assert_eq!(view.total_votes, 0);
    }

    #[test]
    fn enforces_max_selections_when_compiling_stable_poll() {
        let owner = owned_user_id!("@owner:x");
        let initial = poll_block("Pick two?", "m.disclosed", 2);
        let related = vec![vote("$v1", "@owner:x", 10, &["a", "b", "c"])];
        let view = compile_stable_poll(&owner, &initial, &related, Some(&owner));
        assert_eq!(view.max_selections, 2);
        assert_eq!(view.my_votes, vec!["a", "b"]);
        assert_eq!(view.total_votes, 1);
        assert_eq!(view.answers[2].votes, 0);
    }
}
