use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

use eyeball_im::VectorDiff;
use futures_util::{pin_mut, stream, Stream, StreamExt};
use matrix_sdk::{
    deserialized_responses::{RawAnySyncOrStrippedState, SyncOrStrippedState, TimelineEventKind},
    event_cache::{EventCacheDropHandles, RoomEventCache},
    latest_events::{LatestEventValue, LatestEvents, LocalLatestEventValue},
    room::RoomMember,
    ruma::RoomVersionId,
    ruma::{
        api::client::room::{
            create_room::v3::{CreationContent, Request as CreateRoomRequest, RoomPreset},
            Visibility,
        },
        events::{
            room::{
                create::RoomCreateEventContent,
                encryption::RoomEncryptionEventContent,
                message::{OriginalSyncRoomMessageEvent, Relation},
            },
            space::{child::SpaceChildEventContent, parent::SpaceParentEventContent},
            tag::{TagInfo, TagName, UserTagName},
            InitialStateEvent, StateEventType, SyncStateEvent,
        },
        room::RoomType,
        serde::Raw,
        OwnedRoomId, OwnedServerName, RoomId, RoomOrAliasId, UserId,
    },
    Room, RoomDisplayName, RoomMemberships, RoomState,
};
use matrix_sdk_ui::room_list_service::{
    filters::{
        new_filter_all, new_filter_category, new_filter_deduplicate_versions, new_filter_favourite,
        new_filter_identifiers, new_filter_invite, new_filter_non_left,
        new_filter_normalized_match_room_name, new_filter_read_receipts, BoxedFilterFn,
        ReadReceiptsCategory, RoomCategory,
    },
    RoomListItem,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{
    joining::{list_direct, unlist_direct, ChangedElsewhere},
    live_location::BEACON_INFO_TYPES,
    Error, ListDiff, MudrixClient, Result,
};
use matrix_sdk::notification_settings::RoomNotificationMode;
use matrix_sdk_base::RoomInfoNotableUpdateReasons;

/// The room tag a local archive writes. It is a user tag, so other clients ignore it: the room
/// stays joined, new messages still arrive, and Element keeps showing it in its own list.
const ARCHIVE_TAG: &str = "u.archived";

/// Global account data with each archived room's archive time. Sliding sync does not deliver room
/// tags, so this is what Mudrix itself reads; the tag above is best-effort for other clients.
const ARCHIVED_ROOMS_EVENT: &str = "io.github.kapsikkum.mudrix.archived_rooms";

/// What a room list row needs, without touching the SDK.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct RoomSummary {
    pub id: String,
    pub name: Option<String>,
    pub avatar_url: Option<String>,
    pub is_direct: bool,
    pub is_invite: bool,
    pub is_favourite: bool,
    /// Unread messages in the main timeline; thread replies show on their thread instead
    pub unread_messages: u64,
    /// Unread mentions of the user, in the main timeline and in every thread
    pub unread_mentions: u64,
    /// Threads the user started, replied in or is mentioned in that have unread replies
    pub unread_threads: u64,
    pub unread_notifications: u64,
    pub marked_unread: bool,
    pub is_voice: bool,
    pub is_low_priority: bool,
    /// Tagged `u.archived` by this user; hidden from the main list, still joined and syncing
    pub is_archived: bool,
    /// Replaced by a newer room (upgraded)
    pub is_tombstoned: bool,
    pub is_encrypted: bool,
    /// The other person in a direct chat
    pub dm_user_id: Option<String>,
    pub topic: Option<String>,
    pub canonical_alias: Option<String>,
    pub member_count: u64,
    /// The room's own notification setting, if it has one: `all`, `mentions` or `mute`
    pub notification_mode: Option<crate::NotificationMode>,
    /// Users in the room's call, oldest first, once each
    pub call_participants: Vec<String>,
    /// This device is in the room's call
    pub in_call: bool,
    /// The user is in the room's call on another device, not on this one
    pub in_call_elsewhere: bool,
    /// Milliseconds since the Unix epoch of the latest message, sticker, poll or call (not a
    /// reaction, an edit or a state change), for sorting and "5 min ago"
    pub last_activity: Option<u64>,
    /// The `origin_server_ts` of the latest loaded event, as the server sent it (not clamped to
    /// this device's clock), for comparing against read receipts
    pub latest_event_ts: Option<u64>,
    /// Milliseconds since the Unix epoch of the room's `m.room.create` event, for sorting the
    /// room list by age; `null` for an invite whose stripped state carries no timestamp
    pub created_at: Option<u64>,
    pub is_space: bool,
    /// Asked to join ("knocked") and waiting for an answer; not a member yet
    pub is_knocked: bool,
    /// The other person's name in a direct chat (or the inviter's for a DM invite)
    pub dm_user_name: Option<String>,
    pub dm_user_avatar: Option<String>,
    /// The latest message, for a one-line preview in the room list; `null` for a room with
    /// nothing to show yet (an invite, or a latest event that isn't a message)
    pub last_message: Option<LastMessage>,
    /// Everyone else left; `name` is what the room was called before
    pub is_empty: bool,
    /// The user may post messages; true while the room's power levels are unknown
    pub can_post: bool,
}

/// What the latest message of a room is, so the app can show a localized label when [`body`] is
/// empty.
///
/// [`body`]: LastMessage::body
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum LastMessageKind {
    /// A text message (or a notice, or an emote); the only kind with a body
    Text,
    Image,
    Video,
    Audio,
    File,
    Sticker,
    Poll,
    /// A call invite or a call notification
    Call,
    /// Someone shared where they are for a while
    LiveLocation,
    /// Something else, or an event that must not be shown (not yet decrypted)
    Other,
}

/// The one-line preview of a room's latest message
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct LastMessage {
    /// Plain text of at most 140 characters: the reply fallback stripped, whitespace collapsed.
    /// Empty for every non-text kind, and for an event that can't be shown.
    pub body: String,
    pub sender_id: String,
    /// The sender's display name, omitted when it's the user's own message
    pub sender_name: Option<String>,
    /// Sent by the user, from this or another of their devices
    pub is_own: bool,
    /// Milliseconds since the Unix epoch of the message
    pub timestamp: u64,
    pub kind: LastMessageKind,
}

/// The room's name, without the SDK's placeholders: `Empty Room` and `Empty Room (was X)` are
/// not names a person set, so the app can show its own fallback (and the name it had before)
/// instead. Computes the name when the SDK hasn't cached one yet, e.g. for a room restored from
/// the store before its state was synced.
pub(crate) async fn room_display_name(room: &Room) -> Option<String> {
    if let Some(name) = room.cached_display_name() {
        // The cache only holds `Empty` until the state that names the room arrives (the SDK
        // recomputes it, and re-emits the room, when that happens)
        return real_name(room, name);
    }
    let name = room.display_name().await.ok()?;
    real_name(room, name)
}

fn real_name(room: &Room, name: RoomDisplayName) -> Option<String> {
    let name = match name {
        RoomDisplayName::Named(name) | RoomDisplayName::Aliased(name) => name,
        // The cached name can be older than the name loaded for a room that synced without state
        RoomDisplayName::Calculated(name) | RoomDisplayName::EmptyWas(name) => {
            room.name().unwrap_or(name)
        }
        RoomDisplayName::Empty => room.name()?,
    };
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_owned())
}

/// A DM without its own picture shows the other person's, from the room's heroes. Only the direct
/// target's hero counts: never another member's picture.
fn dm_avatar(room: &Room) -> Option<matrix_sdk::ruma::OwnedMxcUri> {
    let target = room.direct_targets().into_iter().next()?;
    let info = room.clone_info();
    info.heroes()
        .iter()
        .find(|hero| target.as_user_id() == Some(hero.user_id.as_ref()))
        .and_then(|hero| hero.avatar_url.clone())
}

/// The avatar a room is shown with: its own configured avatar when it has one, otherwise — only
/// for an actual DM — the partner's. A non-DM without a room avatar (an ordinary two-member room
/// or a space included) shows none, so the app draws a placeholder instead of a member's photo.
fn pick_room_avatar<'a>(
    explicit: Option<&'a str>,
    is_direct: bool,
    partner: Option<&'a str>,
) -> Option<&'a str> {
    explicit.or(if is_direct { partner } else { None })
}

/// A room's own configured avatar (`m.room.avatar`), and nothing else. For summaries and DM
/// headers the partner's picture is layered on by [`pick_room_avatar`]; details, spaces and
/// notifications show the room's art only.
///
/// Some servers sync the other member's picture as the picture of a room with two members, so
/// outside DMs only the avatar event counts. The room list always asks the server for it.
pub(crate) async fn explicit_avatar_url(room: &Room) -> Option<String> {
    let synced = room.avatar_url()?.to_string();
    if room.state() != RoomState::Joined || room.direct_targets_length() > 0 {
        return Some(synced);
    }
    match room.get_state_event(StateEventType::RoomAvatar, "").await {
        Ok(event) => avatar_of_event(&state_event_value(event?)?),
        Err(_) => Some(synced),
    }
}

fn avatar_of_event(event: &Value) -> Option<String> {
    str_at(event, "/content/url")
        .filter(|url| !url.is_empty())
        .map(ToOwned::to_owned)
}

fn state_event_value(raw: RawAnySyncOrStrippedState) -> Option<Value> {
    match raw {
        RawAnySyncOrStrippedState::Sync(raw) => raw.deserialize_as_unchecked().ok(),
        RawAnySyncOrStrippedState::Stripped(raw) => raw.deserialize_as_unchecked().ok(),
    }
}

/// Whether a failed SDK request is the homeserver's not-found (`M_NOT_FOUND`), the one leave
/// failure a stale local room explains. Network, permission and other failures are not this.
fn is_not_found(error: &matrix_sdk::Error) -> bool {
    matches!(
        error.client_api_error_kind(),
        Some(matrix_sdk::ruma::api::error::ErrorKind::NotFound)
    )
}

/// Whether the homeserver's joined-rooms list confirms the account is out of `room_id`.
fn confirmed_left(joined_rooms: &[OwnedRoomId], room_id: &RoomId) -> bool {
    !joined_rooms.iter().any(|id| id == room_id)
}

/// What a room list row needs beyond the room's cached info, read from the store and the event
/// cache (see [`room_extras`])
#[derive(Clone, Debug, Default)]
pub(crate) struct RoomExtras {
    name: Option<String>,
    /// The room's own avatar (see [`explicit_avatar_url`])
    avatar_url: Option<String>,
    dm_user_id: Option<String>,
    dm_user_name: Option<String>,
    dm_user_avatar: Option<String>,
    unread: Option<UnreadCounts>,
    unread_threads: u64,
    last_activity: Option<u64>,
    latest_event_ts: Option<u64>,
    created_at: Option<u64>,
    last_message: Option<LastMessage>,
    call: crate::calls::RoomCallState,
    /// When the room was archived (the `u.archived` tag's order), milliseconds since the epoch;
    /// `None` when it is not archived or the tag carries no order
    archived_at: Option<u64>,
    can_post: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct UnreadCounts {
    messages: u64,
    notifications: u64,
    mentions: u64,
}

impl RoomSummary {
    pub(crate) fn with_extras(room: &Room, extras: Option<&RoomExtras>) -> Self {
        let dm_user_id = extras.and_then(|e| e.dm_user_id.clone()).or_else(|| {
            room.direct_targets()
                .into_iter()
                .next()
                .map(|t| t.to_string())
        });
        let is_direct = dm_user_id.is_some();
        let unread = extras.and_then(|e| e.unread);
        // The room's own avatar, or the partner's for a DM without one; a non-DM never borrows a
        // member's picture (see `pick_room_avatar`)
        let explicit_avatar = extras.and_then(|e| e.avatar_url.clone());
        let partner_avatar = extras
            .and_then(|e| e.dm_user_avatar.clone())
            .or_else(|| dm_avatar(room).map(|url| url.to_string()));
        let avatar_url = pick_room_avatar(
            explicit_avatar.as_deref(),
            is_direct,
            partner_avatar.as_deref(),
        )
        .map(ToOwned::to_owned);
        Self {
            id: room.room_id().to_string(),
            // Extras carry the name resolved without the SDK's placeholders; a row without them
            // (none today) still never shows `Empty Room`
            name: match extras {
                Some(extras) => extras.name.clone(),
                None => room.cached_display_name().and_then(|name| match name {
                    RoomDisplayName::Named(name)
                    | RoomDisplayName::Aliased(name)
                    | RoomDisplayName::Calculated(name)
                    | RoomDisplayName::EmptyWas(name) => Some(name),
                    RoomDisplayName::Empty => None,
                }),
            },
            avatar_url,
            is_direct,
            is_invite: room.state() == RoomState::Invited,
            is_favourite: room.is_favourite(),
            unread_messages: unread.map_or(room.num_unread_messages(), |u| u.messages),
            unread_mentions: unread.map_or(room.num_unread_mentions(), |u| u.mentions),
            unread_threads: extras.map_or(0, |e| e.unread_threads),
            unread_notifications: unread
                .map_or(room.num_unread_notifications(), |u| u.notifications),
            marked_unread: room.is_marked_unread(),
            is_low_priority: room.is_low_priority(),
            is_archived: extras.and_then(|e| e.archived_at).is_some(),
            is_tombstoned: room.is_tombstoned(),
            is_encrypted: room.encryption_state().is_encrypted(),
            dm_user_id,
            topic: room.topic(),
            canonical_alias: room.canonical_alias().map(|a| a.to_string()),
            member_count: room.joined_members_count(),
            notification_mode: room.cached_user_defined_notification_mode().map(Into::into),
            is_voice: room
                .room_type()
                .is_some_and(|t| t.to_string() == crate::calls::VOICE_ROOM_TYPE),
            call_participants: extras
                .map(|e| e.call.participants.clone())
                .unwrap_or_default(),
            in_call: extras.is_some_and(|e| e.call.joined),
            in_call_elsewhere: extras.is_some_and(|e| e.call.joined_elsewhere),
            last_activity: extras
                .and_then(|e| e.last_activity)
                .or_else(|| latest_event_activity(room, is_direct)),
            latest_event_ts: extras.and_then(|e| e.latest_event_ts),
            created_at: extras.and_then(|e| e.created_at),
            is_space: room.is_space(),
            is_knocked: room.state() == RoomState::Knocked,
            dm_user_name: extras.and_then(|e| e.dm_user_name.clone()),
            dm_user_avatar: extras.and_then(|e| e.dm_user_avatar.clone()),
            last_message: extras.and_then(|e| e.last_message.clone()),
            is_empty: matches!(
                room.cached_display_name(),
                Some(RoomDisplayName::EmptyWas(_))
            ),
            can_post: extras.is_none_or(|e| e.can_post),
        }
    }
}

/// Which rooms the list shows
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum RoomKind {
    #[default]
    All,
    People,
    Groups,
    Unread,
    Favourites,
    Invites,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct RoomFilter {
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub kind: RoomKind,
    /// Only rooms inside this joined space (at any depth)
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub space_id: Option<String>,
    /// Fuzzy room-name search
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub query: Option<String>,
}

/// Options for a new room or space
#[derive(Clone, Debug, Default, Deserialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase", default)]
pub struct CreateRoomOptions {
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub name: String,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub topic: Option<String>,
    /// Listed in the room directory and joinable by anyone
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub is_public: bool,
    /// `#alias:server` local part for public rooms
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub alias: Option<String>,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub is_space: bool,
    /// A room that is a call: joining it joins the call (MSC3417)
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub is_voice: bool,
    /// Adds the new room to this space
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub parent_space_id: Option<String>,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub invite: Vec<String>,
    /// End-to-end encryption for private rooms (on unless false)
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub encrypted: Option<bool>,
    /// Other homeservers may join (on unless false)
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub federate: Option<bool>,
    /// `knock` (ask to join) or `restricted` (members of the parent space may join); private
    /// rooms are invite-only otherwise
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub access: Option<String>,
    /// Extra room creators (room version 12)
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub founders: Vec<String>,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub room_version: Option<String>,
    /// Sent as the power level override (the server replaces each top-level key it contains);
    /// voice rooms get call-friendly levels when this is empty
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub power_levels: Option<serde_json::Value>,
    /// Extra state at creation: `{ type, state_key, content }`
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub initial_state: Vec<serde_json::Value>,
}

/// Who invited the user to a room
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct InviteInfo {
    pub inviter_id: String,
    pub inviter_name: Option<String>,
    pub inviter_avatar: Option<String>,
    /// When the invite was sent, or else the room's latest event
    pub timestamp: Option<u64>,
    /// The message the inviter added to the invite
    pub reason: Option<String>,
}

const VOICE_ROOM_CALL_STATE: &str = "org.matrix.msc3401.call";

/// A room list diff touching more rows than this is painted before the rows' extras are read
const QUICK_PAINT_ROOMS: usize = 8;

/// The power levels a new voice room gets unless the app passes its own. The server applies an
/// override key by key, so `events` is the whole map: anything left out would fall back to
/// `state_default`.
fn voice_room_power_levels(is_public: bool) -> Value {
    let mut events = serde_json::json!({
        "m.room.name": 50,
        "m.room.avatar": 50,
        "m.room.canonical_alias": 50,
        "m.room.history_visibility": 100,
        "m.room.power_levels": 100,
        "m.room.encryption": 100,
        "m.room.server_acl": 100,
        "m.room.tombstone": 100,
        crate::calls::CALL_MEMBER_EVENT: 0,
    });
    if is_public {
        events["m.call.invite"] = serde_json::json!(50);
    }
    serde_json::json!({ "events": events })
}

pub(crate) fn parse_room_id(id: &str) -> Result<&RoomId> {
    <&RoomId>::try_from(id).map_err(|e| Error::InvalidId(e.to_string()))
}

pub(crate) fn parse_user_id(id: &str) -> Result<&UserId> {
    <&UserId>::try_from(id).map_err(|e| Error::InvalidId(e.to_string()))
}

/// Per-account state for `start_dm`: one gate serializing every open on this
/// client, and the DMs this client created this session, by user.
///
/// The registry is memory only. It is populated solely from a successful
/// `create_dm` return in this session — never from a friendship-room hint or a
/// room scan — so reusing an entry cannot launder an unverified server hint into
/// a DM. It covers the window where the SDK has already written `m.direct` on
/// the server but sync has not delivered it here yet, so the ordinary
/// `get_dm_rooms` lookup still misses the room that was just made. Entries are
/// re-checked on every reuse (see `pending_created_dm_usable`) and dropped as
/// soon as they stop being a joined two-person room.
pub(crate) struct DmOpenState {
    /// Held across a whole open (hint check, `m.direct` check, creation, linking):
    /// a concurrent caller waits, then repeats those checks and finds the first
    /// caller's room instead of creating a second one.
    gate: tokio::sync::Mutex<()>,
    /// Rooms created as DMs by this client this session, keyed by the other user
    created: std::sync::Mutex<HashMap<matrix_sdk::ruma::OwnedUserId, OwnedRoomId>>,
}

impl Default for DmOpenState {
    fn default() -> Self {
        Self {
            gate: tokio::sync::Mutex::new(()),
            created: std::sync::Mutex::new(HashMap::new()),
        }
    }
}

impl DmOpenState {
    pub(crate) async fn lock<'a>(&'a self) -> tokio::sync::MutexGuard<'a, ()> {
        self.gate.lock().await
    }

    fn remember(&self, user_id: &UserId, room_id: &RoomId) {
        self.created
            .lock()
            .unwrap()
            .insert(user_id.to_owned(), room_id.to_owned());
    }

    fn created_for(&self, user_id: &UserId) -> Option<OwnedRoomId> {
        self.created.lock().unwrap().get(user_id).cloned()
    }

    /// Drops a room for whoever it was created for: it is no longer meant as a DM
    fn forget_room(&self, room_id: &RoomId) {
        self.created.lock().unwrap().retain(|_, id| id != room_id);
    }

    /// Drops `user_id`'s entry only if it still names `room_id`: a stale check must
    /// never evict a newer room created for the same person in the meantime.
    fn forget(&self, user_id: &UserId, room_id: &RoomId) {
        let owned = room_id.to_owned();
        let mut created = self.created.lock().unwrap();
        if created.get(user_id) == Some(&owned) {
            created.remove(user_id);
        }
    }
}

/// Whether a room this client created as a DM this session may be returned again
/// while `m.direct` has not synced here yet. `user_known_inactive` and
/// `own_known_not_joined` are each true only when a local member record is present
/// and says so: a just-created room often has no member records locally yet
/// (`active_members_count` 0), and that unknown is accepted on the strength of the
/// in-memory provenance alone — an entry exists only because this very client
/// created that room for that user moments ago. Anything positively known to be a
/// group, a space, a friendship room, or a room either side left is rejected, so
/// an unrelated group is never returned through this path.
#[allow(clippy::too_many_arguments)]
fn pending_created_dm_usable(
    joined: bool,
    is_space: bool,
    is_friendship_typed: bool,
    is_validated_friendship: bool,
    is_winner: bool,
    active_members_count: u64,
    user_known_inactive: bool,
    own_known_not_joined: bool,
) -> bool {
    joined
        && !is_space
        && !is_friendship_typed
        && !is_validated_friendship
        && !is_winner
        && active_members_count <= 2
        && !user_known_inactive
        && !own_known_not_joined
}

