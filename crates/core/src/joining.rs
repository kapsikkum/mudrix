use std::{
    collections::{HashMap, HashSet},
    future::IntoFuture,
    sync::{Arc, Mutex},
    time::Duration,
};

use futures_util::{stream, Stream, StreamExt};
use matrix_sdk::{
    config::RequestConfig,
    ruma::{
        api::client::{
            membership::joined_rooms::v3::Request as JoinedRoomsRequest,
            state::get_state_event_for_key::v3::{Request as StateEventRequest, StateEventFormat},
            sync::sync_events::msc4186,
        },
        events::{AnySyncStateEvent, StateEventType},
        serde::Raw,
        uint, OwnedRoomId, RoomId, UserId,
    },
    sleep::sleep,
    Client, Room, RoomState,
};
use matrix_sdk_base::{RawStateEventWithKeys, RoomInfoNotableUpdateReasons};
use matrix_sdk_ui::room_list_service::{self, RoomList, RoomListLoadingState, RoomListService};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tokio::sync::broadcast::error::RecvError;

use crate::{
    rooms::{parse_user_id, RoomSummary},
    Error, MudrixClient, Result,
};

/// Where the rooms joined here are kept in the state store
const STORE_KEY: &[u8] = b"io.github.kapsikkum.mudrix.joined_here";

/// Most invites asked for at once when checking which are still open
const MAX_INVITES: u32 = 1000;

/// The account data with the user's DMs, as room IDs by person
const DIRECT_EVENT: &str = "m.direct";

/// How often a change to the DM list is made again after another device overwrote it
const DIRECT_WRITE_ATTEMPTS: usize = 3;

/// What the invite showed of a room this device joined, for as long as the room has no state
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub(crate) struct JoinedHere {
    name: Option<String>,
    avatar_url: Option<String>,
    dm_user_id: Option<String>,
    dm_user_name: Option<String>,
    dm_user_avatar: Option<String>,
    /// The invite claimed the friendship room type, so the room stays out of the list
    /// while its create event is still missing. Stored before this field existed in
    /// older data parses as `false`.
    #[serde(default)]
    is_friendship: bool,
}

impl JoinedHere {
    pub(crate) fn from_summary(summary: &RoomSummary) -> Self {
        Self {
            name: summary.name.clone(),
            avatar_url: summary.avatar_url.clone(),
            dm_user_id: summary.dm_user_id.clone(),
            dm_user_name: summary.dm_user_name.clone(),
            dm_user_avatar: summary.dm_user_avatar.clone(),
            is_friendship: false,
        }
    }

    pub(crate) fn is_friendship(&self) -> bool {
        self.is_friendship
    }

    pub(crate) fn set_is_friendship(&mut self, is_friendship: bool) {
        self.is_friendship = is_friendship;
    }

    /// Drops any DM partner this record carries: a friendship room is never a DM,
    /// whatever its invite claimed.
    pub(crate) fn clear_dm_user_id(&mut self) {
        self.dm_user_id = None;
    }

    pub(crate) fn dm_user_id(&self) -> Option<&str> {
        self.dm_user_id.as_deref()
    }
}

type Rooms = HashMap<OwnedRoomId, JoinedHere>;

struct JoinedElsewhere {
    room: Room,
    shown_as: RoomState,
    state: Vec<Raw<AnySyncStateEvent>>,
}

/// Rooms whose membership the sync got wrong, with the state they were wrongly shown in
#[derive(Default)]
pub(crate) struct ChangedElsewhere {
    left: Vec<(Room, RoomState)>,
    joined: Vec<JoinedElsewhere>,
}

/// Rooms known to be joined whose `m.room.create` hasn't synced yet. A remote join with partial
/// state can take minutes to deliver it, and the room list mustn't take them for ghost rooms.
///
/// Also holds the live validated-friendship set the room-list filter reads (see
/// `friends::visibility`): it is recomputed in the background, never snapshotted into
/// a filter at build time, so friendships appear and disappear from the list as their
/// validation changes.
#[derive(Clone)]
pub(crate) struct JoinedHereState {
    rooms: Arc<Mutex<Option<Rooms>>>,
    /// Rooms the homeserver confirms this account has left but the SDK still holds as joined
    /// (a leave that answered not found): hidden from the room list for this session
    dropped: Arc<Mutex<HashSet<OwnedRoomId>>>,
    pub(crate) changes: tokio::sync::watch::Sender<u64>,
    validated_friendships: Arc<Mutex<HashSet<OwnedRoomId>>>,
    /// Friendship-typed rooms this account created that a refresh found to be something else
    /// (a third member, an open join rule): the only ones of our own that are listed
    rejected_own_friendships: Arc<Mutex<HashSet<OwnedRoomId>>>,
    friendship_refresh: Arc<Mutex<FriendshipRefresh>>,
}

/// One background validated-set refresh at a time; a request made while one runs is
/// coalesced into a single further pass (`pending`).
#[derive(Default)]
struct FriendshipRefresh {
    inflight: bool,
    pending: bool,
}

impl Default for JoinedHereState {
    fn default() -> Self {
        Self {
            rooms: Default::default(),
            dropped: Default::default(),
            changes: tokio::sync::watch::channel(0).0,
            validated_friendships: Default::default(),
            rejected_own_friendships: Default::default(),
            friendship_refresh: Default::default(),
        }
    }
}

impl JoinedHereState {
    fn bump(&self) {
        self.changes.send_modify(|n| *n += 1);
    }

    /// A filter over the live validated-friendship set: true for rooms that may be
    /// hidden as friendships right now, including rooms validated after the filter
    /// was built and excluding rooms that stopped validating since.
    pub(crate) fn validated_friendship_filter(&self) -> impl Fn(&RoomId) -> bool + Send + Sync {
        let validated = self.validated_friendships.clone();
        move |id| {
            validated
                .lock()
                .expect("validated friendships")
                .contains(id)
        }
    }

    /// A live filter that is true for our own friendship-typed rooms a refresh rejected
    pub(crate) fn rejected_own_friendship_filter(&self) -> impl Fn(&RoomId) -> bool + Send + Sync {
        let rejected = self.rejected_own_friendships.clone();
        move |id| rejected.lock().expect("rejected friendships").contains(id)
    }