impl MudrixClient {
    pub(crate) fn room(&self, room_id: &str) -> Result<Room> {
        let id = parse_room_id(room_id)?;
        self.sdk()
            .get_room(id)
            .ok_or_else(|| Error::UnknownRoom(room_id.to_owned()))
    }

    /// The room, waiting for a sync to bring it when it isn't known yet: one just joined, or opened
    /// from a link while signing in
    pub(crate) async fn awaited_room(&self, room_id: &str) -> Result<Room> {
        use tokio::sync::broadcast::error::RecvError;
        parse_room_id(room_id)?;
        let mut updates = self.sdk().subscribe_to_all_room_updates();
        loop {
            match self.room(room_id) {
                Err(Error::UnknownRoom(_)) => {}
                found => return found,
            }
            if let Err(RecvError::Closed) = updates.recv().await {
                return Err(Error::UnknownRoom(room_id.to_owned()));
            }
        }
    }

    fn summary_of(&self, room: &Room, extras: Option<&RoomExtras>) -> RoomSummary {
        let mut summary = RoomSummary::with_extras(room, extras);
        self.apply_joined_here(room, &mut summary);
        summary
    }

    /// What the invite showed of a room, before joining it
    pub(crate) async fn invite_snapshot(&self, room_id: &RoomId) -> crate::joining::JoinedHere {
        match self.sdk().get_room(room_id) {
            Some(room) if room.state() == RoomState::Invited => {
                let extras = room_extras(self, &room).await;
                let mut info = crate::joining::JoinedHere::from_summary(&RoomSummary::with_extras(
                    &room,
                    Some(&extras),
                ));
                let is_friendship = self.friendship_snapshot_of_invite(&room);
                info.set_is_friendship(is_friendship);
                if is_friendship {
                    // A friendship room is never a DM, whatever the sender crafted
                    // into the invite: never carry a DM partner for it.
                    info.clear_dm_user_id();
                }
                info
            }
            _ => Default::default(),
        }
    }

    async fn build_filter(&self, filter: &RoomFilter) -> BoxedFilterFn {
        let joined_here = self.joined_here_filter().await;
        let friendship_joined_here = self.friendship_joined_here_filter().await;
        // A live view over the validated set, refreshed in the background (see
        // `spawn_friendship_visibility_refresh`): never a snapshot taken here, and
        // never waited on, so building the filter at startup doesn't block on
        // membership hydration and a friendship that validates (or stops
        // validating) after this filter was built is hidden (or shown) as soon as
        // the refresh publishes it.
        let validated_friendships = self.friendship_validated_filter();
        let rejected_own_friendships = self.joined_here.rejected_own_friendship_filter();
        let own_user_id = self.user_id();
        // A build-time capture of invited rooms claiming the friendship type.
        // It goes stale the moment a captured room is joined, so the filter
        // below gates it on the room still actually being invited
        // (`invited_friendship_hidden`): a captured id whose join validation
        // rejected must show, not stay hidden on the capture.
        let invited_friendships: HashSet<String> = self
            .sdk()
            .invited_rooms()
            .iter()
            .filter(|room| self.friendship_invite_hint(room))
            .map(|room| room.room_id().to_string())
            .collect();
        let dropped = self.dropped_filter();
        let mut filters: Vec<BoxedFilterFn> = vec![
            Box::new(new_filter_non_left()),
            // Rooms dropped as stale after a verified leave: the SDK still holds them as joined.
            // Only joined rooms are hidden, so a fresh invite for the same room shows again.
            Box::new(move |room: &RoomListItem| {
                !crate::joining::stale_dropped_hides(room.state(), dropped(room.room_id()))
            }),
            Box::new(new_filter_deduplicate_versions()),
            Box::new(|room: &RoomListItem| !room.is_space() || room.state() == RoomState::Invited),
            // Synapse can send a declined remote invite without any state, which the SDK keeps as
            // joined. A room that was really joined can also lack its state after a remote join,
            // and must stay listed meanwhile (the app shows "not joined" for unlisted rooms).
            Box::new(move |room: &RoomListItem| {
                room.state() != RoomState::Joined
                    || room.create_content().is_some()
                    || joined_here(room.room_id())
            }),
            // Friendship rooms are never listed (they live in the friends list): validated
            // joined rooms, invites claiming the friendship type, and rooms joined here
            // from such an invite while their create event is still missing. This filter
            // wins over the joined-here one above: `new_filter_all` needs every filter to
            // pass. The live type check covers invites that arrive after this filter was
            // built; the captured set covers the ones known at build, gated on
            // the room still actually being invited (see above).
            Box::new(move |room: &RoomListItem| {
                let id = room.room_id();
                // Sample the joined-here hint before the validated set: the
                // refresh publishes validation first and drops hints second,
                // under one wake, so this order reads the old hidden pair or
                // the new pair — never a dropped hint beside a stale empty
                // validated set (a valid join flashing into the list).
                let joined_here_hint = friendship_joined_here(id);
                let type_claims = room
                    .room_type()
                    .is_some_and(|t| t.to_string() == crate::FRIENDSHIP_ROOM_TYPE);
                let invited_claimed = crate::friends::visibility::invited_friendship_hidden(
                    room.state() == RoomState::Invited,
                    invited_friendships.contains(id.as_str()),
                    type_claims,
                );
                // A request being sent: ours, and not validated until the invite has landed.
                if crate::friends::visibility::own_friendship_hidden(
                    room.state() == RoomState::Joined,
                    type_claims,
                    type_claims
                        && own_user_id
                            .as_deref()
                            .is_some_and(|me| crate::friends::visibility::created_by(room, me)),
                    rejected_own_friendships(id),
                ) {
                    return false;
                }
                !crate::friends::visibility::friendship_room_hidden(
                    validated_friendships(id),
                    invited_claimed,
                    joined_here_hint,
                )
            }),
        ];
        match filter.kind {
            RoomKind::All => {}
            RoomKind::People => filters.push(Box::new(new_filter_category(RoomCategory::People))),
            RoomKind::Groups => filters.push(Box::new(new_filter_category(RoomCategory::Group))),
            RoomKind::Unread => filters.push(Box::new(new_filter_read_receipts(
                ReadReceiptsCategory::Notifications,
            ))),
            RoomKind::Favourites => filters.push(Box::new(new_filter_favourite())),
            RoomKind::Invites => filters.push(Box::new(new_filter_invite())),
        }
        if let Some(space_id) = &filter.space_id {
            filters.push(Box::new(new_filter_identifiers(
                self.space_descendants(space_id).await,
            )));
        }
        if let Some(query) = filter
            .query
            .as_deref()
            .map(str::trim)
            .filter(|q| !q.is_empty())
        {
            filters.push(Box::new(new_filter_normalized_match_room_name(query)));
        }
        Box::new(new_filter_all(filters))
    }

    /// Streams the room list (newest first; spaces only while invited, knocked rooms flagged) as
    /// diffs, starting with the current list. Every item of `filters` replaces the filter; runs until sync stops.
    pub async fn watch_rooms(
        &self,
        page_size: usize,
        filters: impl Stream<Item = RoomFilter>,
        mut on_update: impl FnMut(Vec<ListDiff<RoomSummary>>),
    ) -> Result<()> {
        self.load_archived().await;
        let service = self.sync_service()?.room_list_service();
        let list = service.all_rooms().await?;
        let (entries, controller) = list.entries_with_dynamic_adapters(page_size);
        let mut current = RoomFilter::default();
        controller.set_filter(self.build_filter(&current).await);
        // Hydrate friendship memberships and publish the validated set in the
        // background; the filter above reads the live set, so this never blocks
        // the first paint.
        self.spawn_friendship_visibility_refresh();
        // A space's rooms change as children are added or synced, so its filter is rebuilt then
        let (_, space_changes) = self
            .space_service()
            .await
            .subscribe_to_space_filters()
            .await;

        enum Update {
            Diffs(Vec<eyeball_im::VectorDiff<RoomListItem>>),
            Filter(RoomFilter),
            SpacesChanged,
            Tick,
            PushRules,
            /// A room's latest event or read receipts changed, so its row may have too
            RowChanged(OwnedRoomId),
            /// A room was joined here, or its join failed: the filter keeps it while it has no
            /// state
            JoinsChanged,
            /// Rooms joined or left on another device that the sync didn't tell about
            ChangedElsewhere(ChangedElsewhere),
            /// A room that could be a friendship changed, hidden or not: refresh the
            /// live validated set in the background
            FriendshipChanged,
        }
        // The SDK updates a room's notification mode without telling the room list, so a change
        // from another device would only show after the room's next event
        let settings = self.notification_settings().await;
        let rule_changes = stream::unfold(settings.subscribe_to_changes(), |mut changes| async {
            loop {
                match changes.recv().await {
                    Ok(()) => return Some((Update::PushRules, changes)),
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
                }
            }
        });
        // Call memberships also run out without a new event, so rooms in a call are checked
        // again now and then
        let ticks = stream::unfold((), |_| async {
            matrix_sdk::sleep::sleep(std::time::Duration::from_secs(30)).await;
            Some((Update::Tick, ()))
        });
        // A newer message doesn't always move its room in the list, so each room's latest event
        // is watched on its own; the SDK computes it from the event cache (see
        // `watch_latest_event`)
        let latest_events = self
            .sdk()
            .latest_events()
            .await
            .ok_or_else(|| Error::Sdk("the event cache is off".into()))?
            .clone();
        let (latest_sender, latest_receiver) = futures_channel::mpsc::unbounded::<OwnedRoomId>();
        // Read receipts change a room's unread counts without a new event, so its row is redone
        let _read_receipts = watch_read_receipts(self.sdk().clone(), latest_sender.clone());
        // An edit (`m.replace`) can leave the room's latest event untouched, so the watcher above
        // may never see it: wake the row here when an edit lands on the message it previews.
        let (edit_sender, edit_receiver) = futures_channel::mpsc::unbounded::<OwnedRoomId>();
        let edit_handle =
            self.sdk()
                .add_event_handler(move |event: OriginalSyncRoomMessageEvent, room: Room| {
                    let sender = edit_sender.clone();
                    async move {
                        let Some(Relation::Replacement(replacement)) = event.content.relates_to
                        else {
                            return;
                        };
                        // Only an edit of the previewed message changes a preview. When the SDK has
                        // already made the edit itself the latest event, it forwards the change on
                        // its own and this would be a second, identical row update.
                        if room.latest_event().event_id().as_ref() == Some(&replacement.event_id) {
                            // The preview is read from the in-memory event cache, which a sync
                            // event reaches slightly after this handler runs: wait for the edit to
                            // land so the wake doesn't paint the text it replaced. This is its own
                            // task, so the wait holds no other handler.
                            for _ in 0..20 {
                                let found = latest_edit_content(
                                    &room,
                                    replacement.event_id.as_str(),
                                    event.sender.as_str(),
                                )
                                .await
                                .is_some();
                                if found {
                                    break;
                                }
                                matrix_sdk::sleep::sleep(std::time::Duration::from_millis(25))
                                    .await;
                            }
                            let _ = sender.unbounded_send(room.room_id().to_owned());
                        }
                    }
                });
        let _edit_guard = self.sdk().event_handler_drop_guard(edit_handle);
        // Archiving is local state in account data, and a room marked read keeps its counts until
        // the receipt's echo; wake the row so it updates without waiting for the next sync event.
        // Marking a whole space read can queue more rooms than the channel holds; after a lag
        // every room is woken, as `watch_read_receipts` does.
        let (row_sender, row_changes) = futures_channel::mpsc::unbounded::<OwnedRoomId>();
        let _row_changes = watch_row_changes(
            self.sdk().clone(),
            self.row_changed.subscribe(),
            row_sender.clone(),
        );
        let _thread_changes = watch_row_changes(
            self.sdk().clone(),
            self.server_threads.subscribe_found(),
            row_sender,
        );
        let row_changes = row_changes.map(Update::RowChanged);
        let updates = stream::select(
            stream::select(
                stream::select(entries.map(Update::Diffs), filters.map(Update::Filter)),
                stream::select(
                    stream::select(
                        space_changes.map(|_| Update::SpacesChanged),
                        stream::select(ticks, rule_changes),
                    ),
                    stream::select(
                        latest_receiver.map(Update::RowChanged),
                        edit_receiver.map(Update::RowChanged),
                    ),
                ),
            ),
            stream::select(
                row_changes,
                stream::select(
                    stream::select(
                        self.joined_here_changes().map(|_| Update::JoinsChanged),
                        self.memberships_elsewhere(&service, &list)
                            .map(Update::ChangedElsewhere),
                    ),
                    self.friendship_room_updates()
                        .map(|_| Update::FriendshipChanged),
                ),
            ),
        );
        pin_mut!(updates);
        let mut shown: eyeball_im::Vector<RoomListItem> = eyeball_im::Vector::new();
        let mut in_call: HashMap<OwnedRoomId, crate::calls::RoomCallState> = HashMap::new();
        // One latest-event watcher per room in the list, dropped (which stops it) when the room
        // leaves the list
        let mut latest_watchers: HashMap<OwnedRoomId, matrix_sdk::executor::AbortOnDrop<()>> =
            HashMap::new();
        // The notification mode each room was last sent with. The SDK updates its cached mode
        // before the change reaches us, so that cache can't tell what the app still shows.
        let mut sent_modes: HashMap<OwnedRoomId, Option<RoomNotificationMode>> = HashMap::new();
        // The extras each row was last sent with
        let mut known: HashMap<OwnedRoomId, RoomExtras> = HashMap::new();
        while let Some(update) = updates.next().await {
            let _open = self.stores.open().await;
            match update {
                Update::PushRules => {
                    let mut changed = Vec::new();
                    for (index, item) in shown.iter().enumerate() {
                        let mode = settings
                            .get_user_defined_room_notification_mode(item.room_id())
                            .await;
                        if sent_modes.get(item.room_id()) == Some(&mode) {
                            continue;
                        }
                        match mode {
                            Some(mode) => item.update_cached_user_defined_notification_mode(mode),
                            None => item.clear_user_defined_notification_mode(),
                        }
                        sent_modes.insert(item.room_id().to_owned(), mode);
                        let extras = room_extras(self, item).await;
                        changed.push(ListDiff::Set {
                            index,
                            value: self.summary_of(item, Some(&extras)),
                        });
                    }
                    if !changed.is_empty() {
                        on_update(changed);
                    }
                }
                Update::Tick => {
                    // A hidden friendship room's membership can change without any
                    // update reaching this loop; re-check its validation now and then.
                    self.spawn_friendship_visibility_refresh();
                    let mut changed = Vec::new();
                    for (index, item) in shown.iter().enumerate() {
                        let Some(before) = in_call.get(item.room_id()) else {
                            continue;
                        };
                        if crate::calls::room_call_state(item).await != *before {
                            let extras = room_extras(self, item).await;
                            in_call.insert(item.room_id().to_owned(), extras.call.clone());
                            changed.push(ListDiff::Set {
                                index,
                                value: self.summary_of(item, Some(&extras)),
                            });
                        }
                    }
                    in_call.retain(|_, call| !call.participants.is_empty());
                    if !changed.is_empty() {
                        on_update(changed);
                    }
                }
                Update::Diffs(diffs) => {
                    for diff in &diffs {
                        diff.clone().apply(&mut shown);
                    }
                    let rooms: Vec<Room> = diffs
                        .iter()
                        .flat_map(|diff| match diff {
                            VectorDiff::Append { values } | VectorDiff::Reset { values } => {
                                values.iter().map(|item| (**item).clone()).collect()
                            }
                            VectorDiff::PushFront { value }
                            | VectorDiff::PushBack { value }
                            | VectorDiff::Insert { value, .. }
                            | VectorDiff::Set { value, .. } => vec![(**value).clone()],
                            _ => Vec::new(),
                        })
                        .collect();
                    // No settle here, deliberately: dropping a joined-here hint
                    // because a diff showed the create arriving dropped it ahead
                    // of the validation landing (a valid friendship flashing
                    // into the list on the rebuild the drop woke), and rooms the
                    // filter hides produce no diff to settle from anyway. Hints
                    // drop only in the background refresh's atomic publish
                    // (hydration, validation, then one wake), which reads what
                    // is stored rather than these diffs.
                    for room in &rooms {
                        sent_modes.insert(
                            room.room_id().to_owned(),
                            room.cached_user_defined_notification_mode(),
                        );
                    }
                    // A big batch (a cold start: every room at once), or a room whose name has
                    // just arrived, paints before the extras are read: names and pictures are
                    // cheap next to every room's latest message and unread counts, which come
                    // off the store
                    type Heading = (Option<String>, Option<String>);
                    let headings: HashMap<OwnedRoomId, Heading> = stream::iter(rooms.clone())
                        .map(|room| async move {
                            let name = room_display_name(&room).await;
                            let avatar_url = explicit_avatar_url(&room).await;
                            (room.room_id().to_owned(), (name, avatar_url))
                        })
                        .buffer_unordered(32)
                        .collect()
                        .await;
                    let quick = rooms.len() > QUICK_PAINT_ROOMS
                        || rooms.iter().any(|room| {
                            headings
                                .get(room.room_id())
                                .is_some_and(|(name, _)| name.is_some())
                                && known
                                    .get(room.room_id())
                                    .is_none_or(|extras| extras.name.is_none())
                        });
                    if quick {
                        on_update(
                            diffs
                                .iter()
                                .map(|diff| {
                                    ListDiff::map(diff.clone(), |item: &RoomListItem| {
                                        // What the row last showed, with the name and picture
                                        // it now has
                                        let mut extras = known.get(item.room_id()).cloned();
                                        let heading = headings.get(item.room_id());
                                        if let (Some(extras), Some((name, avatar_url))) =
                                            (extras.as_mut(), heading)
                                        {
                                            extras.name = name.clone();
                                            extras.avatar_url = avatar_url.clone();
                                        }
                                        let mut summary =
                                            RoomSummary::with_extras(item, extras.as_ref());
                                        if extras.is_none() {
                                            if let Some((name, avatar_url)) = heading {
                                                summary.name = name.clone();
                                                if avatar_url.is_some() {
                                                    summary.avatar_url = avatar_url.clone();
                                                }
                                            }
                                        }
                                        self.apply_joined_here(item, &mut summary);
                                        summary
                                    })
                                })
                                .collect(),
                        );
                    }
                    let extras: HashMap<OwnedRoomId, RoomExtras> = stream::iter(rooms)
                        .map(|room| async move {
                            (room.room_id().to_owned(), room_extras(self, &room).await)
                        })
                        .buffer_unordered(16)
                        .collect()
                        .await;
                    for (room_id, extras) in &extras {
                        if extras.call.participants.is_empty() {
                            in_call.remove(room_id);
                        } else {
                            in_call.insert(room_id.clone(), extras.call.clone());
                        }
                        known.insert(room_id.clone(), extras.clone());
                    }
                    if quick {
                        let filled = shown
                            .iter()
                            .enumerate()
                            .filter_map(|(index, item)| {
                                let extras = extras.get(item.room_id())?;
                                Some(ListDiff::Set {
                                    index,
                                    value: self.summary_of(item, Some(extras)),
                                })
                            })
                            .collect();
                        on_update(filled);
                    } else {
                        on_update(
                            diffs
                                .into_iter()
                                .map(|diff| {
                                    ListDiff::map(diff, |item: &RoomListItem| {
                                        self.summary_of(item, extras.get(item.room_id()))
                                    })
                                })
                                .collect(),
                        )
                    }
                }
                Update::RowChanged(room_id) => {
                    let Some(index) = shown
                        .iter()
                        .position(|item| item.room_id().as_str() == room_id.as_str())
                    else {
                        continue;
                    };
                    let extras = room_extras(self, &shown[index]).await;
                    // A message newer than the archive time brings the room back. The tag's
                    // order is the archive time, so unread history from before is not a trigger.
                    if let Some(at) = extras.archived_at {
                        let newer = extras
                            .last_message
                            .as_ref()
                            .is_some_and(|message| message.timestamp > at);
                        if newer {
                            // Rare and one request; keep it inline so the cache and account data
                            // are already updated when the next diff is applied.
                            let _ = self.set_archived(room_id.as_str(), false).await;
                        }
                    }
                    if extras.call.participants.is_empty() {
                        in_call.remove(&room_id);
                    } else {
                        in_call.insert(room_id.clone(), extras.call.clone());
                    }
                    known.insert(room_id.clone(), extras.clone());
                    on_update(vec![ListDiff::Set {
                        index,
                        value: self.summary_of(&shown[index], Some(&extras)),
                    }]);
                }
                Update::Filter(filter) => {
                    current = filter;
                    controller.set_filter(self.build_filter(&current).await);
                }
                Update::SpacesChanged if current.space_id.is_some() => {
                    controller.set_filter(self.build_filter(&current).await);
                }
                Update::SpacesChanged => {}
                Update::JoinsChanged => {
                    controller.set_filter(self.build_filter(&current).await);
                }
                Update::ChangedElsewhere(changed) => self.apply_elsewhere(changed).await,
                Update::FriendshipChanged => {
                    self.spawn_friendship_visibility_refresh();
                }
            }
            let listed: HashSet<OwnedRoomId> =
                shown.iter().map(|item| item.room_id().to_owned()).collect();
            let gone: Vec<OwnedRoomId> = latest_watchers
                .keys()
                .filter(|room_id| !listed.contains(*room_id))
                .cloned()
                .collect();
            for room_id in gone {
                // Dropping the watcher stops it; the SDK keeps the last value it computed
                latest_watchers.remove(&room_id);
                known.remove(&room_id);
                latest_events.forget_room(&room_id).await;
            }
            for room_id in listed {
                if latest_watchers.contains_key(&room_id) {
                    continue;
                }
                // A list entry can be painted before the SDK's state store knows the room (a cold
                // start, or a room the sync hasn't applied yet). Subscribing then only logs a
                // "Room is unknown" error; the next room update or tick picks it up instead.
                if self.sdk().get_room(&room_id).is_none() {
                    continue;
                }
                latest_watchers.insert(
                    room_id.clone(),
                    watch_latest_event(latest_events.clone(), room_id, latest_sender.clone()),
                );
            }
        }
        // The list is gone with this call: stop watching its rooms
        for room_id in latest_watchers.into_keys() {
            latest_events.forget_room(&room_id).await;
        }
        Ok(())
    }

    /// Joins a room by ID or `#alias:server`, optionally through specific servers.
    pub async fn join(&self, id_or_alias: &str, via: &[String]) -> Result<String> {
        let target =
            <&RoomOrAliasId>::try_from(id_or_alias).map_err(|e| Error::InvalidId(e.to_string()))?;
        let servers: Vec<OwnedServerName> = via
            .iter()
            .filter_map(|s| s.as_str().try_into().ok())
            .collect();
        let known = <&RoomId>::try_from(target).ok().map(ToOwned::to_owned);
        let added = match &known {
            Some(id) => {
                let info = self.invite_snapshot(id).await;
                self.remember_join(id, info).await
            }
            None => false,
        };
        match self.sdk().join_room_by_id_or_alias(target, &servers).await {
            Ok(room) => {
                // Joined again after being dropped as stale: show the room again.
                self.clear_dropped(room.room_id());
                if known.is_none() {
                    self.remember_join(room.room_id(), Default::default()).await;
                }
                Ok(room.room_id().to_string())
            }
            Err(e) => match &known {
                Some(id)
                    if self.sdk().get_room(id).map(|r| r.state()) == Some(RoomState::Joined) =>
                {
                    tracing::warn!("Joined {id}, but finishing the join failed: {e}");
                    self.clear_dropped(id);
                    Ok(id.to_string())
                }
                Some(id) => {
                    if added {
                        self.forget_join(id).await;
                    }
                    Err(e.into())
                }
                None => Err(e.into()),
            },
        }
    }

    pub async fn leave(&self, room_id: &str) -> Result<()> {
        let room = self.room(room_id)?;
        let replaced = self.space_replacements().await.replaced_by(room.room_id());
        self.leave_room_checked(&room).await?;
        // An upgraded space would show up again without its replacement
        for old in replaced.iter().filter_map(|id| self.sdk().get_room(id)) {
            if let Err(error) = self.leave_room_checked(&old).await {
                tracing::warn!("couldn't leave an upgraded space: {error}");
            }
        }
        Ok(())
    }

    /// Leaves (or declines an invite in) a room. A not-found answer can mean a stale local room
    /// the homeserver no longer knows: then, and only then, ask the homeserver for the account's
    /// joined rooms and drop the room if this account is not in it. Every other failure — and a
    /// failed or contradictory check — stays an error, never a silent success.
    async fn leave_room_checked(&self, room: &Room) -> Result<()> {
        use matrix_sdk::ruma::api::client::membership::{joined_rooms, leave_room};
        let room_id = room.room_id().to_owned();
        let replaces_known = room.predecessor_room().is_some_and(|old| {
            let old = self.sdk().get_room(&old.room_id);
            old.is_some_and(|old| old.state() == RoomState::Joined)
        });
        let left = if room.is_space() && replaces_known {
            // SDK workaround: `Room::leave` leaves every predecessor too, so declining an invite to
            // an upgraded space, or dropping an unused copy, would also leave the old space
            let request = leave_room::v3::Request::new(room_id.clone());
            let sent = self.sdk().send(request).await;
            sent.map(drop).map_err(matrix_sdk::Error::from)
        } else {
            room.leave().await
        };
        match left {
            Ok(()) => Ok(()),
            Err(e) if is_not_found(&e) => {
                match self.sdk().send(joined_rooms::v3::Request::new()).await {
                    Ok(response) if confirmed_left(&response.joined_rooms, &room_id) => {
                        tracing::warn!(
                            "Left {room_id} is not found on the homeserver and the account is \
                             not joined there; dropping the stale room"
                        );
                        self.drop_stale_room(&room_id).await;
                        Ok(())
                    }
                    _ => Err(e.into()),
                }
            }
            Err(e) => Err(e.into()),
        }
    }

    pub async fn accept_invite(&self, room_id: &str) -> Result<()> {
        let room = self.room(room_id)?;
        // The crypto layer drops a verification request from a sender whose devices it doesn't
        // know yet, and the join can sync before it would fetch the inviter's
        if let Some(inviter) = room.invite_details().await.ok().and_then(|i| i.inviter) {
            if let Err(e) = self
                .sdk()
                .encryption()
                .request_user_identity(inviter.user_id())
                .await
            {
                tracing::warn!("Couldn't fetch the inviter's keys: {e}");
            }
        }
        let info = self.invite_snapshot(room.room_id()).await;
        let dm_with =
            accept_dm_partner(info.is_friendship(), info.dm_user_id()).map(ToOwned::to_owned);
        let added = self.remember_join(room.room_id(), info).await;
        // After the join, the SDK loads the members to mark a DM, which the server holds back
        // until a remote join has its full state. The room is joined before that, so this
        // returns as soon as it is and leaves the rest running.
        let (done_sender, done) = futures_channel::oneshot::channel();
        let joining = room.clone();
        matrix_sdk::executor::spawn(async move {
            let _ = done_sender.send(joining.join().await);
        });
        let mut info = room.subscribe_info();
        let joined = async {
            while room.state() != RoomState::Joined {
                if info.next().await.is_none() {
                    futures_util::future::pending::<()>().await;
                }
            }
        };
        pin_mut!(joined);
        match futures_util::future::select(done, joined).await {
            futures_util::future::Either::Left((Ok(Err(e)), _))
                if room.state() != RoomState::Joined =>
            {
                if added {
                    self.forget_join(room.room_id()).await;
                }
                return Err(e.into());
            }
            futures_util::future::Either::Left((Ok(Err(e)), _)) => {
                tracing::warn!("Joined, but finishing the join failed: {e}");
            }
            _ => {}
        }
        // Invited (and now joined) again after being dropped as stale: show it again.
        self.clear_dropped(room.room_id());
        if let Some(user) = dm_with {
            if let Err(e) = self.mark_direct(room.room_id(), &user).await {
                tracing::warn!("Couldn't mark the joined room as a DM: {e}");
            }
        }
        Ok(())
    }

    pub async fn decline_invite(&self, room_id: &str) -> Result<()> {
        self.leave_room_checked(&self.room(room_id)?).await
    }

    pub async fn invite_info(&self, room_id: &str) -> Result<InviteInfo> {
        let room = self.room(room_id)?;
        let invite = room.invite_details().await?;
        let inviter = invite.inviter;
        let own = own_invite(&room).await;
        let reason = own
            .as_ref()
            .and_then(|e| e.pointer("/content/reason"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|r| !r.is_empty())
            .map(ToOwned::to_owned);
        let mut timestamp = own
            .as_ref()
            .and_then(|e| e.get("origin_server_ts").and_then(Value::as_u64));
        if timestamp.is_none() {
            if let Ok((cache, _handles)) = event_cache_of(&room).await {
                timestamp = cache
                    .rfind_map_event_in_memory_by(|event| event.timestamp())
                    .await
                    .ok()
                    .flatten()
                    .map(|ts| u64::from(ts.0));
            }
        }
        Ok(InviteInfo {
            inviter_id: invite.inviter_id.to_string(),
            inviter_name: inviter
                .as_ref()
                .and_then(|m| m.display_name().map(ToOwned::to_owned)),
            inviter_avatar: inviter
                .as_ref()
                .and_then(|m| m.avatar_url().map(ToString::to_string)),
            timestamp,
            reason,
        })
    }

    /// Creates a room or space; private rooms are end-to-end encrypted.
    pub async fn create_room_with(&self, options: CreateRoomOptions) -> Result<String> {
        let mut request = CreateRoomRequest::new();
        request.name = Some(options.name.clone()).filter(|n| !n.trim().is_empty());
        request.topic = options.topic.clone().filter(|t| !t.trim().is_empty());
        request.invite = options
            .invite
            .iter()
            .map(|id| parse_user_id(id).map(ToOwned::to_owned))
            .collect::<Result<_>>()?;
        if options.is_public {
            request.visibility = Visibility::Public;
            request.preset = Some(RoomPreset::PublicChat);
            request.room_alias_name = options.alias.clone().filter(|a| !a.trim().is_empty());
        } else {
            request.preset = Some(RoomPreset::PrivateChat);
            if !options.is_space && options.encrypted != Some(false) {
                request.initial_state = vec![InitialStateEvent::with_empty_state_key(
                    RoomEncryptionEventContent::with_recommended_defaults(),
                )
                .to_raw_any()];
            }
            let join_rule = match options.access.as_deref() {
                Some("knock") => Some(serde_json::json!({ "join_rule": "knock" })),
                Some("restricted") => options.parent_space_id.as_ref().map(|space| {
                    serde_json::json!({
                        "join_rule": "restricted",
                        "allow": [{ "type": "m.room_membership", "room_id": space }],
                    })
                }),
                _ => None,
            };
            if let Some(content) = join_rule {
                let event = serde_json::json!({ "type": "m.room.join_rules", "state_key": "", "content": content });
                request.initial_state.push(
                    Raw::new(&event)
                        .map_err(|e| Error::Sdk(e.to_string()))?
                        .cast_unchecked(),
                );
            }
        }
        if let Some(version) = options
            .room_version
            .as_deref()
            .or((!options.founders.is_empty()).then_some("12"))
        {
            request.room_version = Some(
                RoomVersionId::try_from(version).map_err(|e| Error::InvalidId(e.to_string()))?,
            );
        }
        // Link to the parent space from the start; the space's own child event follows below
        let parent = options
            .parent_space_id
            .as_deref()
            .map(parse_room_id)
            .transpose()?
            .map(ToOwned::to_owned);
        let via: Vec<OwnedServerName> = self
            .sdk()
            .user_id()
            .map(|u| u.server_name().to_owned())
            .into_iter()
            .collect();
        if let Some(parent) = &parent {
            let mut link = SpaceParentEventContent::new(via.clone());
            link.canonical = true;
            request
                .initial_state
                .push(InitialStateEvent::new(parent.clone(), link).to_raw_any());
        }
        if options.is_space
            || options.is_voice
            || options.federate == Some(false)
            || !options.founders.is_empty()
        {
            let mut creation = CreationContent::new();
            creation.federate = options.federate != Some(false);
            if !options.founders.is_empty() {
                creation.additional_creators = options
                    .founders
                    .iter()
                    .map(|id| parse_user_id(id).map(ToOwned::to_owned))
                    .collect::<Result<_>>()?;
            }
            if options.is_space || options.is_voice {
                creation.room_type = Some(if options.is_space {
                    RoomType::Space
                } else {
                    RoomType::from(crate::calls::VOICE_ROOM_TYPE)
                });
            }
            request.creation_content =
                Some(Raw::new(&creation).map_err(|e| Error::Sdk(e.to_string()))?);
        }
        let has_call_state = options
            .initial_state
            .iter()
            .any(|e| e.get("type").and_then(Value::as_str) == Some(VOICE_ROOM_CALL_STATE));
        if options.is_voice && !has_call_state {
            let event = serde_json::json!({ "type": VOICE_ROOM_CALL_STATE, "state_key": "", "content": {} });
            request.initial_state.push(
                Raw::new(&event)
                    .map_err(|e| Error::Sdk(e.to_string()))?
                    .cast_unchecked(),
            );
        }
        for event in &options.initial_state {
            request.initial_state.push(
                Raw::new(event)
                    .map_err(|e| Error::Sdk(e.to_string()))?
                    .cast_unchecked(),
            );
        }
        let power_levels = options.power_levels.clone().or_else(|| {
            options
                .is_voice
                .then(|| voice_room_power_levels(options.is_public))
        });
        if let Some(power_levels) = power_levels {
            request.power_level_content_override = Some(
                Raw::new(&power_levels)
                    .map_err(|e| Error::Sdk(e.to_string()))?
                    .cast_unchecked(),
            );
        }
        let room = self.sdk().create_room(request).await?;
        let room_id = room.room_id().to_owned();
        if let Some(parent) = parent {
            let space = self
                .sdk()
                .get_room(&parent)
                .ok_or_else(|| Error::UnknownRoom(parent.to_string()))?;
            space
                .send_state_event_for_key(&room_id, SpaceChildEventContent::new(via))
                .await?;
        }
        Ok(room_id.to_string())
    }

    /// Creates a private, encrypted room with just a name.
    pub async fn create_room(&self, name: &str) -> Result<String> {
        self.create_room_with(CreateRoomOptions {
            name: name.to_owned(),
            ..Default::default()
        })
        .await
    }

    /// Opens the existing direct chat with a user, or starts a new encrypted one.
    ///
    /// Opens on one client are serialized: a concurrent open waits for the first
    /// to finish, then repeats the lookups and finds its room. A DM created by
    /// the first open is also remembered in memory (see `DmOpenState`), because
    /// the SDK writes `m.direct` on the server during creation but this client
    /// only learns it from the next sync — until then neither the `m.direct`
    /// lookup nor a friendship link pointing at the new room (whose strict
    /// verification needs that same `m.direct` entry) can find it, and an
    /// immediate second open would create a duplicate.
    ///
    /// A mutual friendship's linked DM (verified by `friendship_dm_room` to be a
    /// plain two-person direct room — never a group, space or friendship room)
    /// wins over `m.direct`; anything unverifiable falls back to the ordinary
    /// direct-chat lookup, then to a DM this client created this session, then to
    /// creating a new one. After a DM exists it is linked back to the friendship's
    /// winning room, best-effort. The friendship room itself is never returned as
    /// the DM and is never marked direct here. The winner and the verified hint
    /// come from one targeted local resolution, so opening a DM never waits on
    /// hydrating every friendship's members.
    pub async fn start_dm(&self, user_id: &str) -> Result<String> {
        let user_id = parse_user_id(user_id)?;
        let _open = self.dm_opens.lock().await;
        self.open_dm_locked(user_id).await
    }

    /// The direct chat [`Self::start_dm`] would open with this person instead of
    /// starting a new one. It asks the very same lookup, so a room `start_dm` skips
    /// (a friendship room, a DM that became a group, one this user left) is not
    /// reported here either.
    pub async fn existing_dm(&self, user_id: &str) -> Result<Option<String>> {
        Ok(self.find_dm(parse_user_id(user_id)?).await.1)
    }

    /// The winning friendship room with `user_id`, if any, and the direct chat to
    /// open with them, if there is one. Creates and links nothing.
    async fn find_dm(&self, user_id: &UserId) -> (Option<String>, Option<String>) {
        let (winner, hint) = self.friendship_dm_target(user_id.as_str()).await;
        let mut dm_room_id: Option<String> = None;
        if let Some(hint) = hint {
            if winner.as_deref() != Some(hint.as_str()) {
                dm_room_id = Some(hint);
            }
        }
        if dm_room_id.is_none() {
            for room in self.sdk().get_dm_rooms(user_id) {
                let id = room.room_id();
                if winner.as_deref() == Some(id.as_str()) {
                    continue;
                }
                // A room someone turned into a group keeps its `m.direct` entry;
                // it is no longer a DM with this person alone.
                if room.is_space()
                    || room
                        .room_type()
                        .is_some_and(|t| t.to_string() == crate::FRIENDSHIP_ROOM_TYPE)
                    || self.friendship_validated_cached(id)
                    || room.active_members_count() > 2
                {
                    continue;
                }
                // Opening a friendship's DM must not trust the summary count
                // for an unsynced candidate either: the same stale-count
                // window the hint check closes would let this loop return
                // the group the hint just rejected. Verify from a synced
                // member list (bounded attempt inside); unverifiable skips
                // the candidate, and creation below makes a fresh DM.
                // Ordinary DM opens (no friendship winner) keep the summary
                // count check above, as before.
                if winner.is_some() && !self.room_has_two_active_members(&room).await {
                    continue;
                }
                dm_room_id = Some(id.to_string());
                break;
            }
        }
        if dm_room_id.is_none() {
            // Not in `m.direct` here (yet): a DM this client just created, whose
            // `m.direct` entry is still on its way through sync, must not be
            // created a second time. Memory only, and only for a room the
            // re-check still sees as a joined two-person room.
            dm_room_id = self.pending_created_dm(user_id, winner.as_deref()).await;
        }
        (winner, dm_room_id)
    }

    /// `start_dm` with `dm_opens` already held: lookup, creation and linking are
    /// one serialized unit, so no second open can slip between "no DM found" and
    /// "DM created" on this client.
    async fn open_dm_locked(&self, user_id: &UserId) -> Result<String> {
        let (winner, dm_room_id) = self.find_dm(user_id).await;
        let dm_room_id = match dm_room_id {
            Some(id) => id,
            None => {
                let room = self.sdk().create_dm(user_id).await?;
                let room_id = room.room_id().to_owned();
                self.dm_opens.remember(user_id, &room_id);
                room_id.to_string()
            }
        };
        if winner.as_deref() == Some(dm_room_id.as_str()) {
            return Err(Error::Unsupported(
                "the friendship room can't be used as a direct chat".into(),
            ));
        }
        if let Some(winner) = winner.filter(|winner| winner != &dm_room_id) {
            if let Err(error) = self.set_friendship_dm_link(&winner, &dm_room_id).await {
                tracing::warn!(
                    "friendship DM link couldn't be set in {winner} for {dm_room_id}: {error}"
                );
            }
        }
        Ok(dm_room_id)
    }

    /// The DM this client created for `user_id` earlier this session, while its
    /// `m.direct` entry has not synced here yet — if that room is still known
    /// and still passes the two-person-room checks. A room that fails them is
    /// forgotten, so a later open creates a fresh DM instead of returning a
    /// room that turned into a group (or was left).
    async fn pending_created_dm(&self, user_id: &UserId, winner: Option<&str>) -> Option<String> {
        let room_id = self.dm_opens.created_for(user_id)?;
        let usable = match self.sdk().get_room(&room_id) {
            Some(room) => {
                use matrix_sdk::ruma::events::room::member::MembershipState;
                let joined = room.state() == RoomState::Joined;
                // No member record locally yet counts as unknown, not inactive:
                // a room created moments ago may not have synced its member
                // events, and the entry's provenance is this client's own
                // `create_dm` return, never a server-supplied hint.
                let user_known_inactive = if joined {
                    match room.get_member_no_sync(user_id).await.ok().flatten() {
                        Some(member) => !matches!(
                            member.membership(),
                            MembershipState::Join | MembershipState::Invite
                        ),
                        None => false,
                    }
                } else {
                    false
                };
                let own_known_not_joined = if joined {
                    match self.sdk().user_id() {
                        Some(own) => match room.get_member_no_sync(own).await.ok().flatten() {
                            Some(member) => !matches!(member.membership(), MembershipState::Join),
                            None => false,
                        },
                        None => true,
                    }
                } else {
                    false
                };
                pending_created_dm_usable(
                    joined,
                    room.is_space(),
                    room.room_type()
                        .is_some_and(|t| t.to_string() == crate::FRIENDSHIP_ROOM_TYPE),
                    self.friendship_validated_cached(room.room_id()),
                    winner == Some(room.room_id().as_str()),
                    room.active_members_count(),
                    user_known_inactive,
                    own_known_not_joined,
                )
            }
            None => false,
        };
        if usable {
            Some(room_id.to_string())
        } else {
            self.dm_opens.forget(user_id, &room_id);
            None
        }
    }

    pub async fn invite(&self, room_id: &str, user_id: &str) -> Result<()> {
        use matrix_sdk::ruma::api::client::membership::invite_user::v3::{
            InvitationRecipient, InviteUserId, Request as InviteRequest,
        };
        use matrix_sdk_crypto::OlmError;

        let room = self.room(room_id)?;
        let user = parse_user_id(user_id)?;
        match room.invite_user_by_id(user).await {
            // The SDK cannot share room history with a device whose keys it has not collected;
            // the invite must still go out, just without history
            Err(matrix_sdk::Error::OlmError(error))
                if matches!(*error, OlmError::SessionRecipientCollectionError(_)) =>
            {
                tracing::warn!("Inviting without room history: {error}");
                let recipient = InvitationRecipient::UserId(InviteUserId::new(user.to_owned()));
                room.client()
                    .send(InviteRequest::new(room.room_id().to_owned(), recipient))
                    .await?;
                room.mark_members_missing();
                Ok(())
            }
            result => Ok(result?),
        }
    }

    /// Lists a room as the direct chat with `user_id`, or with its only other member. Only a
    /// room in `m.direct` counts as a DM, so this is how a room another app made becomes one.
    /// It changes nothing but this user's own list.
    pub async fn convert_to_dm(&self, room_id: &str, user_id: Option<&str>) -> Result<()> {
        let room = self.convertible_room(room_id)?;
        let mut people = room
            .members(RoomMemberships::ACTIVE)
            .await?
            .into_iter()
            .map(|member| member.user_id().to_owned())
            .filter(|id| id != room.own_user_id() && user_id.is_none_or(|wanted| id == wanted));
        let (Some(person), None) = (people.next(), people.next()) else {
            return Err(Error::DmPersonNeeded);
        };
        self.dm_opens.forget_room(room.room_id());
        self.update_direct(|content| {
            unlist_direct(content, room.room_id(), Some(&person));
            list_direct(content, &person, room.room_id());
        })
        .await?;
        // Like a DM made here: until the list has synced, `start_dm` would make a second room
        self.dm_opens.remember(&person, room.room_id());
        Ok(())
    }

    /// Takes a room off this user's list of direct chats, so it is a normal room again
    pub async fn convert_to_room(&self, room_id: &str) -> Result<()> {
        let room = self.convertible_room(room_id)?;
        self.dm_opens.forget_room(room.room_id());
        self.update_direct(|content| unlist_direct(content, room.room_id(), None))
            .await
    }

    /// A joined room that may move between Rooms and Direct messages
    fn convertible_room(&self, room_id: &str) -> Result<Room> {
        let room = self.room(room_id)?;
        let friendship = room
            .room_type()
            .is_some_and(|t| t.to_string() == crate::FRIENDSHIP_ROOM_TYPE)
            || self.friendship_validated_cached(room.room_id());
        if room.state() != RoomState::Joined || room.is_space() || friendship {
            return Err(Error::Unsupported(
                "this room can't be turned into a direct message or back".into(),
            ));
        }
        Ok(room)
    }

    pub async fn set_favourite(&self, room_id: &str, favourite: bool) -> Result<()> {
        Ok(self
            .room(room_id)?
            .set_is_favourite(favourite, None)
            .await?)
    }

    /// Tags or untags a room as low priority (favourite and low priority exclude each other)
    pub async fn set_low_priority(&self, room_id: &str, low_priority: bool) -> Result<()> {
        Ok(self
            .room(room_id)?
            .set_is_low_priority(low_priority, None)
            .await?)
    }

    /// Archives a room for this user without leaving it: the room keeps syncing, and the first
    /// newer message unarchives it. Stored in Mudrix's own global account data (the only account
    /// data sliding sync delivers), with the `u.archived` tag written best-effort for other clients.
    pub async fn set_archived(&self, room_id: &str, archived: bool) -> Result<()> {
        let room = self.room(room_id)?;
        let id = room.room_id().to_string();
        let at = now_ms();
        {
            // Load, local change and save are one serialized unit: no load can merge a server
            // copy fetched before this change over it, and no other change can slip between
            // the snapshot saved here and the local map.
            let _op = self.archived_op.lock().await;
            self.load_archived_locked().await;
            {
                let mut times = self
                    .archived
                    .lock()
                    .map_err(|_| Error::InvalidId("archived rooms lock poisoned".into()))?;
                if archived {
                    times.insert(id, Some(at));
                } else {
                    // Explicitly unarchived: remember it so the legacy `u.archived` tag fallback
                    // cannot bring the room back.
                    times.insert(id, None);
                }
            }
            if let Err(error) = self.save_archived().await {
                // The cache no longer matches the server; reload it on the next call.
                if let Ok(mut loaded) = self.archived_loaded.lock() {
                    *loaded = false;
                }
                return Err(error);
            }
        }
        // Best effort: other clients ignore `u.archived`, and some servers may not accept tags.
        if let Err(error) = set_room_archived_tag(&room, archived, at).await {
            tracing::debug!("archive tag not written: {error}");
        }
        // Wake the room list so this row moves now rather than at the next event.
        let _ = self.row_changed.send(room.room_id().to_owned());
        Ok(())
    }

    /// Reads the archive times once per session. Called before the room list is built.
    async fn load_archived(&self) {
        let _op = self.archived_op.lock().await;
        self.load_archived_locked().await;
    }

    /// [`Self::load_archived`] with `archived_op` already held, so its fetch and merge can't
    /// race a `set_archived`'s load, change and save.
    async fn load_archived_locked(&self) {
        {
            let Ok(loaded) = self.archived_loaded.lock() else {
                return;
            };
            if *loaded {
                return;
            }
        }
        let account = self.sdk().account();
        // The server copy is authoritative (another Mudrix may have archived something); fall back
        // to the store when offline.
        let raw = match account
            .fetch_account_data(ARCHIVED_ROOMS_EVENT.into())
            .await
        {
            Ok(raw) => raw,
            Err(_) => account
                .account_data_raw(ARCHIVED_ROOMS_EVENT.into())
                .await
                .ok()
                .flatten(),
        };
        let rooms = raw
            .and_then(|raw| raw.deserialize_as::<Value>().ok())
            .and_then(|value| value.get("rooms").and_then(Value::as_object).cloned());
        if let Some(rooms) = rooms {
            let Ok(mut times) = self.archived.lock() else {
                return;
            };
            // Merge, never clear: entries written locally in the meantime (a tag fallback read,
            // a change whose save failed) survive a reload. The server wins over a cached
            // archive time, but an explicit unarchive (`None`) is kept, so the tag fallback
            // can't resurrect that room.
            for (room_id, at) in &rooms {
                if let Some(at) = at.as_u64() {
                    match times.get(room_id) {
                        Some(None) => {}
                        _ => {
                            times.insert(room_id.clone(), Some(at));
                        }
                    }
                }
            }
        }
        // Only now, after the fetch and merge, is this session's copy loaded: marking it
        // before the fetch let a concurrent `set_archived` skip the load entirely and then
        // have its change merged away (and dropped from the server by the next save).
        if let Ok(mut loaded) = self.archived_loaded.lock() {
            *loaded = true;
        }
    }

    /// Writes the archive map to global account data.
    async fn save_archived(&self) -> Result<()> {
        let rooms: serde_json::Map<String, Value> = self
            .archived
            .lock()
            .map_err(|_| Error::InvalidId("archived rooms lock poisoned".into()))?
            .iter()
            .filter_map(|(room_id, at)| at.map(|at| (room_id.clone(), Value::from(at))))
            .collect();
        let content = serde_json::json!({ "rooms": rooms });
        let raw = Raw::new(&content)
            .map_err(|error| Error::InvalidId(error.to_string()))?
            .cast_unchecked();
        self.sdk()
            .account()
            .set_account_data_raw(ARCHIVED_ROOMS_EVENT.into(), raw)
            .await?;
        Ok(())
    }

    pub async fn set_marked_unread(&self, room_id: &str, unread: bool) -> Result<()> {
        Ok(self.room(room_id)?.set_unread_flag(unread).await?)
    }
}

/// Events the unread count includes (when the push rules say they notify)
const NOTIFYING_TYPES: [&str; 5] = [
    "m.room.message",
    "m.sticker",
    "m.room.encrypted",
    "m.poll.start",
    "org.matrix.msc3381.poll.start",
];
/// Events that make a room unread whatever the push rules say, as the SDK's
/// `Room::num_unread_messages` counts them
const UNREAD_TYPES: [&str; 7] = [
    "m.room.message",
    "m.sticker",
    "m.room.encrypted",
    "m.poll.start",
    "org.matrix.msc3381.poll.start",
    "m.poll.end",
    "org.matrix.msc3381.poll.end",
];
const MAX_SCANNED_EVENTS: usize = 200;

/// A message that mentions the user and hasn't been read yet
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct UnreadMention {
    pub event_id: String,
    /// The thread the message is in
    pub thread_root: Option<String>,
    pub sender: String,
    pub sender_name: Option<String>,
    /// Per-message profile (MSC4144) the message was sent with
    pub persona: Option<crate::PersonaView>,
    pub timestamp: u64,
}

/// The most rows one [`MudrixClient::unread_feed`] call returns, whatever limit the app asks for
const MAX_UNREAD_FEED_ITEMS: usize = 100;

/// Why an event is in the unread feed. One event gets one row: a mention that is also a DM or a
/// thread reply is a `Mention`, not one row per reason.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum UnreadFeedKind {
    /// A highlight from the push rules (intentional mention, keyword or room mention), or a
    /// reply to one of the user's own messages: the same test as the unread mention count
    Mention,
    /// An unread reply in a thread the user started, replied in or follows
    ThreadReply,
    /// An unread message in a direct chat
    DirectMessage,
}