    /// Replaces the rejected set, waking the room list only when it changed.
    pub(crate) fn store_rejected_own_friendships(&self, ids: HashSet<OwnedRoomId>) {
        let changed = {
            let mut current = self
                .rejected_own_friendships
                .lock()
                .expect("rejected friendships");
            let changed = *current != ids;
            *current = ids;
            changed
        };
        if changed {
            self.bump();
        }
    }

    pub(crate) fn is_validated_friendship(&self, room_id: &RoomId) -> bool {
        self.validated_friendships
            .lock()
            .expect("validated friendships")
            .contains(room_id)
    }

    /// Replaces the live validated set, waking the room list only when it changed.
    /// Returns whether it changed.
    #[cfg(test)]
    pub(crate) fn store_validated_friendships(&self, ids: HashSet<OwnedRoomId>) -> bool {
        let changed = {
            let mut current = self
                .validated_friendships
                .lock()
                .expect("validated friendships");
            if *current == ids {
                false
            } else {
                *current = ids;
                true
            }
        };
        if changed {
            self.bump();
        }
        changed
    }

    /// Marks a room dropped as stale: hidden from the room list (while it is
    /// still counted as joined) for this session.
    pub(crate) fn mark_dropped(&self, room_id: &RoomId) {
        self.dropped
            .lock()
            .expect("dropped rooms")
            .insert(room_id.to_owned());
    }

    /// Clears a room's dropped mark, waking the room list when it had one: a
    /// room that is invited or joined again after being dropped as stale must
    /// show again in this session, not stay hidden until a restart.
    pub(crate) fn clear_dropped(&self, room_id: &RoomId) -> bool {
        let removed = self.dropped.lock().expect("dropped rooms").remove(room_id);
        if removed {
            self.bump();
        }
        removed
    }

    #[cfg(test)]
    pub(crate) fn is_dropped(&self, room_id: &RoomId) -> bool {
        self.dropped
            .lock()
            .expect("dropped rooms")
            .contains(room_id)
    }

    /// A filter that is true for rooms dropped as stale (see `dropped`)
    pub(crate) fn dropped_filter(&self) -> impl Fn(&RoomId) -> bool + Send + Sync {
        let dropped = self.dropped.clone();
        move |id| dropped.lock().expect("dropped rooms").contains(id)
    }

    /// Whether this room's joined-here record still carries the friendship hint.
    pub(crate) fn has_friendship_hint(&self, room_id: &RoomId) -> bool {
        self.rooms
            .lock()
            .expect("joined here")
            .as_ref()
            .is_some_and(|rooms| rooms.get(room_id).is_some_and(|info| info.is_friendship()))
    }

    /// Claims the background refresh slot. False means one is already running and the
    /// caller should instead mark it pending.
    pub(crate) fn begin_friendship_refresh(&self) -> bool {
        let mut refresh = self.friendship_refresh.lock().expect("friendship refresh");
        if refresh.inflight {
            return false;
        }
        refresh.inflight = true;
        refresh.pending = false;
        true
    }

    pub(crate) fn mark_friendship_refresh_pending(&self) {
        self.friendship_refresh
            .lock()
            .expect("friendship refresh")
            .pending = true;
    }

    pub(crate) fn clear_friendship_refresh_pending(&self) {
        let mut refresh = self.friendship_refresh.lock().expect("friendship refresh");
        refresh.pending = false;
    }

    /// Takes (and clears) a pending request made while the refresh ran: true means
    /// run one more pass before releasing the slot.
    pub(crate) fn take_friendship_refresh_pending(&self) -> bool {
        let mut refresh = self.friendship_refresh.lock().expect("friendship refresh");
        std::mem::take(&mut refresh.pending)
    }

    pub(crate) fn end_friendship_refresh(&self) {
        let mut refresh = self.friendship_refresh.lock().expect("friendship refresh");
        refresh.inflight = false;
        refresh.pending = false;
    }

    /// The joined-here room IDs currently stored, friendship-hinted or not.
    pub(crate) fn joined_room_ids(&self) -> Vec<OwnedRoomId> {
        self.rooms
            .lock()
            .expect("joined here")
            .as_ref()
            .map(|rooms| rooms.keys().cloned().collect())
            .unwrap_or_default()
    }

    /// Publishes one visibility pass atomically: installs the validated set, drops
    /// the joined-here records classified in this pass, and wakes the room list
    /// once, only if either changed. The validated set is stored before any hint
    /// is dropped and the single bump comes last, so a filter rebuild triggered
    /// by the wake already sees the new validated set; the filter predicate
    /// samples the hint before the validated set (`rooms.rs::build_filter`),
    /// which makes a rebuild racing the publish read either the old pair (hint
    /// still present: hidden) or the new pair, never a dropped hint beside a
    /// stale empty validated set — a valid friendship therefore never flashes
    /// into the list between the hint dropping and its validation landing.
    ///
    /// `classified_joins` is what the pass computed (hydration attempted for
    /// claimed rooms, validation read from local state); `drop_allowed`
    /// rechecks each candidate against the room's *current* state before any
    /// lock is taken, so a classification gone stale mid-pass (the room was
    /// invited again, its create has not arrived after all) keeps its hint.
    /// Dropping happens only for ids in both. Returns whether any hint was
    /// dropped; the caller saves.
    pub(crate) fn publish_friendship_visibility(
        &self,
        validated: HashSet<OwnedRoomId>,
        classified_joins: &HashSet<OwnedRoomId>,
        drop_allowed: impl Fn(&RoomId) -> bool,
    ) -> bool {
        let droppable: HashSet<OwnedRoomId> = classified_joins
            .iter()
            .filter(|id| drop_allowed(id))
            .cloned()
            .collect();
        let mut validated_guard = self
            .validated_friendships
            .lock()
            .expect("validated friendships");
        let validated_changed = *validated_guard != validated;
        if validated_changed {
            *validated_guard = validated;
        }
        let hints_removed = {
            let mut guard = self.rooms.lock().expect("joined here");
            match guard.as_mut() {
                Some(rooms) => {
                    let before = rooms.len();
                    rooms.retain(|id, _| !droppable.contains(id));
                    rooms.len() != before
                }
                None => false,
            }
        };
        drop(validated_guard);
        if validated_changed || hints_removed {
            self.bump();
        }
        hints_removed
    }

    /// Persists the joined-here rooms to the state store.
    pub(crate) async fn save(&self, client: &Client) {
        let bytes = {
            let rooms = self.rooms.lock().expect("joined here");
            serde_json::to_vec(rooms.as_ref().unwrap_or(&Rooms::new())).unwrap_or_default()
        };
        if let Err(e) = client
            .state_store()
            .set_custom_value(STORE_KEY, bytes)
            .await
        {
            tracing::warn!("Couldn't save the rooms joined here: {e}");
        }
    }
}