/// One unread event worth answering, newest first across every room: a mention, an unread reply
/// in a thread the user takes part in, or an unread DM. Built from the loaded events the unread
/// counts already scan, so a row can only name an event that is already on this device.
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct UnreadFeedItem {
    /// The event's ID: jump to it (in its thread, when `thread_root` is set)
    pub event_id: String,
    pub kind: UnreadFeedKind,
    pub room_id: String,
    /// The room's name; for a DM, the other person's name when known
    pub room_name: Option<String>,
    pub room_avatar_url: Option<String>,
    pub is_direct: bool,
    /// The other person in a direct chat
    pub dm_user_id: Option<String>,
    pub dm_user_name: Option<String>,
    pub dm_user_avatar_url: Option<String>,
    /// The thread the message is in
    pub thread_root: Option<String>,
    pub sender_id: String,
    pub sender_name: Option<String>,
    pub sender_avatar_url: Option<String>,
    /// Per-message profile (MSC4144) the message was sent with
    pub persona: Option<crate::PersonaView>,
    /// Milliseconds since the Unix epoch of the message
    pub timestamp: u64,
    /// One-line snippet from the same preview as the room list: reply quotes stripped, spoiler
    /// text masked. Empty for every non-text kind and for a message that can't be shown
    /// (not yet decrypted), where the app shows its usual generic label for `preview_kind`.
    pub body: String,
    pub preview_kind: LastMessageKind,
}

struct UnreadScan {
    messages: u64,
    count: u64,
    mentions: Vec<(Value, u64)>,
    /// Every unread event the feed may show in a DM, when the caller asked for them; empty
    /// otherwise (the counts never need them, only the feed does)
    unread: Vec<(Value, u64)>,
    boundary_found: bool,
}

fn str_at<'a>(value: &'a Value, pointer: &str) -> Option<&'a str> {
    value.pointer(pointer).and_then(Value::as_str)
}

/// Whether an event belongs to a thread. The server's counts include these, but they show under
/// the thread, not on the room's badge.
fn is_thread_reply(event: &Value) -> bool {
    str_at(event, "/content/m.relates_to/rel_type") == Some("m.thread")
}

/// Walks the loaded events after the user's read receipts (or their own latest message), newest
/// first, counting notifying messages and collecting the ones that mention the user: a highlight
/// from the push rules, an intentional mention or a reply to one of their messages. With
/// `collect_unread` (a DM the unread feed shows), the other unread events are kept too, as far as
/// a room row could preview one.
async fn scan_unread(
    room: &Room,
    mention_limit: usize,
    collect_unread: bool,
) -> Option<UnreadScan> {
    use matrix_sdk::ruma::events::receipt::{ReceiptThread, ReceiptType};
    let own = room.own_user_id().to_owned();
    let (cache, _handles) = event_cache_of(room).await.ok()?;
    let events: Vec<(Value, Option<Vec<matrix_sdk::ruma::push::Action>>)> = cache
        .events()
        .await
        .ok()?
        .into_iter()
        .filter_map(|event| {
            let actions = event.push_actions().map(<[_]>::to_vec);
            Some((
                event.raw().deserialize_as_unchecked::<Value>().ok()?,
                actions,
            ))
        })
        .collect();
    let ts_of = |event: &Value| event.get("origin_server_ts").and_then(Value::as_u64);

    let mut receipt_ids = std::collections::HashSet::new();
    let mut receipt_ts = 0;
    for receipt_type in [ReceiptType::Read, ReceiptType::ReadPrivate] {
        for thread in [ReceiptThread::Unthreaded, ReceiptThread::Main] {
            let Ok(Some((event_id, receipt))) = room
                .load_user_receipt(receipt_type.clone(), &thread, &own)
                .await
            else {
                continue;
            };
            let target = events
                .iter()
                .find(|(e, _)| str_at(e, "/event_id") == Some(event_id.as_str()))
                .and_then(|(e, _)| ts_of(e));
            receipt_ts = receipt_ts.max(
                target
                    .or_else(|| receipt.ts.map(|ts| u64::from(ts.0)))
                    .unwrap_or(0),
            );
            receipt_ids.insert(event_id.to_string());
        }
    }
    let boundary = events.iter().rposition(|(e, _)| {
        str_at(e, "/event_id").is_some_and(|id| receipt_ids.contains(id))
            || (str_at(e, "/sender") == Some(own.as_str())
                && !is_thread_reply(e)
                && str_at(e, "/content/m.relates_to/rel_type") != Some("m.replace"))
    });

    let own_event = |id: &str| {
        events.iter().any(|(e, _)| {
            str_at(e, "/event_id") == Some(id) && str_at(e, "/sender") == Some(own.as_str())
        })
    };
    let mut scan = UnreadScan {
        messages: 0,
        count: 0,
        mentions: Vec::new(),
        unread: Vec::new(),
        boundary_found: boundary.is_some(),
    };
    for (index, (event, actions)) in events.iter().enumerate().rev().take(MAX_SCANNED_EVENTS) {
        let read = match boundary {
            Some(boundary) => index <= boundary,
            None => ts_of(event).unwrap_or(0) <= receipt_ts,
        };
        if read {
            break;
        }
        if str_at(event, "/sender") == Some(own.as_str()) {
            continue;
        }
        if is_thread_reply(event) || event.pointer("/unsigned/redacted_because").is_some() {
            continue;
        }
        let rel_type = str_at(event, "/content/m.relates_to/rel_type");
        // An edit isn't a new message, and one of a thread reply can't be marked read here
        if rel_type == Some("m.replace") {
            continue;
        }
        let event_type = str_at(event, "/type").unwrap_or_default();
        // References and annotations (poll votes, reactions) aren't messages, even undecrypted.
        // A poll's end refers to its start but still counts, as the SDK counts it
        if matches!(rel_type, Some("m.reference" | "m.annotation"))
            && !event_type.ends_with("poll.end")
        {
            continue;
        }
        if UNREAD_TYPES.contains(&event_type) {
            scan.messages += 1;
        }
        let actions = match actions {
            Some(actions) => actions.clone(),
            None => {
                let raw = Raw::<Value>::new(event).ok()?;
                room.event_push_actions(&raw)
                    .await
                    .ok()
                    .flatten()
                    .unwrap_or_default()
            }
        };
        if scan.mentions.len() < mention_limit
            && is_mention(event, &actions, own.as_str(), &own_event)
        {
            scan.mentions
                .push((event.clone(), ts_of(event).unwrap_or_default()));
        }
        // The feed's DM rows: previewable unread events only, judged by the room row's own
        // preview (plus an encrypted event, whose snippet stays the empty placeholder). The
        // loop already stops at `MAX_SCANNED_EVENTS`, so this stays bounded the same way.
        if collect_unread
            && (event_type == "m.room.encrypted"
                || event
                    .get("content")
                    .is_some_and(|content| preview_of_content(event_type, content).is_some()))
        {
            scan.unread
                .push((event.clone(), ts_of(event).unwrap_or_default()));
        }
        if NOTIFYING_TYPES.contains(&event_type) && actions.iter().any(|a| a.should_notify()) {
            scan.count += 1;
        }
    }
    Some(scan)
}

/// A highlight from the push rules, an intentional mention or a reply to one of the user's
/// messages
fn is_mention(
    event: &Value,
    actions: &[matrix_sdk::ruma::push::Action],
    own: &str,
    own_event: &dyn Fn(&str) -> bool,
) -> bool {
    str_at(event, "/type") == Some("m.room.message")
        && str_at(event, "/content/m.relates_to/rel_type") != Some("m.replace")
        && (actions.iter().any(|a| a.is_highlight())
            || event
                .pointer("/content/m.mentions/user_ids")
                .and_then(Value::as_array)
                .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(own)))
            || (event
                .pointer("/content/m.relates_to/is_falling_back")
                .and_then(Value::as_bool)
                != Some(true)
                && str_at(event, "/content/m.relates_to/m.in_reply_to/event_id")
                    .is_some_and(own_event)))
}

/// A thread's unread replies, for the dot on its summary, the threads button and the thread list
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct ThreadUnread {
    pub root_event_id: String,
    pub unread: u64,
    pub mentions: u64,
}

/// One thread with unread replies among the loaded events
struct ThreadScan {
    root: String,
    unread: u64,
    /// The unread replies that mention the user, with their timestamps
    mention_events: Vec<(Value, u64)>,
    /// Every unread reply, with its timestamp, when the caller asked for them (the unread
    /// feed); empty otherwise, so the room list's counts keep no copies it doesn't need
    unread_events: Vec<(Value, u64)>,
    /// Unread replies that notify under the push rules, for the app icon
    notifying: u64,
    /// The user started the thread, replied in it or follows it (the root's
    /// `current_user_participated` as loaded): the server's say-so, through the loaded root
    participated: bool,
}

impl ThreadScan {
    fn mentions(&self) -> u64 {
        self.mention_events.len() as u64
    }

    /// Threads the user takes part in or is mentioned in, as the room's thread count lists them
    fn involves_user(&self) -> bool {
        self.participated || !self.mention_events.is_empty()
    }
}

async fn receipt_time(
    room: &Room,
    thread: &matrix_sdk::ruma::events::receipt::ReceiptThread,
) -> u64 {
    use matrix_sdk::ruma::events::receipt::ReceiptType;
    let own = room.own_user_id();
    let cache = event_cache_of(room).await.ok().map(|(cache, _)| cache);
    let mut newest = 0u64;
    for receipt_type in [ReceiptType::Read, ReceiptType::ReadPrivate] {
        if let Ok(Some((event_id, receipt))) =
            room.load_user_receipt(receipt_type, thread, own).await
        {
            let target = match &cache {
                Some(cache) => cache
                    .find_event(&event_id)
                    .await
                    .ok()
                    .flatten()
                    .and_then(|event| {
                        event
                            .raw()
                            .get_field::<u64>("origin_server_ts")
                            .ok()
                            .flatten()
                    }),
                None => None,
            };
            newest = newest.max(
                target
                    .or_else(|| receipt.ts.map(|ts| u64::from(ts.0)))
                    .unwrap_or(0),
            );
        }
    }
    newest
}

pub(crate) async fn thread_read_up_to(room: &Room, root: &matrix_sdk::ruma::EventId) -> u64 {
    use matrix_sdk::ruma::events::receipt::ReceiptThread;
    let unthreaded = receipt_time(room, &ReceiptThread::Unthreaded).await;
    receipt_time(room, &ReceiptThread::Thread(root.to_owned()))
        .await
        .max(unthreaded)
}

/// Walks the loaded thread replies (plus any missed replies fetched from the server) and finds the
/// threads with replies the user hasn't read: newer than the thread's own receipt, an unthreaded
/// receipt ("mark as read" reads every thread) and the user's own latest reply in it. With
/// `collect_replies` (the unread feed), every unread reply is kept beside the mentions; the counts
/// only need the mentions.
async fn scan_threads(
    room: &Room,
    missed: Vec<matrix_sdk::deserialized_responses::TimelineEvent>,
    collect_replies: bool,
) -> Vec<ThreadScan> {
    use matrix_sdk::ruma::events::receipt::{ReceiptThread, ReceiptType};
    let own = room.own_user_id().to_owned();
    let Ok((cache, _handles)) = event_cache_of(room).await else {
        return Vec::new();
    };
    let loaded = cache.events().await.unwrap_or_default();
    let mut seen: HashSet<String> = HashSet::new();
    let mut all = Vec::with_capacity(loaded.len() + missed.len());
    for event in loaded.into_iter().chain(missed) {
        if let Some(id) = event.event_id() {
            if !seen.insert(id.as_str().to_owned()) {
                continue;
            }
        }
        all.push(event);
    }
    let events: Vec<(Value, Option<Vec<matrix_sdk::ruma::push::Action>>)> = all
        .iter()
        .filter_map(|event| {
            let actions = event.push_actions().map(<[_]>::to_vec);
            Some((
                event.raw().deserialize_as_unchecked::<Value>().ok()?,
                actions,
            ))
        })
        .collect();
    let ts_of = |event: &Value| {
        event
            .get("origin_server_ts")
            .and_then(Value::as_u64)
            .unwrap_or(0)
    };
    let own_event = |id: &str| {
        events.iter().any(|(e, _)| {
            str_at(e, "/event_id") == Some(id) && str_at(e, "/sender") == Some(own.as_str())
        })
    };
    // A receipt's position: its event's timestamp when loaded, else the time it was sent
    let receipt_ts = |event_id: &str, receipt: &matrix_sdk::ruma::events::receipt::Receipt| {
        events
            .iter()
            .find(|(e, _)| str_at(e, "/event_id") == Some(event_id))
            .map(|(e, _)| ts_of(e))
            .or_else(|| receipt.ts.map(|ts| u64::from(ts.0)))
            .unwrap_or(0)
    };

    let mut threads: Vec<(String, Vec<usize>)> = Vec::new();
    for (index, (event, _)) in events.iter().enumerate() {
        if !is_thread_reply(event)
            || event.pointer("/unsigned/redacted_because").is_some()
            || !NOTIFYING_TYPES.contains(&str_at(event, "/type").unwrap_or_default())
        {
            continue;
        }
        let Some(root) = str_at(event, "/content/m.relates_to/event_id") else {
            continue;
        };
        match threads.iter_mut().find(|(id, _)| id == root) {
            Some((_, replies)) => replies.push(index),
            None => threads.push((root.to_owned(), vec![index])),
        }
    }
    if threads.is_empty() {
        return Vec::new();
    }

    let mut unthreaded_ts = 0;
    for receipt_type in [ReceiptType::Read, ReceiptType::ReadPrivate] {
        if let Ok(Some((event_id, receipt))) = room
            .load_user_receipt(receipt_type, &ReceiptThread::Unthreaded, &own)
            .await
        {
            unthreaded_ts = unthreaded_ts.max(receipt_ts(event_id.as_str(), &receipt));
        }
    }

    let mut found = Vec::new();
    for (root, mut replies) in threads {
        replies.sort_by_key(|&i| ts_of(&events[i].0));
        let Ok(root_id) = matrix_sdk::ruma::EventId::parse(&root) else {
            continue;
        };
        let root_event = match events
            .iter()
            .find(|(e, _)| str_at(e, "/event_id") == Some(root.as_str()))
        {
            Some((event, _)) => Some(event.clone()),
            None => cache
                .find_event(&root_id)
                .await
                .ok()
                .flatten()
                .and_then(|event| event.raw().deserialize_as_unchecked::<Value>().ok()),
        };
        let participated = replies
            .iter()
            .any(|&i| str_at(&events[i].0, "/sender") == Some(own.as_str()))
            || root_event.as_ref().is_some_and(|root| {
                str_at(root, "/sender") == Some(own.as_str())
                    || root
                        .pointer("/unsigned/m.relations/m.thread/current_user_participated")
                        .and_then(Value::as_bool)
                        == Some(true)
            });
        let mut read_ts = unthreaded_ts;
        for receipt_type in [ReceiptType::Read, ReceiptType::ReadPrivate] {
            if let Ok(Some((event_id, receipt))) = room
                .load_user_receipt(receipt_type, &ReceiptThread::Thread(root_id.clone()), &own)
                .await
            {
                read_ts = read_ts.max(receipt_ts(event_id.as_str(), &receipt));
            }
        }
        if let Some(own_reply) = replies
            .iter()
            .filter(|&&i| str_at(&events[i].0, "/sender") == Some(own.as_str()))
            .map(|&i| ts_of(&events[i].0))
            .max()
        {
            read_ts = read_ts.max(own_reply);
        }
        let unread: Vec<usize> = replies
            .into_iter()
            .filter(|&i| {
                str_at(&events[i].0, "/sender") != Some(own.as_str())
                    && ts_of(&events[i].0) > read_ts
            })
            .collect();
        if unread.is_empty() {
            continue;
        }
        let mut mention_events = Vec::new();
        let mut unread_events = Vec::new();
        if collect_replies {
            for &i in &unread {
                unread_events.push((events[i].0.clone(), ts_of(&events[i].0)));
            }
        }
        let mut notifying = 0;
        for &i in &unread {
            let (event, actions) = &events[i];
            let actions = match actions {
                Some(actions) => actions.clone(),
                None => match Raw::<Value>::new(event) {
                    Ok(raw) => room
                        .event_push_actions(&raw)
                        .await
                        .ok()
                        .flatten()
                        .unwrap_or_default(),
                    Err(_) => Vec::new(),
                },
            };
            if is_mention(event, &actions, own.as_str(), &own_event) {
                mention_events.push((event.clone(), ts_of(event)));
            }
            if actions.iter().any(|a| a.should_notify()) {
                notifying += 1;
            }
        }
        found.push(ThreadScan {
            root,
            unread: unread.len() as u64,
            mention_events,
            unread_events,
            notifying,
            participated,
        });
    }
    found
}

fn is_muted(room: &Room) -> bool {
    matches!(
        room.cached_user_defined_notification_mode(),
        Some(matrix_sdk::notification_settings::RoomNotificationMode::Mute)
    )
}

/// Unread counts the way the room list shows them: main-timeline messages and notifying messages
/// after the read marker, plus mentions of the user in the main timeline and in every thread
/// (`threads`). The notification mode only changes notifications (the app icon): a muted room
/// counts none, but its messages and mentions still show. Replies that notify, in threads the
/// user takes part in, count as notifications too. The server's counts include thread replies, and the SDK doesn't ask the
/// server to split them out, so the server's counts aren't used.
async fn unread_counts(room: &Room, threads: &[ThreadScan]) -> Option<UnreadCounts> {
    if room.state() != RoomState::Joined {
        return None;
    }
    let muted = is_muted(room);
    let thread_mentions: u64 = threads.iter().map(ThreadScan::mentions).sum();
    let thread_notifying: u64 = if muted {
        0
    } else {
        threads
            .iter()
            .filter(|thread| thread.involves_user())
            .map(|thread| thread.notifying)
            .sum()
    };
    if room.num_unread_messages() == 0 && room.read_receipts().latest_active.is_some() {
        return Some(UnreadCounts {
            messages: 0,
            notifications: thread_notifying,
            mentions: thread_mentions,
        });
    }
    let scan = scan_unread(room, MAX_SCANNED_EVENTS, false).await?;
    let counts = unread_counts_from(
        scan.boundary_found,
        UnreadCounts {
            messages: scan.messages,
            notifications: scan.count,
            mentions: scan.mentions.len() as u64,
        },
        UnreadCounts {
            messages: room.num_unread_messages(),
            notifications: room.num_unread_notifications(),
            mentions: room.num_unread_mentions(),
        },
    );
    Some(UnreadCounts {
        messages: counts.messages,
        notifications: if muted {
            0
        } else {
            counts.notifications + thread_notifying
        },
        mentions: counts.mentions + thread_mentions,
    })
}

/// The unread counts from the scan of the loaded timeline (`scanned`: messages, notifications and
/// mentions after the read marker) and the SDK's own counts (`sdk`: the same, as the SDK counts
/// them). Both leave thread replies out. The scan decides once it has found the marker: it also
/// finds a receipt that points at a thread reply, which a thread's read receipt and "mark as read"
/// (when a thread reply is the newest message) both send, and the SDK's counts skip that. Without the marker, the SDK's counts stand in: it isn't among the loaded messages,
/// so they count every loaded one. The scan's mentions are kept when there are more.
fn unread_counts_from(
    boundary_found: bool,
    scanned: UnreadCounts,
    sdk: UnreadCounts,
) -> UnreadCounts {
    if boundary_found {
        return scanned;
    }
    UnreadCounts {
        mentions: scanned.mentions.max(sdk.mentions),
        ..sdk
    }
}

/// The thread an event belongs to, when it is in one
fn thread_root_of(event: &Value) -> Option<String> {
    (str_at(event, "/content/m.relates_to/rel_type") == Some("m.thread"))
        .then(|| str_at(event, "/content/m.relates_to/event_id"))
        .flatten()
        .map(str::to_owned)
}

/// The snippet of a feed row: the room row's preview of the event, so a reply shows no quote and
/// formatted spoiler text is masked. An encrypted event (not yet decrypted) and anything with no
/// previewable kind get the empty `Other` placeholder the room row uses for an event that can't
/// be shown; ciphertext and bodies are never surfaced here.
fn feed_preview_of_event(event: &Value) -> (LastMessageKind, String) {
    let event_type = str_at(event, "/type").unwrap_or_default();
    if event_type == "m.room.encrypted" {
        return (LastMessageKind::Other, String::new());
    }
    event
        .get("content")
        .and_then(|content| preview_of_content(event_type, content))
        .unwrap_or((LastMessageKind::Other, String::new()))
}

/// One unread event that may belong in the feed, before the rows are merged, sorted and cut.
/// `muted_direct` marks a muted DM, where only a mention may show.
#[derive(Clone, Debug)]
struct FeedCandidate {
    room_id: String,
    event_id: String,
    timestamp: u64,
    thread_root: Option<String>,
    mention: bool,
    thread_reply: bool,
    direct_message: bool,
    muted_direct: bool,
    event: Value,
}

fn feed_kind(candidate: &FeedCandidate) -> UnreadFeedKind {
    if candidate.mention {
        UnreadFeedKind::Mention
    } else if candidate.thread_reply {
        UnreadFeedKind::ThreadReply
    } else {
        UnreadFeedKind::DirectMessage
    }
}

/// Merges the candidates into rows: the same event reached as a mention, a thread reply and a DM
/// is one row, mention first. A muted DM contributes only its mentions. Newest first, ties by
/// room then event ID, so the order never depends on the scan's. At most
/// `MAX_UNREAD_FEED_ITEMS` rows, and none for a zero limit.
fn build_unread_feed(candidates: Vec<FeedCandidate>, limit: u32) -> Vec<FeedCandidate> {
    let limit = (limit as usize).min(MAX_UNREAD_FEED_ITEMS);
    if limit == 0 {
        return Vec::new();
    }
    let mut by_event: HashMap<(String, String), FeedCandidate> = HashMap::new();
    for candidate in candidates {
        if candidate.event_id.is_empty() {
            continue;
        }
        match by_event.get_mut(&(candidate.room_id.clone(), candidate.event_id.clone())) {
            Some(found) => {
                found.mention |= candidate.mention;
                found.thread_reply |= candidate.thread_reply;
                found.direct_message |= candidate.direct_message;
                found.muted_direct |= candidate.muted_direct;
                if found.thread_root.is_none() {
                    found.thread_root = candidate.thread_root;
                }
                found.timestamp = found.timestamp.max(candidate.timestamp);
            }
            None => {
                by_event.insert(
                    (candidate.room_id.clone(), candidate.event_id.clone()),
                    candidate,
                );
            }
        }
    }
    let mut found: Vec<FeedCandidate> = by_event
        .into_values()
        .filter(|candidate| {
            (candidate.mention || candidate.thread_reply || candidate.direct_message)
                && !(candidate.muted_direct && !candidate.mention)
        })
        .collect();
    found.sort_by(|a, b| {
        b.timestamp
            .cmp(&a.timestamp)
            .then_with(|| a.room_id.cmp(&b.room_id))
            .then_with(|| a.event_id.cmp(&b.event_id))
    });
    found.truncate(limit);
    found
}

/// The inbox's mentions for a room: the main-timeline scan and every thread's mentions merged,
/// newest first, trimmed to `limit`. The same events the badge count in [`unread_counts`] is
/// built from, so a limit at the badge count shows them all.
fn merge_mention_events(
    main: Vec<(Value, u64)>,
    threads: &[ThreadScan],
    limit: usize,
) -> Vec<(Value, u64)> {
    let mut found = main;
    for thread in threads {
        found.extend(thread.mention_events.iter().cloned());
    }
    found.sort_by_key(|(_, ts)| std::cmp::Reverse(*ts));
    found.truncate(limit);
    found
}

/// The feed candidates of one room's scans: main-timeline mentions, the DM's other unread events
/// the scan kept, and the unread replies of threads the user takes part in; in a thread they
/// don't take part in, only the replies that mention them (the same lines the thread counts
/// draw, `ThreadScan::involves_user`).
fn feed_candidates_for_room(
    room_id: &str,
    is_direct: bool,
    muted: bool,
    main: Option<&UnreadScan>,
    threads: &[ThreadScan],
) -> Vec<FeedCandidate> {
    let muted_direct = is_direct && muted;
    let new = |event: &Value,
               timestamp: u64,
               thread_root: Option<String>,
               mention: bool,
               thread_reply: bool,
               direct_message: bool|
     -> FeedCandidate {
        FeedCandidate {
            room_id: room_id.to_owned(),
            event_id: str_at(event, "/event_id").unwrap_or_default().to_owned(),
            timestamp,
            thread_root,
            mention,
            thread_reply,
            direct_message,
            muted_direct,
            event: event.clone(),
        }
    };
    let mut found = Vec::new();
    if let Some(main) = main {
        for (event, timestamp) in &main.mentions {
            found.push(new(
                event,
                *timestamp,
                thread_root_of(event),
                true,
                false,
                is_direct,
            ));
        }
        for (event, timestamp) in &main.unread {
            found.push(new(
                event,
                *timestamp,
                thread_root_of(event),
                false,
                false,
                is_direct,
            ));
        }
    }
    for thread in threads {
        let mentions: HashSet<&str> = thread
            .mention_events
            .iter()
            .filter_map(|(event, _)| str_at(event, "/event_id"))
            .collect();
        if thread.participated {
            for (event, timestamp) in &thread.unread_events {
                let mention = str_at(event, "/event_id").is_some_and(|id| mentions.contains(id));
                found.push(new(
                    event,
                    *timestamp,
                    Some(thread.root.clone()),
                    mention,
                    true,
                    is_direct,
                ));
            }
        }
        for (event, timestamp) in &thread.mention_events {
            found.push(new(
                event,
                *timestamp,
                Some(thread.root.clone()),
                true,
                thread.participated,
                is_direct,
            ));
        }
    }
    found
}

fn member_name(member: &RoomMember) -> String {
    let name = member.name();
    if member.name_ambiguous() {
        format!("{name} ({})", member.user_id())
    } else {
        name.to_owned()
    }
}

/// The user's own membership event in an invited room: who sent it, whether it's a DM invite and
/// when (stripped state often has no timestamp)
async fn own_invite(room: &Room) -> Option<Value> {
    let raw = room
        .get_state_event(StateEventType::RoomMember, room.own_user_id().as_str())
        .await
        .ok()??;
    state_event_value(raw)
}

/// The most characters of a message a room list row shows
const MAX_PREVIEW_CHARS: usize = 140;

/// A reply's text without its fallback: the `>`-quoted lines at the start of the body that
/// clients put in front of the real text, and the empty line after them.
///
/// Only call this for an event that actually replies to something (its content has an
/// `m.in_reply_to`): a message that merely starts with `>` is quoting by hand and keeps it.
fn strip_reply_fallback(body: &str) -> &str {
    if !body.starts_with('>') {
        return body;
    }
    let mut rest = body;
    loop {
        let (line, after) = match rest.find('\n') {
            Some(end) => (&rest[..end], Some(&rest[end + 1..])),
            None => (rest, None),
        };
        let Some(after) = after else {
            // The body ends inside the fallback: nothing was written after it
            return if line.starts_with('>') { "" } else { rest };
        };
        if line.starts_with('>') {
            rest = after;
            continue;
        }
        if line.trim().is_empty() {
            rest = after;
        }
        return rest;
    }
}

/// A message's text for a notification, without the quote that some clients put before a reply.
/// Newer clients send none, so only the quote's own form (`> <@user:server> `, or `> * <` for an
/// action) goes: any other quote was typed.
pub(crate) fn without_reply_quote<'a>(content: &Value, body: &'a str) -> &'a str {
    let is_reply = content
        .pointer("/m.relates_to/m.in_reply_to/event_id")
        .is_some();
    if !is_reply || !(body.starts_with("> <@") || body.starts_with("> * <@")) {
        return body;
    }
    let reply = strip_reply_fallback(body);
    if reply.trim().is_empty() {
        body
    } else {
        reply
    }
}

/// `body` as a one-line preview: whitespace collapsed, control characters dropped, at most
/// [`MAX_PREVIEW_CHARS`] characters (the last one is `…` when the text was cut).
fn preview_text(body: &str, is_reply: bool) -> String {
    let body = if is_reply {
        strip_reply_fallback(body)
    } else {
        body
    };
    let mut text = String::with_capacity(MAX_PREVIEW_CHARS * 2);
    let mut chars = body.chars();
    let mut count = 0;
    let mut truncated = false;
    for c in chars.by_ref() {
        let collapsed = if c.is_whitespace() {
            (!text.is_empty() && !text.ends_with(' ')).then_some(' ')
        } else if c.is_control() {
            None
        } else {
            Some(c)
        };
        let Some(collapsed) = collapsed else {
            continue;
        };
        if count == MAX_PREVIEW_CHARS {
            // Stop as soon as the preview is full; only trailing whitespace after the cut
            // wouldn't be shown, so anything else means the body was longer.
            truncated =
                !collapsed.is_whitespace() || chars.any(|c| !c.is_whitespace() && !c.is_control());
            break;
        }
        text.push(collapsed);
        count += 1;
    }
    let text = text.trim_end();
    if !truncated {
        return text.to_owned();
    }
    let mut text: String = text.chars().take(MAX_PREVIEW_CHARS - 1).collect();
    text.push('…');
    text
}

/// What an event's type and content say for a room list row: its kind and the text to show,
/// which is empty for every kind but a text message.
fn preview_of_content(event_type: &str, content: &Value) -> Option<(LastMessageKind, String)> {
    let text = || {
        let is_reply = content
            .pointer("/m.relates_to/m.in_reply_to/event_id")
            .is_some();
        let body = content
            .get("body")
            .and_then(Value::as_str)
            .unwrap_or_default();
        // A per-message profile's `name: ` prefix is only there for clients without personas
        let persona = crate::persona::persona_in(Some(content));
        let fallback = persona
            .as_ref()
            .and_then(crate::persona::PersonaView::fallback_name);
        // The formatted body reads better than its Markdown source when it has one
        let formatted = (content.get("format").and_then(Value::as_str)
            == Some("org.matrix.custom.html"))
        .then(|| content.get("formatted_body").and_then(Value::as_str))
        .flatten()
        .and_then(|html| {
            crate::content::formatted_text(&crate::persona::strip_html_fallback(html, fallback))
        });
        match formatted {
            Some(formatted) => preview_text(&formatted, is_reply),
            None => {
                let body = if is_reply {
                    strip_reply_fallback(body)
                } else {
                    body
                };
                preview_text(&crate::persona::strip_body_fallback(body, fallback), false)
            }
        }
    };
    Some(match event_type {
        "m.room.message" => match content
            .get("msgtype")
            .and_then(Value::as_str)
            .unwrap_or_default()
        {
            "m.text" | "m.notice" | "m.emote" => (LastMessageKind::Text, text()),
            "m.image" => (LastMessageKind::Image, String::new()),
            "m.video" => (LastMessageKind::Video, String::new()),
            "m.audio" => (LastMessageKind::Audio, String::new()),
            "m.file" => (LastMessageKind::File, String::new()),
            // The caption when there is one
            gallery if crate::content::GALLERY_MSGTYPES.contains(&gallery) => {
                let caption = text();
                if caption.trim().is_empty() {
                    (LastMessageKind::Image, String::new())
                } else {
                    (LastMessageKind::Text, caption)
                }
            }
            // A location, a verification request, ...: nothing the row can say
            _ => (LastMessageKind::Other, String::new()),
        },
        "m.sticker" => (LastMessageKind::Sticker, String::new()),
        "m.poll.start" | "org.matrix.msc3381.poll.start" => (LastMessageKind::Poll, String::new()),
        "m.call.invite"
        | "m.call.answer"
        | "m.call.reject"
        | "m.call.select_answer"
        | "m.call.negotiate"
        | "m.call.candidates"
        | "m.call.hangup"
        | "m.rtc.notification"
        | "org.matrix.msc4075.rtc.notification"
        | "m.call.notify"
        | "org.matrix.msc4075.call.notify" => (LastMessageKind::Call, String::new()),
        beacon_info if BEACON_INFO_TYPES.contains(&beacon_info) => {
            (LastMessageKind::LiveLocation, String::new())
        }
        _ => return None,
    })
}

/// The content an edit event replaces its target with. An `m.replace` relation carries the text to
/// show under `m.new_content`; the edit's own body is only a fallback that still quotes the old
/// text.
fn replacement_content(event: &Value) -> Option<&Value> {
    (str_at(event, "/content/m.relates_to/rel_type") == Some("m.replace"))
        .then(|| event.pointer("/content/m.new_content"))
        .flatten()
}

/// The replacement content of the newest edit of `event_id` still in memory, by `sender`. An edit
/// does not always become the room's latest event, so the row looks for one next to the message it
/// replaces. Reading the event cache keeps this free of any request.
async fn latest_edit_content(room: &Room, event_id: &str, sender: &str) -> Option<Value> {
    let (cache, _handles) = event_cache_of(room).await.ok()?;
    cache
        .rfind_map_event_in_memory_by(|event| {
            let value = event.raw().deserialize_as_unchecked::<Value>().ok()?;
            let content = value.get("content")?;
            let is_edit = str_at(content, "/m.relates_to/rel_type") == Some("m.replace")
                && str_at(content, "/m.relates_to/event_id") == Some(event_id)
                && str_at(&value, "/sender") == Some(sender);
            is_edit
                .then(|| content.get("m.new_content").cloned())
                .flatten()
        })
        .await
        .ok()
        .flatten()
}

/// The preview of the room's latest event, with an edit's text in place of the text it replaced.
/// An edit that leaves no text behind (the message was cleared) doesn't blank the row: the preview
/// it replaced stays.
fn preview_of_event(event: &Value, edited: Option<&Value>) -> Option<(LastMessageKind, String)> {
    let event_type = event.get("type")?.as_str()?;
    let original = preview_of_content(event_type, event.get("content")?);
    let edited = edited.and_then(|content| preview_of_content(event_type, content));
    match edited {
        Some((LastMessageKind::Text, body)) if body.is_empty() => original,
        Some(edited) => Some(edited),
        None => original,
    }
}