/// Whether a joined-here record may be dropped for a room in this state.
/// `None` is a room the client no longer knows. A joined room is droppable
/// only once its create event arrived — the caller must have run the bounded
/// hydration attempt for claimed rooms and computed validation before
/// treating it as classified (see `friends::visibility`) — because dropping
/// it earlier is what dropped the friendship hint ahead of its validation
/// going live. An invited room is never droppable here: its create event is
/// stripped, unsigned display state, not a joined classification, and the
/// invite gate in the room-list filter is what hides it meanwhile. Any
/// other state (left, knocked, …) has no joined room to hide, so the record
/// goes, as it did under the old pending-only retain.
pub(crate) fn join_hint_droppable(state: Option<RoomState>, has_create: bool) -> bool {
    match state {
        None => true,
        Some(RoomState::Joined) => has_create,
        Some(RoomState::Invited) => false,
        Some(_) => true,
    }
}

/// Whether a dropped-as-stale mark hides a room in this state. The mark exists
/// for a stale room the SDK still counts as joined, so it only hides joined
/// rooms: a fresh invite (or any other state) for the same room shows again
/// even before the mark is cleared on the next successful join.
pub(crate) fn stale_dropped_hides(state: RoomState, is_dropped: bool) -> bool {
    is_dropped && state == RoomState::Joined
}

/// Whether a stored record survives the load-time prune. Deliberately weaker
/// than [`join_hint_droppable`]: a joined room whose create already arrived
/// is kept, because at load the validated set is still empty and dropping
/// its hint here would flash a valid friendship before the first background
/// refresh publishes its validation. The refresh's atomic publish
/// (`publish_friendship_visibility`) is what drops it, after hydration.
pub(crate) fn join_hint_kept_at_load(state: Option<RoomState>) -> bool {
    matches!(state, Some(RoomState::Joined | RoomState::Invited))
}

/// The room type an `m.room.create` event gives (`Some(None)` when it has none); `None` for any
/// other event
fn create_type(event: &Raw<AnySyncStateEvent>) -> Option<Option<String>> {
    let event: serde_json::Value = event.deserialize_as_unchecked().ok()?;
    (event["type"] == "m.room.create")
        .then(|| event["content"]["type"].as_str().map(ToOwned::to_owned))
}

impl MudrixClient {
    async fn joined_here_rooms(&self) -> Arc<Mutex<Option<Rooms>>> {
        let state = &self.joined_here;
        if state.rooms.lock().expect("joined here").is_some() {
            return state.rooms.clone();
        }
        let mut stored: Rooms = self
            .sdk()
            .state_store()
            .get_custom_value(STORE_KEY)
            .await
            .ok()
            .flatten()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        let before = stored.len();
        // Keep joined rooms whose create arrived too (see `join_hint_kept_at_load`):
        // dropping them here, before any validation is published, is the flash
        // the atomic publish in the background refresh exists to prevent.
        stored.retain(|id, _| {
            join_hint_kept_at_load(self.sdk().get_room(id).map(|room| room.state()))
        });
        let pruned = stored.len() != before;
        {
            let mut rooms = state.rooms.lock().expect("joined here");
            if rooms.is_none() {
                *rooms = Some(stored);
            }
        }
        if pruned {
            self.save_joined_here().await;
        }
        state.rooms.clone()
    }

    async fn save_joined_here(&self) {
        self.joined_here.save(self.sdk()).await;
    }

    /// Remembers a room this device is joining before the join request, so the room list shows
    /// it as soon as the SDK counts it as joined. Returns whether it was new.
    pub(crate) async fn remember_join(&self, room_id: &RoomId, info: JoinedHere) -> bool {
        let rooms = self.joined_here_rooms().await;
        let added = {
            let mut rooms = rooms.lock().expect("joined here");
            let rooms = rooms.get_or_insert_with(Rooms::new);
            match rooms.get_mut(room_id) {
                Some(existing) if *existing == JoinedHere::default() => {
                    *existing = info;
                    false
                }
                Some(existing) => {
                    // A later snapshot must not drop a friendship flag an earlier one set
                    if info.is_friendship {
                        existing.is_friendship = true;
                    }
                    false
                }
                None => {
                    rooms.insert(room_id.to_owned(), info);
                    true
                }
            }
        };
        self.save_joined_here().await;
        self.joined_here.changes.send_modify(|n| *n += 1);
        added
    }

    /// A filter that is false for rooms dropped as stale (see `dropped`)
    pub(crate) fn dropped_filter(&self) -> impl Fn(&RoomId) -> bool + Send + Sync {
        self.joined_here.dropped_filter()
    }

    /// Clears a room's dropped-as-stale mark after it is invited or joined
    /// again, so the room shows in the list without a client restart.
    pub(crate) fn clear_dropped(&self, room_id: &RoomId) {
        self.joined_here.clear_dropped(room_id);
    }

    /// Drops a room the homeserver confirms this account has left: hidden from the list at once
    /// (the SDK has no public way to forget a room it still counts as joined), removed from the
    /// persisted store and the event cache, and forgotten as a room joined here.
    pub(crate) async fn drop_stale_room(&self, room_id: &RoomId) {
        self.joined_here.mark_dropped(room_id);
        self.forget_join(room_id).await;
        // Wake the room list even when the room was not one joined here, so its filter rebuilds
        self.joined_here.changes.send_modify(|n| *n += 1);
        if let Err(e) = self.sdk().state_store().remove_room(room_id).await {
            tracing::warn!("Couldn't remove the stale room {room_id} from the store: {e}");
        }
        if let Some(cache) = self.sdk().event_cache() {
            if let Err(e) = cache.forget_room(room_id).await {
                tracing::warn!("Couldn't forget the stale room {room_id} in the event cache: {e}");
            }
        }
    }

    pub(crate) async fn forget_join(&self, room_id: &RoomId) {
        let removed = self
            .joined_here
            .rooms
            .lock()
            .expect("joined here")
            .as_mut()
            .and_then(|rooms| rooms.remove(room_id))
            .is_some();
        if removed {
            self.save_joined_here().await;
            self.joined_here.changes.send_modify(|n| *n += 1);
        }
    }