/// The preview of a local message (this device is sending it, or it failed to send): its content
/// wasn't encrypted, so it can always be read.
fn local_message(value: &LocalLatestEventValue, own: &UserId) -> Option<LastMessage> {
    let (raw, event_type) = value.content.raw();
    let content: Value = raw.deserialize_as_unchecked().ok()?;
    // An edit sent from this device carries only its fallback body, like the edit event it becomes
    let replacement = (str_at(&content, "/m.relates_to/rel_type") == Some("m.replace"))
        .then(|| content.get("m.new_content"))
        .flatten();
    let (kind, body) = preview_of_content(event_type, replacement.unwrap_or(&content))?;
    Some(LastMessage {
        body,
        sender_id: own.to_string(),
        sender_name: None,
        is_own: true,
        timestamp: u64::from(value.timestamp.0),
        kind,
    })
}

/// The room's one-line preview, from the SDK's latest event of the room.
///
/// That value is the last displayable event of the room, already decrypted when the room is
/// encrypted, and recomputed from the event cache and the send queue (never with a request of
/// its own): the SDK drops redactions, reactions and still-encrypted events when it picks it, and
/// resolves an edit onto the message it replaced. A latest event that can't be shown at all (an
/// invite, a membership change, a redacted message) has no preview.
///
/// `known` is a member of the room the caller has already loaded (the partner of a DM): when the
/// message is theirs, their name comes from it instead of a second read of the store.
async fn last_message(room: &Room, known: Option<&RoomMember>) -> Option<LastMessage> {
    let own = room.own_user_id();
    match room.latest_event() {
        LatestEventValue::Remote(event) => {
            let timestamp = event.timestamp().map_or(0, |ts| u64::from(ts.0));
            let sender_id = event.sender()?.to_string();
            let is_own = sender_id == own.as_str();
            if matches!(event.kind, TimelineEventKind::UnableToDecrypt { .. }) {
                // Its keys haven't arrived: show nothing rather than the ciphertext. The app
                // shows a generic label for `Other` with an empty body.
                return Some(LastMessage {
                    body: String::new(),
                    sender_id,
                    sender_name: None,
                    is_own,
                    timestamp,
                    kind: LastMessageKind::Other,
                });
            }
            let value: Value = event.raw().deserialize_as_unchecked().ok()?;
            // State events (a join, a knock) and redacted messages aren't messages, but a live
            // location is
            if (value.get("state_key").is_some() && !is_live_location(&value))
                || value.pointer("/unsigned/redacted_because").is_some()
            {
                return None;
            }
            // The SDK resolves an edit onto the message it replaces, handing the edit event as the
            // latest one: the text to show is then the replacement, never the fallback body of the
            // edit itself.
            let edited = match replacement_content(&value) {
                Some(content) => Some(content.clone()),
                None => match str_at(&value, "/event_id") {
                    Some(id) => latest_edit_content(room, id, &sender_id).await,
                    None => None,
                },
            };
            let (kind, body) = preview_of_event(&value, edited.as_ref())?;
            // A message sent with a per-message profile reads under that profile's name
            let persona_name = crate::persona::persona_in(edited.as_ref().or(value.get("content")))
                .and_then(|persona| persona.display_name);
            let sender_name = if is_own {
                None
            } else if persona_name.is_some() {
                persona_name
            } else if let Some(member) = known.filter(|m| m.user_id().as_str() == sender_id) {
                Some(member_name(member))
            } else {
                match parse_user_id(&sender_id) {
                    Ok(id) => room
                        .get_member_no_sync(id)
                        .await
                        .ok()
                        .flatten()
                        .map(|m| member_name(&m)),
                    Err(_) => None,
                }
            };
            Some(LastMessage {
                body,
                sender_id,
                sender_name,
                is_own,
                timestamp,
                kind,
            })
        }
        LatestEventValue::LocalIsSending(value)
        | LatestEventValue::LocalHasBeenSent { value, .. }
        | LatestEventValue::LocalCannotBeSent(value) => local_message(&value, own),
        LatestEventValue::None | LatestEventValue::RemoteInvite { .. } => None,
    }
}

/// Forwards every change of a room's latest event to `sender`, until dropped. This is what keeps
/// a preview live when a message arrives in a room that doesn't move in the list.
fn watch_latest_event(
    latest_events: LatestEvents,
    room_id: OwnedRoomId,
    sender: futures_channel::mpsc::UnboundedSender<OwnedRoomId>,
) -> matrix_sdk::executor::AbortOnDrop<()> {
    matrix_sdk::executor::AbortOnDrop::new(matrix_sdk::executor::spawn(async move {
        let Ok(Some(mut subscriber)) = latest_events.listen_and_subscribe_to_room(&room_id).await
        else {
            return;
        };
        // The value it has now is the one the summary was just built from
        let _ = subscriber.next_now().await;
        while subscriber.next().await.is_some() {
            if sender.unbounded_send(room_id.clone()).is_err() {
                return;
            }
        }
    }))
}

/// A room's loaded events. The handles keep the cache's tasks alive while it is read.
pub(crate) async fn event_cache_of(
    room: &Room,
) -> Result<(RoomEventCache, Arc<EventCacheDropHandles>)> {
    room.client()
        .event_cache()
        .ok_or_else(|| Error::Sdk("the event cache is off".into()))?
        .room(room.room_id())
        .await
        .map_err(|e| Error::Sdk(e.to_string()))
}

/// Forwards every room whose read receipts changed to `sender`, until dropped: its unread counts
/// may have changed. After a lag, every room is forwarded, as any of them may have changed. The
/// SDK only reports receipts that move the room's own read state, so the user's thread and
/// unthreaded receipts (reading a thread, here or on another device) are watched as well.
fn watch_read_receipts(
    client: matrix_sdk::Client,
    sender: futures_channel::mpsc::UnboundedSender<OwnedRoomId>,
) -> (
    matrix_sdk::executor::AbortOnDrop<()>,
    matrix_sdk::event_handler::EventHandlerDropGuard,
) {
    use matrix_sdk::ruma::events::receipt::{ReceiptThread, SyncReceiptEvent};
    use tokio::sync::broadcast::error::RecvError;
    let thread_sender = sender.clone();
    let handle = client.add_event_handler(move |event: SyncReceiptEvent, room: Room| {
        let sender = thread_sender.clone();
        async move {
            let own = room.own_user_id();
            let ours = event
                .content
                .values()
                .flat_map(|types| types.values())
                .any(|users| {
                    users
                        .get(own)
                        .is_some_and(|receipt| receipt.thread != ReceiptThread::Main)
                });
            if ours {
                let _ = sender.unbounded_send(room.room_id().to_owned());
            }
        }
    });
    let guard = client.event_handler_drop_guard(handle);
    let mut updates = client.room_info_notable_update_receiver();
    let task = matrix_sdk::executor::AbortOnDrop::new(matrix_sdk::executor::spawn(async move {
        loop {
            let room_ids: Vec<OwnedRoomId> = match updates.recv().await {
                Ok(update)
                    if update
                        .reasons
                        .contains(RoomInfoNotableUpdateReasons::READ_RECEIPT) =>
                {
                    vec![update.room_id]
                }
                Ok(_) => continue,
                Err(RecvError::Lagged(_)) => client
                    .rooms()
                    .iter()
                    .map(|room| room.room_id().to_owned())
                    .collect(),
                Err(RecvError::Closed) => return,
            };
            for room_id in room_ids {
                if sender.unbounded_send(room_id).is_err() {
                    return;
                }
            }
        }
    }));
    (task, guard)
}

/// Forwards every room woken through `row_changed` (archived, marked read) to `sender`, until
/// dropped. After a lag, every room is forwarded, as any of them may have been dropped; rows not
/// shown are skipped by the list.
fn watch_row_changes(
    client: matrix_sdk::Client,
    mut receiver: tokio::sync::broadcast::Receiver<OwnedRoomId>,
    sender: futures_channel::mpsc::UnboundedSender<OwnedRoomId>,
) -> matrix_sdk::executor::AbortOnDrop<()> {
    use tokio::sync::broadcast::error::RecvError;
    matrix_sdk::executor::AbortOnDrop::new(matrix_sdk::executor::spawn(async move {
        loop {
            let room_ids: Vec<OwnedRoomId> = match receiver.recv().await {
                Ok(room_id) => vec![room_id],
                Err(RecvError::Lagged(_)) => client
                    .rooms()
                    .iter()
                    .map(|room| room.room_id().to_owned())
                    .collect(),
                Err(RecvError::Closed) => return,
            };
            for room_id in room_ids {
                if sender.unbounded_send(room_id).is_err() {
                    return;
                }
            }
        }
    }))
}

/// Reads what [`RoomSummary`] can't get synchronously: the DM partner (an invite with
/// `is_direct` counts as a DM from its inviter), their name and picture, the unread counts, the
/// time of the latest loaded event of any kind and the latest message.
/// The room's creation time, from the timestamp of its `m.room.create` event. The stripped state
/// in an invite carries no timestamp, so an invited room sorts without one.
async fn room_created_at(room: &Room) -> Option<u64> {
    let raw = room
        .get_state_event_static::<RoomCreateEventContent>()
        .await
        .ok()
        .flatten()?;
    match raw.deserialize().ok()? {
        SyncOrStrippedState::Sync(SyncStateEvent::Original(event)) => {
            Some(u64::from(event.origin_server_ts.0))
        }
        _ => None,
    }
}

/// The archive time for `room`: the synced account-data map first, then the `u.archived` tag
/// written by older builds. Reading a legacy tag caches it for the rest of the session.
async fn archived_at(client: &MudrixClient, room: &Room) -> Option<u64> {
    let id = room.room_id().as_str();
    if let Ok(times) = client.archived.lock() {
        if let Some(state) = times.get(id) {
            // `None` is an explicit unarchive; do not let the old tag resurrect the room.
            return *state;
        }
    }
    let tags = room.tags().await.ok().flatten()?;
    let at = tags
        .iter()
        .find(|(name, _)| name.to_string() == ARCHIVE_TAG)
        .and_then(|(_, info)| info.order)
        .filter(|order| order.is_finite() && *order >= 0.0)
        .map(|order| order as u64)?;
    if let Ok(mut times) = client.archived.lock() {
        times.insert(id.to_owned(), Some(at));
    }
    Some(at)
}

fn now_ms() -> u64 {
    // `MilliSecondsSinceUnixEpoch::now` is the SDK's wasm-safe clock; `SystemTime::now` panics on
    // wasm32-unknown-unknown ("time not implemented on this platform").
    u64::from(matrix_sdk::ruma::MilliSecondsSinceUnixEpoch::now().0)
}

/// Writes or removes the `u.archived` tag. The tag's `order` is the archive time, so a message
/// sent after it is a new message; history already unread when the room was archived is not.
async fn set_room_archived_tag(room: &Room, archived: bool, at: u64) -> Result<()> {
    let tag = TagName::User(
        ARCHIVE_TAG
            .parse::<UserTagName>()
            .map_err(|error| Error::InvalidId(error.to_string()))?,
    );
    if archived {
        let mut info = TagInfo::new();
        info.order = Some(at as f64);
        room.set_tag(tag, info).await?;
    } else {
        room.remove_tag(tag).await?;
    }
    Ok(())
}

/// The DM partner an invite claims, from its own member event: the sender, only when
/// the invite says `is_direct`. That flag is sender-controlled, so a friendship-typed
/// invite never counts as a DM from it — accepting one must not write the friendship
/// room into `m.direct`.
fn invite_dm_partner(invite: &Value, is_friendship: bool) -> Option<String> {
    if is_friendship {
        return None;
    }
    (invite
        .pointer("/content/is_direct")
        .and_then(Value::as_bool)
        == Some(true))
    .then(|| str_at(invite, "/sender").map(ToOwned::to_owned))
    .flatten()
}

/// The partner `accept_invite` may mark direct after a join: nobody for a friendship
/// room (see [`invite_dm_partner`]), even when a stored joined-here record predates
/// the guard and still carries a partner for it.
fn accept_dm_partner(is_friendship: bool, dm_user_id: Option<&str>) -> Option<&str> {
    if is_friendship {
        None
    } else {
        dm_user_id
    }
}

pub(crate) async fn room_extras(client: &MudrixClient, room: &Room) -> RoomExtras {
    let mut extras = RoomExtras {
        name: room_display_name(room).await,
        avatar_url: explicit_avatar_url(room).await,
        can_post: crate::room_details::can_post(room).await,
        ..Default::default()
    };
    let partner = if room.state() == RoomState::Invited {
        own_invite(room).await.and_then(|invite| {
            invite_dm_partner(&invite, client.friendship_snapshot_of_invite(room))
        })
    } else {
        room.direct_targets()
            .into_iter()
            .next()
            .map(|t| t.to_string())
    };
    // Kept for the preview below: in a DM the latest message is usually the partner's
    let partner_member: Option<RoomMember> = match partner.as_deref().map(parse_user_id) {
        Some(Ok(id)) => room.get_member_no_sync(id).await.ok().flatten(),
        _ => None,
    };
    if let Some(partner) = &partner {
        if let Some(member) = &partner_member {
            // Alone with one other person the user ID adds nothing, even when both share a name
            extras.dm_user_name = Some(member.name().to_owned());
            extras.dm_user_avatar = member.avatar_url().map(ToString::to_string);
        } else {
            let info = room.clone_info();
            if let Some(hero) = info.heroes().iter().find(|h| h.user_id.as_str() == partner) {
                extras.dm_user_name = hero.display_name.clone();
                extras.dm_user_avatar = hero.avatar_url.as_ref().map(ToString::to_string);
            }
        }
    }
    extras.dm_user_id = partner;
    let threads = if room.state() == RoomState::Joined {
        scan_threads(room, client.server_threads.missed(room.room_id()), false).await
    } else {
        Vec::new()
    };
    extras.unread = unread_counts(room, &threads).await;
    extras.unread_threads = threads
        .iter()
        .filter(|thread| thread.involves_user())
        .count() as u64;
    extras.last_message = last_message(room, partner_member.as_ref()).await;
    extras.created_at = room_created_at(room).await;
    extras.call = crate::calls::room_call_state(room).await;
    extras.archived_at = archived_at(client, room).await;
    if let Ok((cache, _handles)) = event_cache_of(room).await {
        let is_direct = !room.direct_targets().is_empty();
        extras.last_activity = cache
            .rfind_map_event_in_memory_by(|event| {
                let value = event.raw().deserialize_as_unchecked::<Value>().ok()?;
                is_activity(&value, is_direct)
                    .then(|| event.timestamp())
                    .flatten()
            })
            .await
            .ok()
            .flatten()
            .map(|ts| u64::from(ts.0));
        extras.latest_event_ts = cache
            .rfind_map_event_in_memory_by(|event| {
                event
                    .raw()
                    .get_field::<u64>("origin_server_ts")
                    .ok()
                    .flatten()
            })
            .await
            .ok()
            .flatten();
    }
    extras
}

/// Whether an event moves its room up a list sorted by activity: something was said or someone
/// called, not a reaction, an edit or a change to the room
fn is_activity(event: &Value, is_direct: bool) -> bool {
    if event.get("state_key").is_some() {
        return is_live_location(event)
            && event.pointer("/content/live").and_then(Value::as_bool) == Some(true);
    }
    let Some(event_type) = str_at(event, "/type") else {
        return false;
    };
    let content = event.get("content").unwrap_or(&Value::Null);
    if matches!(
        str_at(content, "/m.relates_to/rel_type"),
        Some("m.replace" | "m.annotation")
    ) {
        return false;
    }
    let redacted = event.pointer("/unsigned/redacted_because").is_some();
    match event_type {
        "m.room.message" if redacted => true,
        "m.room.message" => match str_at(content, "/msgtype") {
            Some("m.key.verification.request") | None => false,
            Some(
                "m.text" | "m.emote" | "m.notice" | "m.image" | "m.video" | "m.audio" | "m.file"
                | "m.location",
            ) => true,
            Some(gallery) if crate::content::GALLERY_MSGTYPES.contains(&gallery) => true,
            Some(_) => str_at(content, "/body").is_some_and(|b| !b.trim().is_empty()),
        },
        "m.sticker"
        | "m.poll.start"
        | "org.matrix.msc3381.poll.start"
        | "m.room.encrypted"
        | "m.rtc.notification"
        | "org.matrix.msc4075.rtc.notification"
        | "m.call.notify"
        | "org.matrix.msc4075.call.notify" => true,
        "m.call.invite" => is_direct,
        _ => false,
    }
}

/// The start or the end of a live location, which are state events
fn is_live_location(event: &Value) -> bool {
    str_at(event, "/type").is_some_and(|t| BEACON_INFO_TYPES.contains(&t))
}

fn latest_event_activity(room: &Room, is_direct: bool) -> Option<u64> {
    use matrix_sdk::latest_events::LatestEventValue;
    let latest = room.latest_event();
    let event = match &latest {
        LatestEventValue::None => return None,
        LatestEventValue::RemoteInvite { .. } => None,
        LatestEventValue::Remote(event) => event.raw().deserialize_as_unchecked::<Value>().ok(),
        LatestEventValue::LocalIsSending(local)
        | LatestEventValue::LocalCannotBeSent(local)
        | LatestEventValue::LocalHasBeenSent { value: local, .. } => {
            let (content, event_type) = local.content.raw();
            Some(serde_json::json!({
                "type": event_type,
                "content": content.deserialize_as_unchecked::<Value>().ok()?,
            }))
        }
    };
    if event.is_some_and(|event| !is_activity(&event, is_direct)) {
        return None;
    }
    latest.timestamp().map(|ts| u64::from(ts.0))
}

/// What a feed row shows of its room, read from local state only (no request): the cached name,
/// and for a DM the partner's name and picture from their membership or the room's heroes.
#[derive(Clone)]
struct RoomFeedInfo {
    name: Option<String>,
    avatar_url: Option<String>,
    is_direct: bool,
    dm_user_id: Option<String>,
    dm_user_name: Option<String>,
    dm_user_avatar_url: Option<String>,
}

/// The room's name as cached, without the SDK's placeholders and without computing one (the read
/// that could touch membership): `None` until a name has been synced.
fn cached_room_name(room: &Room) -> Option<String> {
    real_name(room, room.cached_display_name()?)
}

async fn room_feed_info(room: &Room) -> RoomFeedInfo {
    let dm_user_id = room
        .direct_targets()
        .into_iter()
        .next()
        .map(|target| target.to_string());
    let (mut dm_user_name, mut dm_user_avatar_url) = (None, None);
    if let Some(id) = dm_user_id.as_deref().and_then(|id| parse_user_id(id).ok()) {
        if let Ok(Some(member)) = room.get_member_no_sync(id).await {
            dm_user_name = Some(member.name().to_owned());
            dm_user_avatar_url = member.avatar_url().map(ToString::to_string);
        }
    }
    if dm_user_name.is_none() || dm_user_avatar_url.is_none() {
        if let Some(hero) = room
            .clone_info()
            .heroes()
            .iter()
            .find(|hero| Some(hero.user_id.as_str()) == dm_user_id.as_deref())
        {
            if dm_user_name.is_none() {
                dm_user_name = hero.display_name.clone();
            }
            if dm_user_avatar_url.is_none() {
                dm_user_avatar_url = hero.avatar_url.as_ref().map(ToString::to_string);
            }
        }
    }
    let is_direct = dm_user_id.is_some();
    let name = if is_direct {
        dm_user_name.clone().or_else(|| cached_room_name(room))
    } else {
        cached_room_name(room)
    };
    RoomFeedInfo {
        name,
        avatar_url: explicit_avatar_url(room)
            .await
            .or_else(|| dm_avatar(room).map(|url| url.to_string())),
        is_direct,
        dm_user_id,
        dm_user_name,
        dm_user_avatar_url,
    }
}

/// A sender's name and picture from their loaded membership, read from the store (no sync).
async fn feed_member_info(room: &Room, sender_id: &str) -> (Option<String>, Option<String>) {
    match parse_user_id(sender_id) {
        Ok(id) => match room.get_member_no_sync(id).await.ok().flatten() {
            Some(member) => (
                Some(member_name(&member)),
                member.avatar_url().map(ToString::to_string),
            ),
            None => (None, None),
        },
        Err(_) => (None, None),
    }
}

impl MudrixClient {
    /// The unread messages in a room that mention the user, in the main timeline and in its
    /// threads, newest first (from the loaded events). Scanned over the same window the room
    /// list's badge count uses (`MAX_SCANNED_EVENTS`, in [`unread_counts`]), so the inbox can
    /// show every mention the badge counts there; `limit` only trims the merged list.
    pub async fn unread_mentions(&self, room_id: &str, limit: u32) -> Result<Vec<UnreadMention>> {
        let room = self.room(room_id)?;
        let Some(scan) = scan_unread(&room, MAX_SCANNED_EVENTS, false).await else {
            return Ok(Vec::new());
        };
        let threads = scan_threads(&room, self.server_threads.missed(room.room_id()), false).await;
        let found = merge_mention_events(scan.mentions, &threads, limit as usize);
        let mut mentions = Vec::with_capacity(found.len());
        for (event, timestamp) in found {
            let thread_root = (str_at(&event, "/content/m.relates_to/rel_type")
                == Some("m.thread"))
            .then(|| str_at(&event, "/content/m.relates_to/event_id").map(str::to_owned))
            .flatten();
            let sender = str_at(&event, "/sender").unwrap_or_default().to_owned();
            let sender_name = match parse_user_id(&sender) {
                Ok(id) => room
                    .get_member_no_sync(id)
                    .await
                    .ok()
                    .flatten()
                    .map(|m| member_name(&m)),
                Err(_) => None,
            };
            mentions.push(UnreadMention {
                event_id: str_at(&event, "/event_id").unwrap_or_default().to_owned(),
                thread_root,
                sender,
                sender_name,
                persona: crate::persona::persona_in(event.get("content")),
                timestamp,
            });
        }
        Ok(mentions)
    }