    // SDK workaround (0.21): it only believes the sync, which can miss joins and leaves elsewhere
    /// Rooms joined or left on another device that the sync didn't tell about. Synapse skips rooms
    /// left during a break and can send joined ones without their state. Continuwuity never tells
    /// sliding sync about left rooms, nor that a known room is joined now: the room count drops, or
    /// the room gets an update.
    pub(crate) fn memberships_elsewhere(
        &self,
        service: &RoomListService,
        list: &RoomList,
    ) -> impl Stream<Item = ChangedElsewhere> + '_ {
        use room_list_service::State;
        enum Hint {
            Sync(State),
            Count(Option<u32>),
            Room,
        }
        let states = service.state();
        let states = stream::iter([states.get()]).chain(states).map(Hint::Sync);
        let counts = list.loading_state().map(|state| {
            Hint::Count(match state {
                RoomListLoadingState::Loaded {
                    maximum_number_of_rooms,
                } => maximum_number_of_rooms,
                RoomListLoadingState::NotLoaded => None,
            })
        });
        let hints = stream::select(
            stream::select(states, counts),
            self.unexpected_room_updates().map(|()| Hint::Room),
        )
        .ready_chunks(64);
        stream::unfold(
            (Box::pin(hints), true, None),
            move |(mut hints, mut behind, mut count)| async move {
                loop {
                    let mut check = false;
                    for hint in hints.next().await? {
                        match hint {
                            Hint::Sync(state) => {
                                behind |= state != State::Running;
                                check |= behind
                                    && matches!(
                                        state,
                                        State::SettingUp | State::Recovering | State::Running
                                    );
                            }
                            Hint::Count(new) => {
                                check |= new.is_some() && count.is_some() && new != count;
                                count = new;
                            }
                            Hint::Room => check = true,
                        }
                    }
                    if !check {
                        continue;
                    }
                    match self.changed_elsewhere(count).await {
                        Ok(changed) => return Some((changed, (hints, false, count))),
                        Err(e) => {
                            tracing::warn!("Couldn't check for missed joins and leaves: {e}");
                            behind = true;
                        }
                    }
                }
            },
        )
    }

    /// Rooms that got something new but aren't joined as far as we know, or lack their state
    fn unexpected_room_updates(&self) -> impl Stream<Item = ()> + '_ {
        let changes = self.sdk().room_info_notable_update_receiver();
        stream::unfold(changes, move |mut changes| async move {
            loop {
                let update = match changes.recv().await {
                    Ok(update) => update,
                    Err(RecvError::Lagged(_)) => return Some(((), changes)),
                    Err(RecvError::Closed) => return None,
                };
                let Some(room) = self.sdk().get_room(&update.room_id) else {
                    continue;
                };
                let unexpected = if room.state() == RoomState::Joined {
                    room.create_content().is_none()
                        && !self.joined_here_filter().await(room.room_id())
                } else {
                    let reasons = update.reasons;
                    reasons.intersects(
                        RoomInfoNotableUpdateReasons::RECENCY_STAMP
                            | RoomInfoNotableUpdateReasons::NONE,
                    ) && !reasons.contains(RoomInfoNotableUpdateReasons::MEMBERSHIP)
                };
                if unexpected {
                    return Some(((), changes));
                }
            }
        })
    }

    pub(crate) async fn joined_on_server(&self) -> Result<HashSet<OwnedRoomId>> {
        let response = self.sdk().send(JoinedRoomsRequest::new()).await?;
        Ok(response.joined_rooms.into_iter().collect())
    }

    async fn changed_elsewhere(&self, count: Option<u32>) -> Result<ChangedElsewhere> {
        // Read before asking the server, so a room joined meanwhile isn't taken for a left one
        let rooms: Vec<(Room, RoomState)> = self
            .sdk()
            .rooms()
            .into_iter()
            .map(|room| {
                let state = room.state();
                (room, state)
            })
            .collect();
        let joined = self.joined_on_server().await?;
        let dropped = self.dropped_filter();
        let mut left = Vec::new();
        let mut missed = Vec::new();
        let mut invites = Vec::new();
        for (room, state) in rooms {
            let id = room.room_id();
            match (state, joined.contains(id)) {
                (RoomState::Joined, false) if !dropped(id) => left.push((room, state)),
                (RoomState::Joined, true) if room.create_content().is_some() => {
                    self.clear_dropped(id);
                }
                (_, true) => missed.push((room, state)),
                (RoomState::Invited, false) => invites.push((room, state)),
                _ => {}
            }
        }
        let expected = joined.len() + invites.len();
        if !invites.is_empty() && count.is_none_or(|count| (count as usize) < expected) {
            match self.closed_invites(invites).await {
                Ok(closed) => left.extend(closed),
                Err(e) => tracing::warn!("Couldn't check for invites answered elsewhere: {e}"),
            }
        }
        let joined_here = self.joined_here_filter().await;
        if left.iter().any(|(room, _)| joined_here(room.room_id())) {
            // A server with several workers can answer from before a join that was just sent
            sleep(Duration::from_secs(3)).await;
            let joined = self.joined_on_server().await?;
            left.retain(|(room, _)| !joined.contains(room.room_id()));
        }
        Ok(ChangedElsewhere {
            left,
            joined: self.load_missing_state(missed).await,
        })
    }

    /// The invites among `invites` that the server no longer has
    async fn closed_invites(
        &self,
        invites: Vec<(Room, RoomState)>,
    ) -> Result<Vec<(Room, RoomState)>> {
        let open = self.open_invites().await?;
        if open.len() >= MAX_INVITES as usize {
            return Ok(Vec::new());
        }
        let mut closed = Vec::new();
        for (room, state) in invites {
            if open.contains(room.room_id()) {
                continue;
            }
            // The server leaves out invites from ignored users, which are still there once the
            // user is no longer ignored
            let inviter = room.invite_details().await.ok().and_then(|i| i.inviter);
            if let Some(inviter) = inviter {
                if self.sdk().is_user_ignored(inviter.user_id()).await {
                    continue;
                }
            }
            closed.push((room, state));
        }
        Ok(closed)
    }

    async fn open_invites(&self) -> Result<HashSet<OwnedRoomId>> {
        let mut list = msc4186::request::List::default();
        list.ranges = vec![(uint!(0), (MAX_INVITES - 1).into())];
        let mut filters = msc4186::request::ListFilters::default();
        filters.is_invite = Some(true);
        list.filters = Some(filters);
        let mut request = msc4186::Request::new();
        request.conn_id = Some("invites".to_owned());
        request.timeout = Some(Duration::ZERO);
        request.lists.insert("invites".to_owned(), list);
        Ok(self.sdk().send(request).await?.rooms.into_keys().collect())
    }

    pub(crate) async fn apply_elsewhere(&self, changed: ChangedElsewhere) {
        if changed.left.is_empty() && changed.joined.is_empty() {
            return;
        }
        for (room, shown_as) in changed.left {
            if room.state() != shown_as {
                continue;
            }
            if let Err(e) = self.mark_left(&room).await {
                tracing::warn!("Couldn't mark {} as left: {e}", room.room_id());
            }
        }
        for joined in changed.joined {
            self.show_joined_elsewhere(joined).await;
        }
        // None of this came from a sync, so nothing else tells the space rail and friends list
        self.joined_here.bump();
        self.spawn_friendship_visibility_refresh();
        self.wake_friends_worker();
    }

    async fn mark_left(&self, room: &Room) -> Result<()> {
        room.update_and_save_room_info(|mut info| {
            info.mark_as_left();
            info.mark_state_partially_synced();
            info.mark_members_missing();
            (info, RoomInfoNotableUpdateReasons::MEMBERSHIP)
        })
        .await
        .map_err(matrix_sdk::Error::from)?;
        self.forget_join(room.room_id()).await;
        Ok(())
    }

    /// Skips rooms whose encryption is unknown: messages there could be sent in plain text
    async fn load_missing_state(&self, rooms: Vec<(Room, RoomState)>) -> Vec<JoinedElsewhere> {
        stream::iter(rooms)
            .map(|(room, shown_as)| async move {
                let load = |event_type: StateEventType| {
                    let mut request = StateEventRequest::new(
                        room.room_id().to_owned(),
                        event_type,
                        String::new(),
                    );
                    request.format = StateEventFormat::Event;
                    self.sdk()
                        .send(request)
                        .with_request_config(RequestConfig::short_retry())
                        .into_future()
                };
                let (create, encryption, name, avatar) = futures_util::join!(
                    load(StateEventType::RoomCreate),
                    load(StateEventType::RoomEncryption),
                    load(StateEventType::RoomName),
                    load(StateEventType::RoomAvatar),
                );
                if let Err(e) = &encryption {
                    let unencrypted = e
                        .as_client_api_error()
                        .is_some_and(|e| e.status_code.as_u16() == 404);
                    if !unencrypted {
                        tracing::warn!("Couldn't load the state of {}: {e}", room.room_id());
                        return None;
                    }
                }
                let state = [create, encryption, name, avatar]
                    .into_iter()
                    .flatten()
                    .map(|response| Raw::from_json(response.event_or_content))
                    .collect();
                Some(JoinedElsewhere {
                    room,
                    shown_as,
                    state,
                })
            })
            .buffer_unordered(4)
            .filter_map(|joined| async { joined })
            .collect()
            .await
    }

    async fn show_joined_elsewhere(&self, joined: JoinedElsewhere) {
        let JoinedElsewhere {
            room,
            shown_as,
            state,
        } = joined;
        let complete = shown_as == RoomState::Joined && room.create_content().is_some();
        if room.state() != shown_as || complete {
            return;
        }
        let mut info = self.invite_snapshot(room.room_id()).await;
        let create = state.iter().find_map(create_type);
        if matches!(&create, Some(Some(t)) if t == crate::FRIENDSHIP_ROOM_TYPE) {
            info.set_is_friendship(true);
        }
        // Before the room counts as joined, or a friendship would show up in the room list until
        // it is validated
        if info.is_friendship() || (create.is_none() && room.create_content().is_none()) {
            self.remember_join(room.room_id(), info).await;
        }
        let saved = room
            .update_and_save_room_info(|mut info| {
                info.mark_as_joined();
                if shown_as != RoomState::Joined {
                    info.mark_members_missing();
                }
                for mut event in state
                    .into_iter()
                    .filter_map(RawStateEventWithKeys::try_from_raw_state_event)
                {
                    info.handle_state_event(&mut event);
                }
                (info, RoomInfoNotableUpdateReasons::MEMBERSHIP)
            })
            .await;
        if let Err(e) = saved {
            tracing::warn!("Couldn't save the state of {}: {e}", room.room_id());
        }
        self.clear_dropped(room.room_id());
    }

    // There is no settle-from-diffs path any more: dropping a hint because a
    // room-list diff showed the create event arrived raced the validated set
    // (the diff carried no validation), and rooms the filter hides produce no
    // diff to settle from at all. Records drop only in the background
    // refresh's atomic publish (`publish_friendship_visibility`), which looks
    // at what is stored, not at any room list.

    /// A filter over the live validated-friendship set (see `JoinedHereState`):
    /// `build_filter` captures this closure, never a snapshot of the set, and never
    /// waits on membership hydration to build it.
    pub(crate) fn friendship_validated_filter(&self) -> impl Fn(&RoomId) -> bool + Send + Sync {
        self.joined_here.validated_friendship_filter()
    }

    /// Whether this room is in the live validated set right now.
    pub(crate) fn friendship_validated_cached(&self, room_id: &RoomId) -> bool {
        self.joined_here.is_validated_friendship(room_id)
    }

    /// Starts the background validated-set refresh (hydration plus local
    /// recomputation) unless one is already running, in which case that run is
    /// asked for one more pass. Never blocks the caller on the network.
    pub(crate) fn spawn_friendship_visibility_refresh(&self) {
        if !self.joined_here.begin_friendship_refresh() {
            self.joined_here.mark_friendship_refresh_pending();
            return;
        }
        let Some(own) = self.user_id() else {
            self.joined_here.end_friendship_refresh();
            return;
        };
        let client = self.sdk().clone();
        let state = self.joined_here.clone();
        matrix_sdk::executor::spawn(async move {
            crate::friends::visibility::refresh_validated_friendships(client, &own, state).await;
        });
    }

    /// Yields whenever a room that could be a friendship changes — it claims the
    /// friendship type, is in the validated set, or still carries the joined-here
    /// hint — including changes to rooms the filter currently hides, which produce
    /// no room-list diff to react to. Lagging yields too: missed updates may have
    /// changed a membership.
    pub(crate) fn friendship_room_updates(&self) -> impl Stream<Item = ()> {
        let client = self.sdk().clone();
        let state = self.joined_here.clone();
        stream::unfold(
            client.subscribe_to_all_room_updates(),
            move |mut updates| {
                let client = client.clone();
                let state = state.clone();
                async move {
                    loop {
                        match updates.recv().await {
                            Ok(update) => {
                                let relevant = update.iter_all_room_ids().any(|id| {
                                    state.is_validated_friendship(id)
                                        || state.has_friendship_hint(id)
                                        || client.get_room(id).is_some_and(|room| {
                                            room.room_type().is_some_and(|t| {
                                                t.to_string() == crate::FRIENDSHIP_ROOM_TYPE
                                            })
                                        })
                                });
                                if relevant {
                                    return Some(((), updates));
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                                return Some(((), updates));
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Closed) => {
                                return None;
                            }
                        }
                    }
                }
            },
        )
    }

    /// A filter that is true for rooms joined here that are still waiting for their state
    pub(crate) async fn joined_here_filter(&self) -> impl Fn(&RoomId) -> bool + Send + Sync {
        let rooms = self.joined_here_rooms().await;
        move |id| {
            rooms
                .lock()
                .expect("joined here")
                .as_ref()
                .is_some_and(|rooms| rooms.contains_key(id))
        }
    }

    /// Like [`Self::joined_here_filter`], but only for rooms whose invite claimed the
    /// friendship type: `build_filter` keeps those out even while they have no state.
    pub(crate) async fn friendship_joined_here_filter(
        &self,
    ) -> impl Fn(&RoomId) -> bool + Send + Sync {
        let rooms = self.joined_here_rooms().await;
        move |id| {
            rooms
                .lock()
                .expect("joined here")
                .as_ref()
                .is_some_and(|rooms| rooms.get(id).is_some_and(|info| info.is_friendship()))
        }
    }

    pub(crate) fn joined_here_changes(&self) -> impl Stream<Item = ()> {
        stream::unfold(self.joined_here.changes.subscribe(), |mut changes| async {
            changes.changed().await.ok()?;
            Some(((), changes))
        })
    }

    /// Adds a room to the user's DMs with `user_id`, without loading its members first
    pub(crate) async fn mark_direct(&self, room_id: &RoomId, user_id: &str) -> Result<()> {
        let user = parse_user_id(user_id)?;
        self.update_direct(|content| list_direct(content, user, room_id))
            .await
    }

    /// Changes the user's DM list (`m.direct`). Matrix can only replace the whole list, so the
    /// change is made to the server's current copy, not to the synced one, which may be behind.
    /// Another device can still save its own copy at the same moment: the list is read again
    /// afterwards, and the change repeated if it got lost.
    pub(crate) async fn update_direct(
        &self,
        change: impl Fn(&mut Map<String, Value>),
    ) -> Result<()> {
        // `start_dm` writes the list too, inside the SDK
        let _writing = self.dm_opens.lock().await;
        for _ in 0..DIRECT_WRITE_ATTEMPTS {
            let before = match self.account_data(DIRECT_EVENT).await? {
                None => Map::new(),
                Some(Value::Object(content)) => content,
                Some(_) => return Err(Error::Sdk("the list of direct chats is damaged".into())),
            };
            let mut content = before.clone();
            change(&mut content);
            if content == before {
                break;
            }
            self.set_account_data(DIRECT_EVENT, Value::Object(content))
                .await?;
        }
        Ok(())
    }

    /// A joined room without its state yet is named as in the invite
    pub(crate) fn apply_joined_here(&self, room: &Room, summary: &mut RoomSummary) {
        if room.state() != RoomState::Joined || room.create_content().is_some() {
            return;
        }
        let guard = self.joined_here.rooms.lock().expect("joined here");
        let Some(info) = guard.as_ref().and_then(|rooms| rooms.get(room.room_id())) else {
            return;
        };
        summary.name = summary.name.take().or_else(|| info.name.clone());
        summary.avatar_url = summary
            .avatar_url
            .take()
            .or_else(|| info.avatar_url.clone());
        // A friendship room is never shown as a DM, whatever a stored record (or the
        // invite it came from) claimed: its partner fields stay out of the summary.
        if !info.is_friendship {
            summary.dm_user_id = summary
                .dm_user_id
                .take()
                .or_else(|| info.dm_user_id.clone());
            summary.dm_user_name = summary
                .dm_user_name
                .take()
                .or_else(|| info.dm_user_name.clone());
            summary.dm_user_avatar = summary
                .dm_user_avatar
                .take()
                .or_else(|| info.dm_user_avatar.clone());
            summary.is_direct = summary.dm_user_id.is_some();
        } else {
            summary.dm_user_id = None;
            summary.dm_user_name = None;
            summary.dm_user_avatar = None;
            summary.is_direct = false;
        }
    }
}