    /// Everything waiting unread across the joined rooms, newest first, at most `limit` rows
    /// (`MAX_UNREAD_FEED_ITEMS` at most): mentions (the push-rule test the counts use, so
    /// keyword and reply highlights included), unread replies in threads the user takes part
    /// in, and unread DMs. One event is one row even when it qualifies twice, and a muted DM
    /// contributes only its mentions. Spaces, invites and the old half of an upgraded room
    /// stay out, as they do from the mention list.
    ///
    /// From the same loaded-event scans as the counts (`scan_unread`, `scan_threads`):
    /// nothing is fetched per room, no timeline is restored and nothing is decrypted here, so
    /// an event that isn't loaded yet, a keyword inside a message that can't be decrypted, and
    /// a followed thread whose root isn't loaded are simply absent rather than fetched.
    /// Validated friendship rooms are skipped: they are hidden rooms, not unread mail.
    pub async fn unread_feed(&self, limit: u32) -> Result<Vec<UnreadFeedItem>> {
        let limit = (limit as usize).min(MAX_UNREAD_FEED_ITEMS);
        if limit == 0 {
            return Ok(Vec::new());
        }
        // Validated friendship rooms are hidden rooms, not unread mail: compute the set
        // once and keep them out of the scan entirely.
        let validated_friendships = self.validated_friendship_room_ids().await;
        let rooms: Vec<Room> = self
            .sdk()
            .rooms()
            .into_iter()
            .filter(|room| {
                room.state() == RoomState::Joined
                    && !room.is_space()
                    && !room.is_tombstoned()
                    && !validated_friendships.contains(room.room_id().as_str())
            })
            .collect();
        let server_threads = self.server_threads.clone();
        type RoomScan = (Room, Option<UnreadScan>, Vec<ThreadScan>, bool, bool);
        let scanned: Vec<RoomScan> = stream::iter(rooms)
            .map(|room| {
                let server_threads = server_threads.clone();
                async move {
                    let is_direct = !room.direct_targets().is_empty();
                    let muted = is_muted(&room);
                    // A muted DM surfaces only mentions, which the scan collects either way.
                    let main = scan_unread(&room, MAX_SCANNED_EVENTS, is_direct && !muted).await;
                    let threads =
                        scan_threads(&room, server_threads.missed(room.room_id()), true).await;
                    (room, main, threads, is_direct, muted)
                }
            })
            .buffer_unordered(8)
            .collect()
            .await;
        let mut room_by_id: HashMap<String, Room> = HashMap::new();
        let mut candidates = Vec::new();
        for (room, main, threads, is_direct, muted) in scanned {
            let room_id = room.room_id().to_string();
            candidates.extend(feed_candidates_for_room(
                &room_id,
                is_direct,
                muted,
                main.as_ref(),
                &threads,
            ));
            room_by_id.insert(room_id, room);
        }
        let feed = build_unread_feed(candidates, limit as u32);
        // Names and pictures only for the rows that survive, once per room and sender; every
        // read is local state, so a miss leaves the field empty instead of failing the feed.
        let mut room_infos: HashMap<String, RoomFeedInfo> = HashMap::new();
        let mut senders: HashMap<(String, String), (Option<String>, Option<String>)> =
            HashMap::new();
        let mut items = Vec::with_capacity(feed.len());
        for candidate in feed {
            let Some(room) = room_by_id.get(&candidate.room_id).cloned() else {
                continue;
            };
            let info = match room_infos.get(&candidate.room_id) {
                Some(info) => info.clone(),
                None => {
                    let info = room_feed_info(&room).await;
                    room_infos.insert(candidate.room_id.clone(), info.clone());
                    info
                }
            };
            let sender_id = str_at(&candidate.event, "/sender")
                .unwrap_or_default()
                .to_owned();
            let key = (candidate.room_id.clone(), sender_id.clone());
            let (found_name, member_avatar) = match senders.get(&key) {
                Some(found) => found.clone(),
                None => {
                    let found = feed_member_info(&room, &sender_id).await;
                    senders.insert(key, found.clone());
                    found
                }
            };
            let persona = crate::persona::persona_in(candidate.event.get("content"));
            let sender_name = persona
                .as_ref()
                .and_then(|persona| persona.display_name.clone())
                .or(found_name);
            let sender_avatar_url = match &persona {
                Some(persona) if persona.clears_avatar => None,
                Some(persona) => persona.avatar_url.clone().or(member_avatar),
                None => member_avatar,
            };
            let (preview_kind, body) = feed_preview_of_event(&candidate.event);
            items.push(UnreadFeedItem {
                kind: feed_kind(&candidate),
                event_id: candidate.event_id,
                room_id: candidate.room_id,
                room_name: info.name,
                room_avatar_url: info.avatar_url,
                is_direct: info.is_direct,
                dm_user_id: info.dm_user_id,
                dm_user_name: info.dm_user_name,
                dm_user_avatar_url: info.dm_user_avatar_url,
                thread_root: candidate.thread_root,
                sender_id,
                sender_name,
                sender_avatar_url,
                persona,
                timestamp: candidate.timestamp,
                body,
                preview_kind,
            });
        }
        Ok(items)
    }
}

impl MudrixClient {
    /// Every thread in the room with unread replies, and how many of them mention the user
    pub async fn thread_unreads(&self, room_id: &str) -> Result<Vec<ThreadUnread>> {
        let room = self.room(room_id)?;
        if room.state() != RoomState::Joined {
            return Ok(Vec::new());
        }
        Ok(
            scan_threads(&room, self.server_threads.missed(room.room_id()), false)
                .await
                .into_iter()
                .map(|thread| ThreadUnread {
                    mentions: thread.mentions(),
                    root_event_id: thread.root,
                    unread: thread.unread,
                })
                .collect(),
        )
    }
}

impl MudrixClient {
    /// Calls `on_update` with every room's account data of one type (`[roomId, content]`
    /// pairs) now and whenever one of them changes, e.g. the favourite tag orders in `m.tag`.
    pub async fn watch_room_account_data(
        &self,
        event_type: &str,
        mut on_update: impl FnMut(Vec<(String, Value)>),
    ) {
        use matrix_sdk::ruma::events::{AnyRoomAccountDataEvent, RoomAccountDataEventType};
        let (sender, mut receiver) = futures_channel::mpsc::unbounded::<(String, Value)>();
        let wanted = event_type.to_owned();
        let handle =
            self.sdk()
                .add_event_handler(move |raw: Raw<AnyRoomAccountDataEvent>, room: Room| {
                    let sender = sender.clone();
                    let wanted = wanted.clone();
                    async move {
                        let Ok(event) = raw.deserialize_as_unchecked::<Value>() else {
                            return;
                        };
                        if str_at(&event, "/type") != Some(wanted.as_str()) {
                            return;
                        }
                        let content = event.get("content").cloned().unwrap_or(Value::Null);
                        let _ = sender.unbounded_send((room.room_id().to_string(), content));
                    }
                });
        let _guard = self.sdk().event_handler_drop_guard(handle);
        let kind = RoomAccountDataEventType::from(event_type);
        let mut contents = std::collections::BTreeMap::new();
        for room in self.sdk().rooms() {
            let Ok(Some(raw)) = room.account_data(kind.clone()).await else {
                continue;
            };
            if let Some(content) = raw
                .deserialize_as_unchecked::<Value>()
                .ok()
                .and_then(|event| event.get("content").cloned())
            {
                contents.insert(room.room_id().to_string(), content);
            }
        }
        on_update(contents.clone().into_iter().collect());
        while let Some(first) = receiver.next().await {
            let mut changed = vec![first];
            while let Ok(next) = receiver.try_recv() {
                changed.push(next);
            }
            for (room_id, content) in changed {
                contents.insert(room_id, content);
            }
            on_update(contents.clone().into_iter().collect());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::is_activity;
    use serde_json::json;
    use serde_json::Value;

    use super::{
        accept_dm_partner, avatar_of_event, build_unread_feed, confirmed_left,
        feed_candidates_for_room, feed_kind, feed_preview_of_event, invite_dm_partner, is_mention,
        is_thread_reply, merge_mention_events, pending_created_dm_usable, pick_room_avatar,
        preview_of_content, preview_of_event, preview_text, replacement_content,
        strip_reply_fallback, thread_root_of, unread_counts_from, without_reply_quote, DmOpenState,
        FeedCandidate, LastMessageKind, OwnedRoomId, ThreadScan, UnreadCounts, UnreadFeedKind,
        UnreadScan, MAX_UNREAD_FEED_ITEMS,
    };

    /// Messages, notifications and mentions, in that order
    fn counts(messages: u64, notifications: u64, mentions: u64) -> UnreadCounts {
        UnreadCounts {
            messages,
            notifications,
            mentions,
        }
    }

    #[test]
    fn activity_counts_conversation_events_only() {
        let event = |event_type: &str, content: Value| serde_json::json!({ "type": event_type, "sender": "@a:x", "content": content });
        let message = |content: Value| event("m.room.message", content);
        let counts = |e: &Value| is_activity(e, false);
        for msgtype in [
            "m.text",
            "m.emote",
            "m.notice",
            "m.image",
            "m.video",
            "m.audio",
            "m.file",
            "m.location",
            "m.gallery",
            "dm.filament.gallery",
        ] {
            assert!(counts(&message(
                serde_json::json!({ "msgtype": msgtype, "body": "" })
            )));
        }
        assert!(counts(&message(
            serde_json::json!({ "msgtype": "org.example.custom", "body": "hi" })
        )));
        assert!(!counts(&message(
            serde_json::json!({ "msgtype": "org.example.custom", "body": " " })
        )));
        assert!(!counts(&message(
            serde_json::json!({ "msgtype": "m.key.verification.request", "body": "verify" })
        )));
        assert!(!counts(&message(serde_json::json!({
            "msgtype": "m.text",
            "body": "* fixed",
            "m.relates_to": { "rel_type": "m.replace", "event_id": "$e" },
        }))));
        assert!(counts(&message(serde_json::json!({
            "msgtype": "m.text",
            "body": "in a thread",
            "m.relates_to": { "rel_type": "m.thread", "event_id": "$e" },
        }))));
        let mut redacted = message(serde_json::json!({}));
        redacted["unsigned"] = serde_json::json!({ "redacted_because": {} });
        assert!(counts(&redacted));

        for counted in [
            "m.sticker",
            "m.poll.start",
            "org.matrix.msc3381.poll.start",
            "m.room.encrypted",
            "m.rtc.notification",
            "org.matrix.msc4075.rtc.notification",
            "m.call.notify",
            "org.matrix.msc4075.call.notify",
        ] {
            assert!(counts(&event(counted, serde_json::json!({}))), "{counted}");
        }
        assert!(!counts(&event(
            "m.room.encrypted",
            serde_json::json!({ "m.relates_to": { "rel_type": "m.replace", "event_id": "$e" } }),
        )));

        for ignored in [
            "m.reaction",
            "m.room.redaction",
            "m.poll.response",
            "org.matrix.msc3381.poll.response",
            "m.poll.end",
            "org.matrix.msc3381.poll.end",
            "m.call.hangup",
            "org.example.unknown",
        ] {
            assert!(!counts(&event(ignored, serde_json::json!({}))), "{ignored}");
        }
        let mut live = event(
            "org.matrix.msc3672.beacon_info",
            serde_json::json!({ "live": true }),
        );
        live["state_key"] = "@a:x".into();
        assert!(counts(&live));
        live["content"]["live"] = false.into();
        assert!(!counts(&live));

        for state in [
            "m.room.member",
            "m.room.name",
            "m.room.topic",
            "m.call.member",
            "org.matrix.msc3401.call.member",
            "im.vector.modular.widgets",
            "m.space.child",
        ] {
            let mut e = event(
                state,
                serde_json::json!({ "membership": "join", "displayname": "New" }),
            );
            e["state_key"] = Value::String("@a:x".into());
            assert!(!counts(&e), "{state}");
        }

        let invite = event("m.call.invite", serde_json::json!({ "call_id": "c" }));
        assert!(is_activity(&invite, true));
        assert!(!is_activity(&invite, false));
    }

    #[test]
    fn a_loaded_read_marker_decides_the_unread_counts() {
        assert_eq!(
            unread_counts_from(true, counts(4, 3, 1), counts(12, 9, 4)),
            counts(4, 3, 1)
        );
        // A mention that was read is gone, even while the SDK still counts it
        assert_eq!(
            unread_counts_from(true, counts(3, 3, 0), counts(3, 3, 1)),
            counts(3, 3, 0)
        );
        // A receipt on a thread reply (the newest message when the room was marked read): the SDK
        // can't place it and keeps counting, the scan finds it and nothing is unread
        assert_eq!(
            unread_counts_from(true, counts(0, 0, 0), counts(5, 2, 0)),
            counts(0, 0, 0)
        );
    }

    #[test]
    fn without_the_read_marker_the_sdk_counts_stand_in() {
        assert_eq!(
            unread_counts_from(false, counts(0, 0, 0), counts(5, 3, 1)),
            counts(5, 3, 1)
        );
        // Mentions the scan did find are kept, and never fewer than the SDK's
        let mentions = |scanned, sdk| {
            unread_counts_from(false, counts(1, 1, scanned), counts(3, 3, sdk)).mentions
        };
        assert_eq!(mentions(2, 1), 2);
        assert_eq!(mentions(0, 2), 2);
        // No mention found: no mention
        assert_eq!(mentions(0, 0), 0);
    }

    #[test]
    fn a_thread_reply_is_not_a_reply_to_the_room() {
        let thread = json!({
            "content": { "m.relates_to": { "rel_type": "m.thread", "event_id": "$root" } }
        });
        let reply = json!({
            "content": { "m.relates_to": { "m.in_reply_to": { "event_id": "$other" } } }
        });
        assert!(is_thread_reply(&thread));
        assert!(!is_thread_reply(&reply));
        assert!(!is_thread_reply(&json!({ "content": { "body": "plain" } })));
    }

    #[test]
    fn a_preview_shows_formatted_text_not_its_markdown() {
        let preview = preview_of_content(
            "m.room.message",
            &json!({
                "msgtype": "m.text",
                "body": "# News\n**bold**",
                "format": "org.matrix.custom.html",
                "formatted_body": "<h1>News</h1>\n<p><strong>bold</strong></p>",
            }),
        );
        assert_eq!(
            preview,
            Some((LastMessageKind::Text, "News bold".to_owned()))
        );
    }

    #[test]
    fn a_preview_is_one_line_of_collapsed_text() {
        assert_eq!(preview_text("hello\n\n  world\t!", false), "hello world !");
        assert_eq!(preview_text("  padded  ", false), "padded");
        assert_eq!(preview_text("", false), "");
        assert_eq!(preview_text("a\u{0}b", false), "ab");
    }

    #[test]
    fn a_reply_shows_what_was_said_not_the_quote() {
        let reply = "> <@alice:example.org> the original\n> message\n\nmy answer";
        assert_eq!(strip_reply_fallback(reply), "my answer");
        assert_eq!(preview_text(reply, true), "my answer");
        // Not a reply relation: the quote is the message
        assert_eq!(
            preview_text(reply, false),
            "> <@alice:example.org> the original > message my answer"
        );
        // The same body once the fallback is stripped by hand
        assert_eq!(preview_text("my answer", true), "my answer");
    }

    #[test]
    fn a_notification_leaves_out_the_quote_before_a_reply() {
        let reply = json!({ "m.relates_to": { "m.in_reply_to": { "event_id": "$original" } } });
        let quoted = "> <@alice:example.org> the original\n> message\n\nmy answer";
        assert_eq!(without_reply_quote(&reply, quoted), "my answer");
        let action = "> * <@alice:example.org> waves\n\nmy answer";
        assert_eq!(without_reply_quote(&reply, action), "my answer");
        // Not a reply, or a quote typed by hand: it is part of the message
        assert_eq!(without_reply_quote(&json!({}), quoted), quoted);
        let typed = "> a quote\n\nmy answer";
        assert_eq!(without_reply_quote(&reply, typed), typed);
        // Nothing but the quote: better than an empty notification
        let only = "> <@alice:example.org> quoted only";
        assert_eq!(without_reply_quote(&reply, only), only);
    }

    #[test]
    fn a_reply_without_text_has_no_body() {
        assert_eq!(preview_text("> <@alice:example.org> quoted only", true), "");
        assert_eq!(preview_text("> quoted\n\n", true), "");
    }

    #[test]
    fn a_long_body_is_cut_with_an_ellipsis() {
        let long = "a".repeat(300);
        let preview = preview_text(&long, false);
        assert_eq!(preview.chars().count(), 140);
        assert!(preview.ends_with('…'));
        assert_eq!(preview.trim_end_matches('…'), "a".repeat(139));
        // Exactly at the limit: nothing is cut
        let exact = "b".repeat(140);
        assert_eq!(preview_text(&exact, false), exact);
        // Trailing whitespace doesn't make exactly-at-the-limit text look cut
        let padded = format!("{exact}  \n");
        assert_eq!(preview_text(&padded, false), exact);
        // Only text past the limit is built, and it's cut at 140 characters
        let unicode = "é".repeat(500);
        assert_eq!(preview_text(&unicode, false).chars().count(), 140);
    }

    #[test]
    fn message_kinds_come_from_the_msgtype() {
        let kind = |msgtype: &str| {
            preview_of_content(
                "m.room.message",
                &json!({ "msgtype": msgtype, "body": "x" }),
            )
            .map(|(kind, _)| kind)
        };
        assert_eq!(kind("m.text"), Some(LastMessageKind::Text));
        assert_eq!(kind("m.notice"), Some(LastMessageKind::Text));
        assert_eq!(kind("m.emote"), Some(LastMessageKind::Text));
        assert_eq!(kind("m.image"), Some(LastMessageKind::Image));
        assert_eq!(kind("m.video"), Some(LastMessageKind::Video));
        assert_eq!(kind("m.audio"), Some(LastMessageKind::Audio));
        assert_eq!(kind("m.file"), Some(LastMessageKind::File));
        assert_eq!(kind("m.location"), Some(LastMessageKind::Other));
        assert_eq!(
            preview_of_content("org.matrix.msc3672.beacon_info", &json!({ "live": true })),
            Some((LastMessageKind::LiveLocation, String::new()))
        );
        assert_eq!(
            preview_of_content("m.sticker", &json!({ "body": "a cat" })),
            Some((LastMessageKind::Sticker, String::new()))
        );
        assert_eq!(
            preview_of_content("org.matrix.msc3381.poll.start", &json!({})),
            Some((LastMessageKind::Poll, String::new()))
        );
        assert_eq!(
            preview_of_content("m.call.invite", &json!({})),
            Some((LastMessageKind::Call, String::new()))
        );
        // Stable and unstable (MSC4075) call notifications — plus both
        // `call.notify` spellings, matching what activity counts — preview as calls.
        for call_type in [
            "m.rtc.notification",
            "org.matrix.msc4075.rtc.notification",
            "m.call.notify",
            "org.matrix.msc4075.call.notify",
        ] {
            assert_eq!(
                preview_of_content(call_type, &json!({})),
                Some((LastMessageKind::Call, String::new())),
                "{call_type}"
            );
        }
        // A gallery reads as its caption, or as a picture without one
        for msgtype in crate::content::GALLERY_MSGTYPES {
            let gallery = |body: &str| {
                preview_of_content(
                    "m.room.message",
                    &json!({ "msgtype": msgtype, "body": body, "itemtypes": [] }),
                )
            };
            assert_eq!(
                gallery("Trip"),
                Some((LastMessageKind::Text, "Trip".to_owned()))
            );
            assert_eq!(gallery(""), Some((LastMessageKind::Image, String::new())));
        }
        // A reaction or a redaction never becomes a preview
        assert_eq!(preview_of_content("m.reaction", &json!({})), None);
    }

    #[test]
    fn only_text_messages_have_a_body() {
        assert_eq!(
            preview_of_content(
                "m.room.message",
                &json!({ "msgtype": "m.image", "body": "photo.jpg" })
            ),
            Some((LastMessageKind::Image, String::new()))
        );
        assert_eq!(
            preview_of_content(
                "m.room.message",
                &json!({ "msgtype": "m.text", "body": "hi there" })
            ),
            Some((LastMessageKind::Text, "hi there".to_owned()))
        );
        // A text reply is previewed through its fallback rule
        assert_eq!(
            preview_of_content(
                "m.room.message",
                &json!({
                    "msgtype": "m.text",
                    "body": "> <@a:x> old\n\nnew",
                    "m.relates_to": { "m.in_reply_to": { "event_id": "$old" } },
                })
            ),
            Some((LastMessageKind::Text, "new".to_owned()))
        );
    }

    // The event the row previews, and an edit of it: the edit's body is only the fallback.
    fn message_and_edit(new_text: &str) -> (serde_json::Value, serde_json::Value) {
        let message = json!({
            "type": "m.room.message",
            "event_id": "$message",
            "sender": "@alice:example.org",
            "content": { "msgtype": "m.text", "body": "old text" },
        });
        let edit = json!({
            "type": "m.room.message",
            "event_id": "$edit",
            "sender": "@alice:example.org",
            "content": {
                "msgtype": "m.text",
                "body": format!("* {new_text}"),
                "m.new_content": { "msgtype": "m.text", "body": new_text },
                "m.relates_to": { "rel_type": "m.replace", "event_id": "$message" },
            },
        });
        (message, edit)
    }

    #[test]
    fn an_edited_message_is_previewed_with_its_new_text() {
        let (message, edit) = message_and_edit("new text");
        assert_eq!(
            preview_of_event(&message, replacement_content(&edit)),
            Some((LastMessageKind::Text, "new text".to_owned()))
        );
        // The SDK can hand the edit itself as the latest event: it still shows the new text
        assert_eq!(
            preview_of_event(&edit, replacement_content(&edit)),
            Some((LastMessageKind::Text, "new text".to_owned()))
        );
    }

    #[test]
    fn an_edit_without_its_target_leaves_the_previous_preview() {
        let (message, _) = message_and_edit("new text");
        assert_eq!(replacement_content(&message), None);
        // No edit of the previewed message was found, so only its own content shows
        assert_eq!(
            preview_of_event(&message, None),
            Some((LastMessageKind::Text, "old text".to_owned()))
        );
    }

    #[test]
    fn an_edit_without_text_does_not_blank_the_preview() {
        let (message, edit) = message_and_edit("");
        assert_eq!(
            preview_of_event(&message, replacement_content(&edit)),
            Some((LastMessageKind::Text, "old text".to_owned()))
        );
    }

    #[test]
    fn mentions_count_in_threads_but_not_in_edits() {
        let own = "@me:x";
        let mine = |id: &str| id == "$mine";
        let event = |content: Value| json!({ "type": "m.room.message", "content": content });
        let pill = json!({ "body": "hi", "m.mentions": { "user_ids": [own] } });
        assert!(is_mention(&event(pill), &[], own, &mine));
        let in_thread = json!({ "body": "hi", "m.mentions": { "user_ids": [own] },
            "m.relates_to": { "rel_type": "m.thread", "event_id": "$root" } });
        assert!(is_mention(&event(in_thread), &[], own, &mine));
        let reply =
            json!({ "body": "hi", "m.relates_to": { "m.in_reply_to": { "event_id": "$mine" } } });
        assert!(is_mention(&event(reply), &[], own, &mine));
        // A thread reply falls back to replying to the latest message; that isn't a reply to it
        let fallback = json!({ "body": "hi", "m.relates_to": { "rel_type": "m.thread",
            "event_id": "$root", "is_falling_back": true, "m.in_reply_to": { "event_id": "$mine" } } });
        assert!(!is_mention(&event(fallback), &[], own, &mine));
        let edit = json!({ "body": "hi", "m.mentions": { "user_ids": [own] },
            "m.relates_to": { "rel_type": "m.replace", "event_id": "$x" } });
        assert!(!is_mention(&event(edit), &[], own, &mine));
        let plain = json!({ "body": "hi" });
        assert!(!is_mention(&event(plain), &[], own, &mine));
    }

    fn feed_event(id: &str, sender: &str, timestamp: u64, content: Value) -> Value {
        json!({
            "type": "m.room.message",
            "event_id": id,
            "sender": sender,
            "origin_server_ts": timestamp,
            "content": content,
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn candidate(
        room_id: &str,
        event_id: &str,
        timestamp: u64,
        thread_root: Option<&str>,
        mention: bool,
        thread_reply: bool,
        direct_message: bool,
        muted_direct: bool,
    ) -> FeedCandidate {
        FeedCandidate {
            room_id: room_id.to_owned(),
            event_id: event_id.to_owned(),
            timestamp,
            thread_root: thread_root.map(str::to_owned),
            mention,
            thread_reply,
            direct_message,
            muted_direct,
            event: feed_event(event_id, "@a:x", timestamp, json!({ "body": "hi" })),
        }
    }

    #[test]
    fn feed_is_newest_first_with_room_and_event_tie_breaks() {
        // Same timestamp: room ID, then event ID decides, never the order candidates arrived in
        let feed = build_unread_feed(
            vec![
                candidate("!b:x", "$2", 10, None, true, false, false, false),
                candidate("!a:x", "$9", 10, None, true, false, false, false),
                candidate("!a:x", "$1", 10, None, true, false, false, false),
                candidate("!c:x", "$1", 20, None, true, false, false, false),
            ],
            10,
        );
        let order: Vec<(&str, &str)> = feed
            .iter()
            .map(|c| (c.room_id.as_str(), c.event_id.as_str()))
            .collect();
        assert_eq!(
            order,
            vec![
                ("!c:x", "$1"),
                ("!a:x", "$1"),
                ("!a:x", "$9"),
                ("!b:x", "$2")
            ]
        );
        // A zero limit asks for nothing, and a limit past the cap is cut at the cap
        assert!(build_unread_feed(
            vec![candidate("!a:x", "$1", 1, None, true, false, false, false)],
            0,
        )
        .is_empty());
        let many: Vec<FeedCandidate> = (0..MAX_UNREAD_FEED_ITEMS as u64 + 5)
            .map(|i| candidate("!a:x", &format!("${i}"), i, None, true, false, false, false))
            .collect();
        let feed = build_unread_feed(many, u32::MAX);
        assert_eq!(feed.len(), MAX_UNREAD_FEED_ITEMS);
        assert_eq!(feed[0].timestamp, MAX_UNREAD_FEED_ITEMS as u64 + 4);
    }

    #[test]
    fn one_event_is_one_row_mention_first() {
        let feed = build_unread_feed(
            vec![
                candidate("!dm:x", "$m", 5, None, false, false, true, false),
                candidate("!dm:x", "$m", 5, Some("$root"), false, true, true, false),
                candidate("!dm:x", "$m", 5, None, true, false, true, false),
                candidate("!dm:x", "$t", 4, Some("$root"), false, true, true, false),
                candidate("!dm:x", "$d", 3, None, false, false, true, false),
            ],
            10,
        );
        assert_eq!(feed.len(), 3);
        assert_eq!(feed_kind(&feed[0]), UnreadFeedKind::Mention);
        assert_eq!(feed[0].thread_root.as_deref(), Some("$root"));
        assert_eq!(feed_kind(&feed[1]), UnreadFeedKind::ThreadReply);
        assert_eq!(feed_kind(&feed[2]), UnreadFeedKind::DirectMessage);
    }

    #[test]
    fn a_muted_dm_shows_only_its_mentions() {
        let feed = build_unread_feed(
            vec![
                candidate("!dm:x", "$plain", 9, None, false, false, true, true),
                candidate("!dm:x", "$thread", 8, Some("$r"), false, true, true, true),
                candidate("!dm:x", "$mention", 7, None, true, false, true, true),
                // A muted room that isn't a DM keeps its participated thread replies
                candidate(
                    "!room:x",
                    "$reply",
                    6,
                    Some("$r"),
                    false,
                    true,
                    false,
                    false,
                ),
            ],
            10,
        );
        let ids: Vec<&str> = feed.iter().map(|c| c.event_id.as_str()).collect();
        assert_eq!(ids, vec!["$mention", "$reply"]);
    }

    #[test]
    fn unqualified_and_id_less_candidates_never_reach_the_feed() {
        let feed = build_unread_feed(
            vec![
                candidate("!a:x", "", 9, None, true, false, false, false),
                candidate("!a:x", "$plain", 8, None, false, false, false, false),
            ],
            10,
        );
        assert!(feed.is_empty());
    }

    #[test]
    fn thread_root_comes_from_the_thread_relation_only() {
        let thread = feed_event(
            "$r1",
            "@a:x",
            1,
            json!({ "body": "hi", "m.relates_to": { "rel_type": "m.thread", "event_id": "$root" } }),
        );
        assert_eq!(thread_root_of(&thread).as_deref(), Some("$root"));
        let reply = feed_event(
            "$r2",
            "@a:x",
            1,
            json!({ "body": "hi", "m.relates_to": { "m.in_reply_to": { "event_id": "$mine" } } }),
        );
        assert_eq!(thread_root_of(&reply), None);
        assert_eq!(
            thread_root_of(&feed_event("$r3", "@a:x", 1, json!({ "body": "hi" }))),
            None
        );
    }

    #[test]
    fn candidates_follow_the_scans_lines() {
        let mention = feed_event("$mention", "@a:x", 30, json!({ "body": "hi @me:x" }));
        let dm_plain = feed_event("$dm", "@a:x", 20, json!({ "body": "hello" }));
        let main = UnreadScan {
            messages: 2,
            count: 2,
            mentions: vec![(mention.clone(), 30)],
            unread: vec![(mention.clone(), 30), (dm_plain.clone(), 20)],
            boundary_found: true,
        };
        let thread_mention = feed_event(
            "$tmention",
            "@a:x",
            40,
            json!({ "body": "hi", "m.relates_to": { "rel_type": "m.thread", "event_id": "$root" } }),
        );
        let thread_plain = feed_event(
            "$treply",
            "@a:x",
            35,
            json!({ "body": "reply", "m.relates_to": { "rel_type": "m.thread", "event_id": "$root" } }),
        );
        let participated = ThreadScan {
            root: "$root".to_owned(),
            unread: 2,
            mention_events: vec![(thread_mention.clone(), 40)],
            unread_events: vec![(thread_plain.clone(), 35), (thread_mention.clone(), 40)],
            notifying: 2,
            participated: true,
        };
        // A thread not taken part in: its plain replies stay out, its mention stays in
        let other_plain = feed_event(
            "$other",
            "@a:x",
            45,
            json!({ "body": "reply", "m.relates_to": { "rel_type": "m.thread", "event_id": "$otherroot" } }),
        );
        let other_mention = feed_event(
            "$omention",
            "@a:x",
            44,
            json!({ "body": "hi", "m.relates_to": { "rel_type": "m.thread", "event_id": "$otherroot" } }),
        );
        let not_participated = ThreadScan {
            root: "$otherroot".to_owned(),
            unread: 2,
            mention_events: vec![(other_mention.clone(), 44)],
            unread_events: vec![(other_plain.clone(), 45), (other_mention.clone(), 44)],
            notifying: 1,
            participated: false,
        };
        let candidates = feed_candidates_for_room(
            "!dm:x",
            true,
            false,
            Some(&main),
            &[participated, not_participated],
        );
        let feed = build_unread_feed(candidates, 10);
        let rows: Vec<(&str, UnreadFeedKind, Option<&str>)> = feed
            .iter()
            .map(|c| (c.event_id.as_str(), feed_kind(c), c.thread_root.as_deref()))
            .collect();
        assert_eq!(
            rows,
            vec![
                ("$omention", UnreadFeedKind::Mention, Some("$otherroot")),
                ("$tmention", UnreadFeedKind::Mention, Some("$root")),
                ("$treply", UnreadFeedKind::ThreadReply, Some("$root")),
                ("$mention", UnreadFeedKind::Mention, None),
                ("$dm", UnreadFeedKind::DirectMessage, None),
            ]
        );
        // The same scans in a group room: no DM rows, mentions and participated replies remain
        let group_main = UnreadScan {
            mentions: vec![(mention.clone(), 30)],
            unread: vec![(mention, 30), (dm_plain, 20)],
            ..main
        };
        let feed = build_unread_feed(
            feed_candidates_for_room("!room:x", false, false, Some(&group_main), &[]),
            10,
        );
        assert_eq!(feed.len(), 1);
        assert_eq!(feed_kind(&feed[0]), UnreadFeedKind::Mention);
    }

    #[test]
    fn a_feed_snippet_masks_spoilers_and_strips_reply_quotes() {
        let spoiler = feed_event(
            "$s",
            "@a:x",
            1,
            json!({
                "msgtype": "m.text",
                "body": "hi secretword end",
                "format": "org.matrix.custom.html",
                "formatted_body": "<p>hi <span data-mx-spoiler=\"why\">secretword</span> end</p>",
            }),
        );
        assert_eq!(
            feed_preview_of_event(&spoiler),
            (LastMessageKind::Text, "hi [Spoiler] end".to_owned())
        );
        let reply = feed_event(
            "$r",
            "@a:x",
            1,
            json!({
                "msgtype": "m.text",
                "body": "> <@me:x> the original\n\nmy answer",
                "m.relates_to": { "m.in_reply_to": { "event_id": "$mine" } },
            }),
        );
        assert_eq!(
            feed_preview_of_event(&reply),
            (LastMessageKind::Text, "my answer".to_owned())
        );
        let picture = feed_event(
            "$p",
            "@a:x",
            1,
            json!({ "msgtype": "m.image", "body": "photo.jpg" }),
        );
        assert_eq!(
            feed_preview_of_event(&picture),
            (LastMessageKind::Image, String::new())
        );
    }

    #[test]
    fn an_undecrypted_event_gets_the_empty_placeholder_never_its_ciphertext() {
        let encrypted = json!({
            "type": "m.room.encrypted",
            "event_id": "$e",
            "sender": "@a:x",
            "origin_server_ts": 1,
            "content": { "ciphertext": "SECRET", "session_id": "s" },
        });
        let (kind, body) = feed_preview_of_event(&encrypted);
        assert_eq!(kind, LastMessageKind::Other);
        assert_eq!(body, "");
        assert!(!body.contains("SECRET"));
        // No content at all is the same placeholder, not a panic
        let bare = json!({ "type": "m.room.message", "event_id": "$b", "sender": "@a:x" });
        assert_eq!(
            feed_preview_of_event(&bare),
            (LastMessageKind::Other, String::new())
        );
    }

    #[test]
    fn a_pending_created_dm_is_reusable_only_while_it_stays_a_plain_room() {
        let usable =
            |joined, space, typed, validated, winner, members, user_inactive, own_not_joined| {
                pending_created_dm_usable(
                    joined,
                    space,
                    typed,
                    validated,
                    winner,
                    members,
                    user_inactive,
                    own_not_joined,
                )
            };
        // Just created, member state not synced yet: no known members, and no
        // member record positively says either side is inactive. The in-memory
        // provenance (this client created it for this user) carries it.
        assert!(usable(true, false, false, false, false, 0, false, false));
        assert!(usable(true, false, false, false, false, 2, false, false));
        // A known third member makes it a group, never a DM to return
        assert!(!usable(true, false, false, false, false, 3, false, false));
        // Not joined, a space, a friendship room (typed or validated), or the
        // friendship winner itself
        assert!(!usable(false, false, false, false, false, 2, false, false));
        assert!(!usable(true, true, false, false, false, 2, false, false));
        assert!(!usable(true, false, true, false, false, 2, false, false));
        assert!(!usable(true, false, false, true, false, 2, false, false));
        assert!(!usable(true, false, false, false, true, 2, false, false));
        // Either side positively known to have left, or not joined
        assert!(!usable(true, false, false, false, false, 2, true, false));
        assert!(!usable(true, false, false, false, false, 2, false, true));
    }

    #[test]
    fn created_dms_are_remembered_per_user_and_forgotten_by_room() {
        let state = DmOpenState::default();
        let user = super::parse_user_id("@bob:example.org").unwrap();
        let other = super::parse_user_id("@carol:example.org").unwrap();
        let first: matrix_sdk::ruma::OwnedRoomId = "!first:example.org".try_into().unwrap();
        let second: matrix_sdk::ruma::OwnedRoomId = "!second:example.org".try_into().unwrap();
        assert_eq!(state.created_for(user), None);
        state.remember(user, &first);
        assert_eq!(state.created_for(user), Some(first.clone()));
        assert_eq!(state.created_for(other), None);
        // Forgetting by a different room leaves the entry; by its own drops it
        state.forget(user, &second);
        assert_eq!(state.created_for(user), Some(first.clone()));
        state.forget(user, &first);
        assert_eq!(state.created_for(user), None);
        // A newer creation for the same person replaces the remembered room
        state.remember(user, &first);
        state.remember(user, &second);
        assert_eq!(state.created_for(user), Some(second.clone()));
        // A room turned back into a normal one is dropped whoever it was made for
        state.forget_room(&first);
        assert_eq!(state.created_for(user), Some(second.clone()));
        state.forget_room(&second);
        assert_eq!(state.created_for(user), None);
    }

    #[test]
    fn a_rooms_own_picture_comes_from_its_avatar_event() {
        let url = |event: Value| avatar_of_event(&event);
        assert_eq!(
            url(json!({ "content": { "url": "mxc://example.org/room" } })).as_deref(),
            Some("mxc://example.org/room")
        );
        // Removing a room's picture leaves an event without one
        assert_eq!(url(json!({ "content": {} })), None);
        assert_eq!(url(json!({ "content": { "url": "" } })), None);
    }

    #[test]
    fn a_non_dm_never_borrows_a_members_avatar() {
        // Explicit room art wins everywhere
        assert_eq!(
            pick_room_avatar(Some("mxc://room"), false, Some("mxc://member")),
            Some("mxc://room")
        );
        assert_eq!(
            pick_room_avatar(Some("mxc://room"), true, Some("mxc://member")),
            Some("mxc://room")
        );
        // No room art: a DM shows its partner, a non-DM (two-member room or space) shows none
        assert_eq!(
            pick_room_avatar(None, true, Some("mxc://partner")),
            Some("mxc://partner")
        );
        assert_eq!(pick_room_avatar(None, false, Some("mxc://member")), None);
        assert_eq!(pick_room_avatar(None, true, None), None);
        assert_eq!(pick_room_avatar(None, false, None), None);
    }

    #[test]
    fn a_crafted_is_direct_on_a_friendship_invite_never_makes_a_dm() {
        // The sender crafted `is_direct: true` into a friendship invite: the room is
        // not a DM, and accepting it must leave `m.direct` unchanged (no partner to
        // mark direct), even from a stored record that predates the guard.
        let invite = json!({
            "type": "m.room.member",
            "sender": "@evil:x",
            "state_key": "@me:x",
            "content": { "membership": "invite", "is_direct": true },
        });
        assert_eq!(invite_dm_partner(&invite, true), None);
        assert_eq!(accept_dm_partner(true, Some("@evil:x")), None);
        // A plain (non-friendship) direct invite still counts as a DM from its sender
        assert_eq!(
            invite_dm_partner(&invite, false).as_deref(),
            Some("@evil:x")
        );
        assert_eq!(accept_dm_partner(false, Some("@evil:x")), Some("@evil:x"));
        // No (or malformed) `is_direct`, or no sender: never a DM partner either way
        for content in [
            json!({ "membership": "invite" }),
            json!({ "membership": "invite", "is_direct": false }),
            json!({ "membership": "invite", "is_direct": "yes" }),
        ] {
            let invite = json!({
                "type": "m.room.member",
                "sender": "@evil:x",
                "state_key": "@me:x",
                "content": content,
            });
            assert_eq!(invite_dm_partner(&invite, false), None);
            assert_eq!(invite_dm_partner(&invite, true), None);
        }
        let senderless = json!({
            "type": "m.room.member",
            "state_key": "@me:x",
            "content": { "membership": "invite", "is_direct": true },
        });
        assert_eq!(invite_dm_partner(&senderless, false), None);
        assert_eq!(accept_dm_partner(false, None), None);
    }

    #[test]
    fn only_absence_from_the_joined_rooms_confirms_a_leave() {
        let joined: Vec<OwnedRoomId> = vec!["!a:x".try_into().unwrap()];
        let present: OwnedRoomId = "!a:x".try_into().unwrap();
        let absent: OwnedRoomId = "!gone:x".try_into().unwrap();
        assert!(!confirmed_left(&joined, &present));
        assert!(confirmed_left(&joined, &absent));
        assert!(confirmed_left(&[], &present));
    }

    #[test]
    fn inbox_merge_shows_every_counted_mention_and_threads_with_it() {
        let ev = |ts: u64| (json!({ "origin_server_ts": ts }), ts);
        // More than the old fixed per-room inbox limit of 15
        let main: Vec<_> = (0..20u64).map(ev).collect();
        let thread = ThreadScan {
            root: "$root".into(),
            unread: 2,
            mention_events: vec![ev(100), ev(101)],
            unread_events: Vec::new(),
            notifying: 2,
            participated: true,
        };
        let merged = merge_mention_events(main.clone(), &[thread], 25);
        assert_eq!(merged.len(), 22);
        // Newest first, thread mentions interleaved with the main timeline's
        assert_eq!(merged[0].1, 101);
        assert_eq!(merged[1].1, 100);
        assert_eq!(merged[2].1, 19);
        // A smaller limit trims the merged list, newest kept
        let thread = ThreadScan {
            root: "$root".into(),
            unread: 2,
            mention_events: vec![ev(100), ev(101)],
            unread_events: Vec::new(),
            notifying: 2,
            participated: true,
        };
        let trimmed = merge_mention_events(main, &[thread], 15);
        assert_eq!(trimmed.len(), 15);
        assert_eq!(trimmed[0].1, 101);
        assert_eq!(trimmed[14].1, 7);
    }
}