/// Lists `room_id` as a direct chat with `user` in the content of `m.direct`. Everything else
/// stays as it is, also what this client doesn't understand.
pub(crate) fn list_direct(content: &mut Map<String, Value>, user: &UserId, room_id: &RoomId) {
    let rooms = content.entry(user.as_str()).or_insert_with(|| json!([]));
    if !rooms.is_array() {
        *rooms = json!([]);
    }
    let rooms = rooms.as_array_mut().expect("just made a list");
    if !rooms.iter().any(|id| id == room_id.as_str()) {
        rooms.push(json!(room_id));
    }
}

/// Takes `room_id` off the direct chats with everyone but `keep`
pub(crate) fn unlist_direct(
    content: &mut Map<String, Value>,
    room_id: &RoomId,
    keep: Option<&UserId>,
) {
    content.retain(|user, rooms| {
        let Some(rooms) = rooms.as_array_mut() else {
            return true;
        };
        if keep.is_some_and(|keep| keep.as_str() == user) {
            return true;
        }
        let listed = rooms.len();
        rooms.retain(|id| id != room_id.as_str());
        rooms.len() == listed || !rooms.is_empty()
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dm_moves_between_people_and_the_rest_of_the_list_stays() {
        let room: &RoomId = "!chat:hs1".try_into().unwrap();
        let bob: &UserId = "@bob:hs1".try_into().unwrap();
        let carol: &UserId = "@carol:hs1".try_into().unwrap();
        let original = json!({
            "@bob:hs1": ["!other:hs1"],
            "@dave:hs1": [],
            "not a user": ["!x:hs1", 7],
            "odd": { "kept": true },
        });
        let mut content = original.as_object().unwrap().clone();

        list_direct(&mut content, bob, room);
        list_direct(&mut content, bob, room);
        assert_eq!(content["@bob:hs1"], json!(["!other:hs1", "!chat:hs1"]));

        unlist_direct(&mut content, room, Some(carol));
        list_direct(&mut content, carol, room);
        assert_eq!(content["@bob:hs1"], json!(["!other:hs1"]));
        assert_eq!(content["@carol:hs1"], json!(["!chat:hs1"]));

        // Converting to the same person again changes nothing, so nothing is written
        let before = content.clone();
        unlist_direct(&mut content, room, Some(carol));
        list_direct(&mut content, carol, room);
        assert_eq!(content, before);

        unlist_direct(&mut content, room, None);
        assert_eq!(Value::Object(content), original);
    }

    #[test]
    fn stored_rooms_round_trip() {
        let mut rooms = Rooms::new();
        rooms.insert(
            "!abc".try_into().unwrap(),
            JoinedHere {
                name: Some("Alice".into()),
                dm_user_id: Some("@alice:hs1".into()),
                ..Default::default()
            },
        );
        let bytes = serde_json::to_vec(&rooms).unwrap();
        let back: Rooms = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back, rooms);
    }

    #[test]
    fn a_loaded_create_event_tells_the_room_type() {
        let event = |json: serde_json::Value| Raw::new(&json).unwrap().cast_unchecked();
        let create = |content: serde_json::Value| {
            create_type(&event(serde_json::json!({
                "type": "m.room.create", "state_key": "", "content": content,
            })))
        };
        assert_eq!(create(serde_json::json!({})), Some(None));
        assert_eq!(
            create(serde_json::json!({ "type": crate::FRIENDSHIP_ROOM_TYPE })),
            Some(Some(crate::FRIENDSHIP_ROOM_TYPE.to_owned()))
        );
        let name = serde_json::json!({ "type": "m.room.name", "content": { "type": "x" } });
        assert_eq!(create_type(&event(name)), None);
    }

    #[test]
    fn old_stored_rooms_parse_without_the_friendship_flag() {
        // Data stored before the flag existed has no `is_friendship` key
        let old = r#"{"!abc:hs1":{"name":"Alice","avatar_url":null,"dm_user_id":"@alice:hs1","dm_user_name":null,"dm_user_avatar":null}}"#;
        let rooms: Rooms = serde_json::from_str(old).unwrap();
        let room_id: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        assert!(!rooms[&room_id].is_friendship());
    }

    #[test]
    fn the_friendship_flag_round_trips() {
        let mut info = JoinedHere {
            name: Some("Alice".into()),
            ..Default::default()
        };
        assert!(!info.is_friendship());
        info.set_is_friendship(true);
        assert!(info.is_friendship());
        let mut rooms = Rooms::new();
        rooms.insert("!abc".try_into().unwrap(), info);
        let bytes = serde_json::to_vec(&rooms).unwrap();
        let back: Rooms = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back, rooms);
        assert!(back.values().next().unwrap().is_friendship());
    }

    #[test]
    fn the_validated_set_is_live_and_only_wakes_on_change() {
        let state = JoinedHereState::default();
        let filter = state.validated_friendship_filter();
        let room: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        let third: OwnedRoomId = "!def:hs1".try_into().unwrap();
        assert!(!filter(&room));
        // a successful new friendship validates: the already-built filter hides it
        assert!(state.store_validated_friendships(HashSet::from([room.clone()])));
        assert!(filter(&room));
        assert!(state.is_validated_friendship(&room));
        // storing the same set again changes nothing and wakes nobody
        let generation = *state.changes.borrow();
        assert!(!state.store_validated_friendships(HashSet::from([room.clone()])));
        assert_eq!(*state.changes.borrow(), generation);
        // a third member (or a rejection) drops it from the set: visible again
        assert!(state.store_validated_friendships(HashSet::from([third])));
        assert!(!filter(&room));
        assert!(state.store_validated_friendships(HashSet::new()));
        assert!(*state.changes.borrow() > generation);
    }

    #[test]
    fn refresh_requests_coalesce_into_one_more_pass() {
        let state = JoinedHereState::default();
        assert!(state.begin_friendship_refresh());
        // a second start is refused while one runs...
        assert!(!state.begin_friendship_refresh());
        // ...but its request is remembered for exactly one further pass
        state.mark_friendship_refresh_pending();
        assert!(state.take_friendship_refresh_pending());
        assert!(!state.take_friendship_refresh_pending());
        state.end_friendship_refresh();
        assert!(state.begin_friendship_refresh());
        assert!(!state.take_friendship_refresh_pending());
        state.end_friendship_refresh();
    }

    fn state_with_hint(room_id: &RoomId, friendship: bool) -> JoinedHereState {
        let state = JoinedHereState::default();
        let mut info = JoinedHere::default();
        info.set_is_friendship(friendship);
        let mut rooms = state.rooms.lock().expect("joined here");
        let _ = rooms
            .get_or_insert_with(Rooms::new)
            .insert(room_id.to_owned(), info);
        drop(rooms);
        state
    }

    /// The filter's-eye view, sampled in `build_filter`'s order: hint first,
    /// then the validated set.
    fn hidden_now(state: &JoinedHereState, room_id: &RoomId) -> bool {
        let hint = state.has_friendship_hint(room_id);
        state.is_validated_friendship(room_id) || hint
    }

    #[test]
    fn only_classified_joined_rooms_drop_their_hint() {
        // joined, create arrived: classified (caller hydrated + validated first)
        assert!(join_hint_droppable(Some(RoomState::Joined), true));
        // joined, create still missing: the join gap, hint must stay
        assert!(!join_hint_droppable(Some(RoomState::Joined), false));
        // invited: stripped create is not a joined classification, never drop
        assert!(!join_hint_droppable(Some(RoomState::Invited), true));
        assert!(!join_hint_droppable(Some(RoomState::Invited), false));
        // gone, or any state with no joined room to hide: drop
        assert!(join_hint_droppable(None, false));
        assert!(join_hint_droppable(Some(RoomState::Left), true));
        assert!(join_hint_droppable(Some(RoomState::Knocked), false));
    }

    #[test]
    fn load_keeps_joined_and_invited_regardless_of_create() {
        // a joined room whose create arrived is kept at load: the validated
        // set is still empty then, and the refresh publish drops it later
        assert!(join_hint_kept_at_load(Some(RoomState::Joined)));
        assert!(join_hint_kept_at_load(Some(RoomState::Invited)));
        assert!(!join_hint_kept_at_load(Some(RoomState::Left)));
        assert!(!join_hint_kept_at_load(Some(RoomState::Knocked)));
        assert!(!join_hint_kept_at_load(None));
    }

    #[test]
    fn a_valid_join_never_flashes_when_its_hint_drops() {
        let room: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        let state = state_with_hint(&room, true);
        assert!(hidden_now(&state, &room));
        let generation = *state.changes.borrow();
        // the atomic publish: validated lands and the classified hint drops
        // together, under a single wake
        let removed = state.publish_friendship_visibility(
            HashSet::from([room.clone()]),
            &HashSet::from([room.clone()]),
            |_| true,
        );
        assert!(removed);
        assert!(!state.has_friendship_hint(&room));
        // hidden before (by the hint) and hidden after (by validation): no gap
        assert!(hidden_now(&state, &room));
        // exactly one rebuild wake for the pair of changes
        assert_eq!(*state.changes.borrow(), generation + 1);
    }

    #[test]
    fn a_rejected_join_shows_once_classified() {
        let room: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        let state = state_with_hint(&room, true);
        assert!(hidden_now(&state, &room));
        let generation = *state.changes.borrow();
        // classified joined but not validated: hint drops, set stays empty
        let removed = state.publish_friendship_visibility(
            HashSet::new(),
            &HashSet::from([room.clone()]),
            |_| true,
        );
        assert!(removed);
        assert!(!hidden_now(&state, &room));
        assert_eq!(*state.changes.borrow(), generation + 1);
    }

    #[test]
    fn an_unknown_after_hydration_shows_then_hides_when_validated() {
        let room: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        let state = state_with_hint(&room, true);
        // hydration attempt ran but members are still incomplete: the pass
        // classified it joined-and-create-present, unvalidated — the hint
        // drops with the (empty) validation published atomically, so the
        // unknown room is visible, as docs say for unknown rooms
        let removed = state.publish_friendship_visibility(
            HashSet::new(),
            &HashSet::from([room.clone()]),
            |_| true,
        );
        assert!(removed);
        assert!(!hidden_now(&state, &room));
        // a later pass hydrates successfully: validation alone hides it now,
        // no hint needed (and none is resurrected)
        let generation = *state.changes.borrow();
        let removed = state.publish_friendship_visibility(
            HashSet::from([room.clone()]),
            &HashSet::new(),
            |_| false,
        );
        assert!(!removed);
        assert!(hidden_now(&state, &room));
        assert_eq!(*state.changes.borrow(), generation + 1);
    }

    #[test]
    fn a_pending_join_keeps_its_hint_and_a_noop_publish_stays_silent() {
        let room: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        let state = state_with_hint(&room, true);
        let generation = *state.changes.borrow();
        // create not arrived: not classified, nothing to drop, set unchanged —
        // no wake, so no filter rebuild and no refresh loop
        let removed =
            state.publish_friendship_visibility(HashSet::new(), &HashSet::new(), |_| true);
        assert!(!removed);
        assert!(state.has_friendship_hint(&room));
        assert!(hidden_now(&state, &room));
        assert_eq!(*state.changes.borrow(), generation);
    }

    #[test]
    fn a_stale_classification_is_rechecked_before_the_hint_drops() {
        let room: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        let state = state_with_hint(&room, true);
        // the pass classified the room, but by publish time it is invited
        // again (its create is stripped invite state): the recheck vetoes
        let now: HashMap<OwnedRoomId, (Option<RoomState>, bool)> =
            HashMap::from([(room.clone(), (Some(RoomState::Invited), true))]);
        let generation = *state.changes.borrow();
        let removed = state.publish_friendship_visibility(
            HashSet::new(),
            &HashSet::from([room.clone()]),
            |id| {
                now.get(id)
                    .is_some_and(|(state, has_create)| join_hint_droppable(*state, *has_create))
            },
        );
        assert!(!removed);
        assert!(state.has_friendship_hint(&room));
        assert_eq!(*state.changes.borrow(), generation);
    }

    #[test]
    fn validating_without_a_drop_still_wakes_once() {
        let room: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        let state = state_with_hint(&room, true);
        let generation = *state.changes.borrow();
        // validation lands while the room is still in the join gap (hint kept)
        let removed = state.publish_friendship_visibility(
            HashSet::from([room.clone()]),
            &HashSet::new(),
            |_| false,
        );
        assert!(!removed);
        assert!(state.has_friendship_hint(&room));
        assert!(state.is_validated_friendship(&room));
        assert_eq!(*state.changes.borrow(), generation + 1);
        // publishing the identical pair again changes nothing and wakes nobody
        let removed = state.publish_friendship_visibility(
            HashSet::from([room.clone()]),
            &HashSet::new(),
            |_| false,
        );
        assert!(!removed);
        assert_eq!(*state.changes.borrow(), generation + 1);
    }

    #[test]
    fn a_dropped_room_shows_again_when_the_mark_clears_on_reinvite_or_rejoin() {
        let room: OwnedRoomId = "!abc:hs1".try_into().unwrap();
        let state = JoinedHereState::default();
        let dropped = state.dropped_filter();
        assert!(!dropped(&room));
        // Dropped as stale after a verified leave-not-found: hidden.
        state.mark_dropped(&room);
        assert!(state.is_dropped(&room));
        assert!(dropped(&room));
        let generation = *state.changes.borrow();
        // Invited/joined again: the clear wakes the room list exactly once and
        // the already-built filter lets the room show.
        assert!(state.clear_dropped(&room));
        assert!(!state.is_dropped(&room));
        assert!(!dropped(&room));
        assert_eq!(*state.changes.borrow(), generation + 1);
        // Clearing a room that was never dropped changes and wakes nothing.
        assert!(!state.clear_dropped(&room));
        assert_eq!(*state.changes.borrow(), generation + 1);
    }

    #[test]
    fn a_dropped_mark_only_hides_a_room_still_counted_as_joined() {
        // A fresh invite for a dropped room shows even before the mark clears
        // on accept (the stale ghost this hides is the locally-joined one).
        assert!(stale_dropped_hides(RoomState::Joined, true));
        assert!(!stale_dropped_hides(RoomState::Invited, true));
        assert!(!stale_dropped_hides(RoomState::Joined, false));
        assert!(!stale_dropped_hides(RoomState::Invited, false));
    }
}
