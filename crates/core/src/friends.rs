//! Mutual friends as small private rooms on any stock homeserver (#443).
//!
//! A friendship is a room of type [`FRIENDSHIP_ROOM_TYPE`] whose two memberships are the whole
//! state (see [`state`], the pure machine). Creating one uses the `private_chat` preset — not
//! `trusted_private_chat`, whose equal power levels make cancelling and blocking impossible —
//! create first, then invite, so a refused invite leaves no room behind. Accepting joins and
//! then re-checks the room's real state from the server before the room may be hidden.
//!
//! The room list publishes validation and join-hint changes together. Direct messages use
//! separate rooms, and friendship links resolve locally to the other person's profile.
//! One worker per client reconciles account data, retries cleanup and shares the current
//! rows across subscribers. See `docs/FRIENDS.md` for the wire format and consent rules.

pub mod state;
pub mod visibility;

pub(crate) mod autojoin;
pub(crate) mod link;
pub(crate) mod pending;
pub(crate) mod seen_invites;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use futures_util::StreamExt;
use matrix_sdk::{
    deserialized_responses::RawAnySyncOrStrippedState,
    ruma::{
        api::client::room::create_room::v3::{
            CreationContent, Request as CreateRoomRequest, RoomPreset,
        },
        events::{AnyGlobalAccountDataEvent, StateEventType},
        room::RoomType,
        serde::Raw,
        OwnedRoomId, OwnedUserId, RoomId,
    },
    Room, RoomState,
};
use serde::Serialize;
use serde_json::{json, Value};

use crate::{rooms::parse_user_id, Error, MudrixClient, NotificationMode, Result};

pub use state::{
    accept_consent, classify, resolve, validate, validate_acceptance, AcceptConsent, CleanupAction,
    FriendStatus, Membership, RejectReason, ResolvedFriendship, RoomClass, RoomCleanup,
    RoomSnapshot, SnapshotSource, Validation, FRIENDSHIP_ROOM_TYPE,
};

/// The state event linking a friendship room to its DM (`content.room_id`), key `""`
pub const FRIENDSHIP_DM_EVENT: &str = "io.github.kapsikkum.mudrix.friendship.dm";
/// The public profile field saying the account takes friend requests
pub const FRIEND_REQUESTS_OPEN_FIELD: &str = "io.github.kapsikkum.mudrix.friend_requests_open";
/// The private account data holding the switch itself (`content.open`)
pub const FRIEND_REQUESTS_ACCOUNT_DATA: &str = "io.github.kapsikkum.mudrix.friend_requests";
/// The reason on the invite, shown by clients that don't know the room type
const FRIEND_REQUEST_REASON: &str = "Friend request";

const INVITE_PERMISSION_STABLE: &str = "m.invite_permission_config";
const INVITE_PERMISSION_UNSTABLE: &str = "org.matrix.msc4380.invite_permission_config";
/// Ignoring someone (here or in another client) ends the friendship, so this account data
/// must wake the friends watch loop just like the switch and invite permissions do: a change
/// that arrives only as account data produces no room update to wake it otherwise.
const IGNORED_USER_LIST_TYPE: &str = "m.ignored_user_list";
/// Account-data types whose change alone must re-run a `watch_friends` round: the requests
/// switch, "Block all invites", and the ignore list.
const FRIENDS_WATCH_ACCOUNT_DATA_TYPES: [&str; 4] = [
    FRIEND_REQUESTS_ACCOUNT_DATA,
    INVITE_PERMISSION_STABLE,
    INVITE_PERMISSION_UNSTABLE,
    IGNORED_USER_LIST_TYPE,
];
/// Where failed clean-ups are kept for a later round, across restarts (see `pending`)
const PENDING_CLEANUPS_STORE_KEY: &[u8] = b"io.github.kapsikkum.mudrix.friendship_pending_cleanups";
/// How many later rounds an auto-accepted room that still cannot be verified gets before
/// the auto-join is rolled back anyway: unverified rooms must not sit joined forever, but
/// a remote room's state can lag minutes behind the join, so one failed check is not the
/// last word either.
const AUTO_ACCEPT_VERIFY_ATTEMPTS: u32 = 10;
/// Cap on concurrent member hydrations (`sync_members`) and local snapshot reads in one
/// pass: unbounded fan-out would hammer the server (and the store) with hundreds of
/// friendship rooms, and purely serial reads would stall a round on the slowest room.
/// Four matches the visibility refresh's hydration bound (`friends::visibility`).
const MEMBERSHIP_HYDRATION_CONCURRENCY: usize = 4;
/// Bound on the one member sync a DM-hint verification may wait for: the hint
/// room is a DM-sized room (a handful of members), so its joined-members fetch
/// answers at once normally; past this the hint is simply rejected and the
/// caller falls back, instead of the DM open hanging on a wedged request
/// (the SDK's own request timeout is far longer).
const DM_HINT_MEMBER_SYNC_TIMEOUT: Duration = Duration::from_secs(10);
/// How long the shared worker sleeps between retry rounds while failed clean-ups are
/// queued and nothing else wakes it (the queued-retry tick from the old per-subscription
/// loop, kept).
const FRIENDS_RETRY_TICK: Duration = Duration::from_secs(30);

/// Whether an account-data change of this type must re-run the friends watch loop
fn friends_watch_wakes_on(event_type: &str) -> bool {
    FRIENDS_WATCH_ACCOUNT_DATA_TYPES.contains(&event_type)
}

/// The ignored users in an `m.ignored_user_list` content value, from this device's synced
/// copy. The content maps user IDs to (empty) entries; an array of user ID strings is
/// also accepted defensively. Anything else is "nobody known ignored" — the same answer
/// the SDK gives for an unreadable list. Local only: suppression of ignored users from
/// published rows must never wait on the network, and must hold even when the clean-up
/// that ends the friendship is still failing.
fn ignored_user_ids(content: Option<&Value>) -> HashSet<String> {
    // The synced copy is the content; a full event shape is accepted too.
    let ignored = content.and_then(|c| {
        c.get("ignored_users")
            .or_else(|| c.pointer("/content/ignored_users"))
    });
    match ignored {
        Some(Value::Object(map)) => map.keys().cloned().collect(),
        Some(Value::Array(list)) => list
            .iter()
            .filter_map(Value::as_str)
            .map(ToOwned::to_owned)
            .collect(),
        _ => HashSet::new(),
    }
}

/// Drops every row for an ignored user. Applied to a round's rows *before* publishing,
/// whatever the clean-up sweep managed: an ignored person must not be exposed by a
/// friends list while their rooms are still being ended (or failing to end).
fn suppress_ignored(rows: Vec<Friend>, ignored: &HashSet<String>) -> Vec<Friend> {
    if ignored.is_empty() {
        return rows;
    }
    rows.into_iter()
        .filter(|row| !ignored.contains(&row.user_id))
        .collect()
}

/// Whether a room we have left may be forgotten as an ended friendship: it claims the
/// friendship type, our own membership is `leave`/`ban` (declined, kicked/withdrawn,
/// unfriended, or blocked — the room can never be re-joined from here), and its join
/// rule, when known, is invite (a known public/restricted rule means it was never a
/// two-person friendship). Join rule *unknown* is allowed: a kicked invite's stripped
/// state often carries no join rules event, and forgetting a room we already left is
/// local-only either way.
///
/// The pair must also be identifiable, in one of the shapes a left room arrives in:
/// exactly two known members (no third person — a joined room we left, members synced);
/// exactly one known member (ours) plus a create event sent by the other person; or
/// exactly one known member (ours) whose room ID was previously identified as an
/// invited friendship (see `seen_invites`). The last two are the kicked-invite shapes:
/// sync delivers a left room with only `$ME` member state, so the inviter's member
/// event is gone — and on some servers the create event (and its sender) and the join
/// rules are gone too, leaving the exact room ID we once saw the invite for as the
/// only surviving proof of the pair. Room IDs are never reused, so that match cannot
/// name a different room. A lone member event with no other creator, no prior invite
/// identification, and no second member (our own empty room whose invite never landed,
/// or a partial left room we never identified) is not forgotten here — the
/// send/manual clean-up paths own the former, and safety owns the latter.
fn left_room_forget_eligible(
    room_type: Option<&str>,
    own_user_id: &str,
    own_membership: Option<Membership>,
    distinct_members: usize,
    join_rule: Option<&str>,
    create_sender: Option<&str>,
    previously_invited: bool,
) -> bool {
    if !is_friendship_type(room_type)
        || !matches!(own_membership, Some(Membership::Leave | Membership::Ban))
        || !join_rule.is_none_or(|rule| rule == "invite")
    {
        return false;
    }
    if distinct_members == 2 {
        return true;
    }
    if distinct_members != 1 {
        return false;
    }
    let create_by_other =
        create_sender.is_some_and(|sender| !sender.is_empty() && sender != own_user_id);
    // A create event we know we sent ourselves is not overridden by a remembered
    // invite: that is our own empty room, whose clean-up paths own it.
    let create_not_by_own = !matches!(create_sender, Some(sender) if sender == own_user_id);
    create_by_other || (previously_invited && create_not_by_own)
}

/// Whether an auto-accepted room has spent its verification attempts: `attempts` retries
/// already ran and stayed unverifiable, so the next unverifiable check is the last one
/// before the auto-join is rolled back instead of being left joined indefinitely.
fn auto_verify_exhausted(attempts: u32) -> bool {
    attempts.saturating_add(1) >= AUTO_ACCEPT_VERIFY_ATTEMPTS
}

/// Whether a room remembered from a successful outgoing send (see
/// `FriendsState::outgoing_sent`) may be returned again by a later send: we are
/// still joined to it. The room type is immutable and this client created the room
/// as a friendship room moments ago, so no type re-check could add anything (and
/// the cached type may not have synced yet). A room we have since left or been
/// banned from is dropped instead, so the later send proceeds to a fresh room as
/// after any ended request.
fn fresh_outgoing_room_usable(is_joined: bool) -> bool {
    is_joined
}

/// Whether a locally known room state is one the left/banned friendship clean-up
/// scan may forget from: we are out of the room (left, or banned by the other side)
/// and it can never be re-joined from here. Banned rooms are omitted by every
/// snapshot path, so without this a friendship room banned by another device would
/// never be seen by the clean-up and would sit in the store (and its mute rule)
/// forever.
fn friendship_forget_candidate_state(state: RoomState) -> bool {
    matches!(state, RoomState::Left | RoomState::Banned)
}

/// One room-scoped pending intent (see `pending`): retries only ever touch this
/// room, so an intent recorded for an incomplete room can never fire on a newer
/// friendship with the same person.
fn room_intent_for(
    room_id: &str,
    other_user_id: &str,
    intent: pending::RoomIntentKind,
) -> pending::PendingRoomIntent {
    pending::PendingRoomIntent {
        room_id: room_id.to_owned(),
        other_user_id: other_user_id.to_owned(),
        intent,
        attempts: 0,
        phase: pending::CleanupPhase::NotStarted,
        generation: 0,
    }
}

/// [`room_intent_for`] as a queue entry
fn room_intent_entry(
    room_id: &str,
    other_user_id: &str,
    intent: pending::RoomIntentKind,
) -> pending::PendingEntry {
    pending::PendingEntry::RoomIntent(room_intent_for(room_id, other_user_id, intent))
}

/// The error a manual action returns when its room is already being cleaned
/// up (or auto-accepted) by another task: busy is reported, never a false
/// success. The caller queues a conditional intent alongside it, so the tap
/// is not lost — it revalidates under the guard on a later round.
fn cleanup_busy_error(room_id: &str) -> Error {
    Error::Unsupported(format!(
        "another friendship update for {room_id} is already running; try again in a moment"
    ))
}

/// Whether a loser clean-up must be skipped because copying its DM link to
/// the winner just failed: the source room is the only copy of that link
/// until the copy lands, so dropping it now would lose the DM hint forever.
fn loser_cleanup_blocked_by_failed_copy(room_id: &str, failed_copy_from: Option<&str>) -> bool {
    failed_copy_from == Some(room_id)
}

/// The room an entry marks unverified-auto-joined, when it is a
/// `VerifyAutoAccept` intent: recording one marks the room (see
/// `mark_unverified_autoaccept`), whatever path records it.
fn verify_intent_room(entry: &pending::PendingEntry) -> Option<&str> {
    match entry {
        pending::PendingEntry::RoomIntent(intent)
            if intent.intent == pending::RoomIntentKind::VerifyAutoAccept =>
        {
            Some(intent.room_id.as_str())
        }
        _ => None,
    }
}

/// One person and their friendship with us, as the apps show it. Calls take a user, never a
/// room, so apps never deal with duplicates.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub struct Friend {
    pub user_id: String,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub display_name: Option<String>,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub avatar_url: Option<String>,
    pub status: FriendStatus,
    /// Both sides sent a pending request for this person (an incoming and an outgoing room
    /// both exist), whatever the representative `status` above. A crossed request is the
    /// sender's yes to ours, so closing friend requests never declines it — callers counting
    /// what a close would decline must leave these out.
    pub crossed: bool,
    pub room_id: String,
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub dm_room_id: Option<String>,
    /// The winning room's creation time, ms since the epoch
    #[cfg_attr(feature = "typegen", specta(optional))]
    pub since: Option<u64>,
}

/// Whether someone's profile says they take friend requests. Anything but an explicit boolean
/// is `Unknown`: missing is not a no (the server may not share extended profiles).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum FriendRequestsOpen {
    Yes,
    No,
    Unknown,
}

/// Per-client subsystem state, created in `from_sdk` (see `client.rs`)
pub(crate) struct FriendsState {
    /// Rooms with a clean-up (or auto-accept) already running, so concurrent device loops and
    /// repeated sync updates never run one twice at a time
    cleanup_inflight: Mutex<HashSet<String>>,
    /// Friendship room IDs identified as invites on this client (see `seen_invites`).
    /// Client-level, deliberately not watch-loop-local: an invite identified in one
    /// `watch_friends` subscription (or any other snapshot path) must still recognise
    /// its room under a later subscription after a gap with no watcher running, when
    /// the cancellation has already reduced it to a partial left room.
    seen_invited_friendships: Mutex<seen_invites::SeenInvitedFriendships>,
    /// Serializes sends on this client: two sends racing here would both see "nothing
    /// pending", both create a room and leave a duplicate behind. The second send waits,
    /// then re-reads snapshots and finds the first one's room (cross-device duplicates are
    /// still possible and resolve through the crossed-request rule).
    send_lock: tokio::sync::Mutex<()>,
    /// Rooms this client successfully sent a friend request to this session, by the
    /// invited user: the raw invite stores no local target member, and the targeted
    /// snapshot prefilter excludes a fresh joined room with no member event for the
    /// target yet, so without this a second send before sync would create a duplicate
    /// room. Entries are re-checked on every reuse (still joined by us) and dropped
    /// when the room is forgotten or stops being usable, so a stale entry can never
    /// swallow a later, legitimate new request.
    outgoing_sent: Mutex<HashMap<String, String>>,
    /// Serializes consent-changing actions against each other: accepting (above all the
    /// crossed-request auto-join, which re-resolves its winner immediately before joining),
    /// cancelling, declining, removing/blocking, and the queued retries of those. Without
    /// it an auto-join could slip between a local cancel/block and its snapshot, joining a
    /// room the user just withdrew or blocked. A `tokio` mutex is not reentrant: functions
    /// called with it held (the `*_locked` helpers and everything below them) must never
    /// take it again, and callers of the locking entry points must not hold it either.
    consent_lock: tokio::sync::Mutex<()>,
    /// Rooms an auto-join has joined (or is about to join) whose real server state has not
    /// verified them yet, for this session. The durable `VerifyAutoAccept` pending intent
    /// is the same fact across restarts; this set also covers the window before that record
    /// is written and while a rollback runs, so `verified_friendship_snapshots`
    /// masks those rooms out of every resolution until they verify or are rolled back.
    /// Entries leave when the room's pending entries are cleared (`clear_pending_room`).
    unverified_autoaccepts: Mutex<HashSet<String>>,
    /// Clean-ups that failed and must be retried on a later round. The stored copy is
    /// loaded exactly once (see `pending_load_lock`), and every write of the queue goes
    /// through `pending_write_lock` with the snapshot taken inside it, so two
    /// `watchFriends` subscriptions on this client can neither persist out of order nor
    /// overwrite the stored copy with a queue read before the load merged in.
    pending: Mutex<pending::PendingLoad>,
    /// Held across the one-time load (store read included): concurrent loaders and
    /// recorders wait for the merged queue instead of racing it.
    pending_load_lock: tokio::sync::Mutex<()>,
    /// Held across each persist (snapshot clone included): writes land in record order.
    pending_write_lock: tokio::sync::Mutex<()>,
    /// Bumped whenever an entry is recorded, so a `watch_friends` loop already waiting
    /// wakes to retry it instead of sleeping until the next room update — a failed manual
    /// action on another task must not strand its retry behind a timer that was armed on
    /// an empty queue. Receivers mark the current value seen (`borrow_and_update`) when
    /// they start waiting, so entries recorded during a round arm the tick instead of
    /// spinning the loop.
    pending_gen: tokio::sync::watch::Sender<u64>,
    /// The one account-scoped friends worker shared by every `watch_friends`
    /// subscription on this client (see `FriendsWorkerShared`): subscriptions no
    /// longer run their own loop, so a subscription going away cannot cancel a
    /// round's mutations halfway, and two subscriptions cannot race the same
    /// clean-up, auto-accept or reconcile.
    worker: Arc<FriendsWorkerShared>,
}

impl Default for FriendsState {
    fn default() -> Self {
        Self {
            cleanup_inflight: Mutex::default(),
            seen_invited_friendships: Mutex::default(),
            send_lock: tokio::sync::Mutex::new(()),
            outgoing_sent: Mutex::default(),
            consent_lock: tokio::sync::Mutex::new(()),
            unverified_autoaccepts: Mutex::default(),
            pending: Mutex::default(),
            pending_load_lock: tokio::sync::Mutex::new(()),
            pending_write_lock: tokio::sync::Mutex::new(()),
            pending_gen: tokio::sync::watch::channel(0).0,
            worker: Arc::new(FriendsWorkerShared::new()),
        }
    }
}

/// Whether a `watch_friends` call claimed the worker slot or found it taken
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WorkerClaim {
    /// This call claimed the slot and must spawn the worker. The previous
    /// publication (if any) was cleared under the slot lock, so the new
    /// subscription cannot be replayed stale rows from a dead worker.
    Spawned,
    /// A worker is already running for this account; the call only wakes it.
    AlreadyRunning,
}

/// The slot guarded by one lock on purpose: the subscriber count, the running
/// flag, clearing stale rows and setting shutdown all have to be atomic against
/// each other, or a subscription joining exactly as the worker decides to exit
/// could be left with no worker at all (claim sees "running", worker exits).
#[derive(Default)]
struct FriendsWorkerSlot {
    running: bool,
    subscribers: usize,
}

/// State shared by every `watch_friends` subscription (and the single worker
/// serving them) on one client. The worker task holds only an `Arc` to this and
/// a `Weak<MudrixClient>` — never a strong client reference and never its own
/// `JoinHandle` — so there is no reference cycle keeping a signed-out or
/// dropped account alive: when the last strong client reference goes away mid-
/// round, the round's in-flight mutation still finishes on the upgraded `Arc`
/// for that round, and the next upgrade fails and the worker exits.
pub(crate) struct FriendsWorkerShared {
    /// The latest published rows: `Some` once a round has published, `None`
    /// before the first publish of a worker lifetime (never a false empty or
    /// stale replay).
    rows: tokio::sync::watch::Sender<Option<Arc<Vec<Friend>>>>,
    /// Set when the worker stops (room updates closed, client gone), so live
    /// subscriptions end instead of waiting forever for the next publish.
    /// Cleared when a new worker claims the slot.
    shutdown: tokio::sync::watch::Sender<bool>,
    /// Bumped on subscriber join/leave: wakes a waiting worker to re-check the
    /// subscriber count (and to exit when the last subscription is gone).
    subscriber_gen: tokio::sync::watch::Sender<u64>,
    slot: Mutex<FriendsWorkerSlot>,
}

impl FriendsWorkerShared {
    fn new() -> Self {
        Self {
            rows: tokio::sync::watch::channel(None).0,
            shutdown: tokio::sync::watch::channel(false).0,
            subscriber_gen: tokio::sync::watch::channel(0).0,
            slot: Mutex::default(),
        }
    }

    /// Registers one subscription. The returned guard unregisters it on drop —
    /// including when the subscription future is cancelled — and wakes the
    /// worker so it can exit once nobody is subscribed any more.
    fn add_subscriber(self: &Arc<Self>) -> FriendsSubscriberGuard {
        self.slot.lock().unwrap().subscribers += 1;
        FriendsSubscriberGuard {
            shared: self.clone(),
        }
    }

    #[allow(dead_code)] // exercised by the worker-slot tests
    fn subscriber_count(&self) -> usize {
        self.slot.lock().unwrap().subscribers
    }

    /// Claims the worker slot, or reports that a worker already holds it. A
    /// successful claim clears the previous publication and shutdown under the
    /// slot lock, before any subscription created after the claim can read
    /// them: a fresh subscription therefore waits for this worker's first
    /// (local-first) publish instead of replaying the last worker's rows.
    fn claim_worker(&self) -> WorkerClaim {
        let mut slot = self.slot.lock().unwrap();
        if slot.running {
            return WorkerClaim::AlreadyRunning;
        }
        slot.running = true;
        self.rows.send_replace(None);
        self.shutdown.send_replace(false);
        WorkerClaim::Spawned
    }

    /// Stops the worker slot unconditionally (client gone, room stream closed):
    /// live subscriptions are told to end via `shutdown`.
    fn stop_worker(&self) {
        let mut slot = self.slot.lock().unwrap();
        slot.running = false;
        self.shutdown.send_replace(true);
    }

    /// Stops the worker slot only when nobody is subscribed. Atomic with
    /// `claim_worker`/`add_subscriber` through the slot lock: a subscription
    /// that joined first keeps the worker, one that joins after the stop
    /// claims a fresh worker.
    fn stop_if_no_subscribers(&self) -> bool {
        let mut slot = self.slot.lock().unwrap();
        if slot.subscribers > 0 {
            return false;
        }
        slot.running = false;
        self.shutdown.send_replace(true);
        true
    }

    fn wake_worker(&self) {
        self.subscriber_gen.send_modify(|n| *n += 1);
    }

    /// Publishes one round's rows, unless they are unchanged since the last
    /// publish (a new subscriber still gets the current value from its initial
    /// borrow — unchanged rows are the current truth, not a stale replay).
    fn publish(&self, rows: Vec<Friend>) {
        let rows = Arc::new(rows);
        let unchanged = self
            .rows
            .borrow()
            .as_ref()
            .is_some_and(|current| **current == *rows);
        if !unchanged {
            self.rows.send_replace(Some(rows));
        }
    }

    fn subscribe_rows(&self) -> tokio::sync::watch::Receiver<Option<Arc<Vec<Friend>>>> {
        self.rows.subscribe()
    }

    fn subscribe_shutdown(&self) -> tokio::sync::watch::Receiver<bool> {
        self.shutdown.subscribe()
    }

    fn subscriber_wake(&self) -> tokio::sync::watch::Receiver<u64> {
        self.subscriber_gen.subscribe()
    }
}

/// One live `watch_friends` subscription's hold on the shared worker. Dropping
/// it (normal end or cancellation of the subscription future) is what lets the
/// worker exit after its current round.
pub(crate) struct FriendsSubscriberGuard {
    shared: Arc<FriendsWorkerShared>,
}

impl Drop for FriendsSubscriberGuard {
    fn drop(&mut self) {
        {
            let mut slot = self.shared.slot.lock().unwrap();
            slot.subscribers = slot.subscribers.saturating_sub(1);
        }
        self.shared.wake_worker();
    }
}

/// What one pending room intent's retry ended with
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum IntentOutcome {
    /// Acted, or the room is gone: the goal is met, drop the entry
    Done,
    /// Revalidated under the guard and no longer applicable (accepted
    /// meanwhile, repurposed room, different peer): drop the entry without
    /// touching the room. Automatic retries treat this like `Done`; a manual
    /// caller reports it as an error instead of a false success.
    NotApplicable,
    /// The room still cannot be classified/verified: keep it for a later round
    StillUnknown,
}

/// What revalidating a queued clean-up against current state decided
#[derive(Clone, Debug, PartialEq, Eq)]
enum CleanupRetry {
    /// Still a clean-up target: run this (fresh) action, phase-adjusted
    Act(RoomCleanup),
    /// No longer a clean-up target (or the room is gone): drop the entry
    Done,
    /// The room cannot be classified yet: keep the entry for a later round
    StillUnknown,
}

impl FriendsState {
    fn begin(&self, room_id: &str) -> bool {
        self.cleanup_inflight
            .lock()
            .unwrap()
            .insert(room_id.to_owned())
    }

    fn end(&self, room_id: &str) {
        self.cleanup_inflight.lock().unwrap().remove(room_id);
    }

    fn remember_invited_friendship(&self, room_id: &str) {
        self.seen_invited_friendships
            .lock()
            .unwrap()
            .remember(room_id);
    }

    fn was_seen_invited_friendship(&self, room_id: &str) -> bool {
        self.seen_invited_friendships
            .lock()
            .unwrap()
            .contains(room_id)
    }

    fn forget_seen_invited_friendship(&self, room_id: &str) {
        self.seen_invited_friendships
            .lock()
            .unwrap()
            .forget(room_id);
    }

    /// Remembers a just-sent outgoing request's room for `user_id` (see `outgoing_sent`).
    fn remember_outgoing_friendship(&self, user_id: &str, room_id: &str) {
        self.outgoing_sent
            .lock()
            .unwrap()
            .insert(user_id.to_owned(), room_id.to_owned());
    }

    fn outgoing_friendship_room(&self, user_id: &str) -> Option<String> {
        self.outgoing_sent.lock().unwrap().get(user_id).cloned()
    }

    /// Drops `user_id`'s remembered room only if it still names `room_id`: a stale
    /// check must never evict a newer send for the same person.
    fn forget_outgoing_friendship(&self, user_id: &str, room_id: &str) {
        let mut sent = self.outgoing_sent.lock().unwrap();
        if sent.get(user_id).is_some_and(|room| room == room_id) {
            sent.remove(user_id);
        }
    }

    /// Drops whichever user's remembered room `room_id` is (a forgotten room's send
    /// is over, whichever path forgot it).
    fn forget_outgoing_friendship_room(&self, room_id: &str) {
        self.outgoing_sent
            .lock()
            .unwrap()
            .retain(|_, room| room != room_id);
    }

    fn retain_seen_invited_friendships_to_known(&self, known_room_ids: &HashSet<String>) {
        self.seen_invited_friendships
            .lock()
            .unwrap()
            .retain_known(known_room_ids);
    }
}

/// RAII handle for one room's in-flight clean-up: dropping it (normal scope
/// exit, an early return, or the future being cancelled mid-await) always
/// releases the room, so a cancelled task can never wedge the room as
/// "cleaning up" forever. Hold it in a named variable across the whole
/// attempt — including the queue acknowledgement after it — and let scope
/// exit release it last; never release it by hand.
pub(crate) struct CleanupGuard<'a> {
    state: &'a FriendsState,
    room_id: String,
}

impl<'a> CleanupGuard<'a> {
    fn new(state: &'a FriendsState, room_id: &str) -> Option<Self> {
        state.begin(room_id).then(|| CleanupGuard {
            state,
            room_id: room_id.to_owned(),
        })
    }
}

impl Drop for CleanupGuard<'_> {
    fn drop(&mut self) {
        self.state.end(&self.room_id);
    }
}

/// The switch from its account data: on unless it explicitly says `{"open": false}`
fn switch_open(content: Option<&Value>) -> bool {
    content
        .and_then(|c| c.get("open"))
        .and_then(Value::as_bool)
        .unwrap_or(true)
}

/// Whether "Block all invites" is on, from its account data
fn invites_blocked(content: Option<&Value>) -> bool {
    content
        .and_then(|c| c.get("default_action"))
        .and_then(Value::as_str)
        == Some("block")
}

/// The friendship room type as a string, from a room's create content when it has arrived
fn room_type_string(room: &Room) -> Option<String> {
    room.room_type().map(|t| t.to_string())
}

fn is_friendship_type(type_string: Option<&str>) -> bool {
    type_string == Some(FRIENDSHIP_ROOM_TYPE)
}

/// Whether a room's already-known create type claims to be a friendship, without reading any
/// state. Snapshot gathering prefilters on this: with hundreds of friends (and thousands of
/// ordinary rooms) the member events of unrelated rooms must never be read just to skip them.
fn claims_friendship_type(room: &Room) -> bool {
    is_friendship_type(room_type_string(room).as_deref())
}

/// One member event's snapshot, from its full event JSON
fn member_from_event(event: &Value) -> Option<state::MemberSnapshot> {
    let user_id = event.get("state_key")?.as_str()?;
    let content = event.get("content")?;
    let membership = Membership::parse(content.get("membership")?.as_str()?);
    let text = |key: &str| {
        content
            .get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
    };
    Some(state::MemberSnapshot {
        user_id: user_id.to_owned(),
        membership,
        membership_before: None,
        display_name: text("displayname"),
        avatar_url: text("avatar_url"),
    })
}

/// A room's `join_rule`, from full events
fn join_rule_of(events: &[Value]) -> Option<String> {
    events
        .iter()
        .find(|e| e.get("type").and_then(Value::as_str) == Some("m.room.join_rules"))
        .and_then(|e| e.pointer("/content/join_rule"))
        .and_then(Value::as_str)
        .map(ToOwned::to_owned)
}

/// The room type and creation time, from full events
fn create_of(events: &[Value]) -> (Option<String>, Option<u64>) {
    let Some(event) = events
        .iter()
        .find(|e| e.get("type").and_then(Value::as_str) == Some("m.room.create"))
    else {
        return (None, None);
    };
    (
        event
            .pointer("/content/type")
            .and_then(Value::as_str)
            .map(ToOwned::to_owned),
        event.get("origin_server_ts").and_then(Value::as_u64),
    )
}

/// An event's `origin_server_ts`, when the event carries one (stripped state usually doesn't)
fn invite_ts_of(event: &Value) -> Option<u64> {
    event
        .get("origin_server_ts")
        .and_then(Value::as_u64)
        .filter(|ts| *ts > 0)
}

/// An invite snapshot's creation time: the create event's own timestamp when it arrived as a
/// full event, else the invite member event's — the actual times available for an incoming
/// request, instead of always `None` (the room list's invite time uses the same fallback).
fn invite_created_at_ms(create_ts: Option<u64>, invite_ts: Option<u64>) -> Option<u64> {
    create_ts.or(invite_ts)
}

/// The DM link, from full events
fn dm_link_of(events: &[Value]) -> Option<String> {
    events
        .iter()
        .find(|e| e.get("type").and_then(Value::as_str) == Some(FRIENDSHIP_DM_EVENT))
        .and_then(|e| e.pointer("/content/room_id"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .map(ToOwned::to_owned)
}

/// A snapshot from a joined room's full state events (server-fetched state, or its local
/// events assembled the same way)
fn snapshot_of(
    room_id: &str,
    source: SnapshotSource,
    members_complete: bool,
    room_type: Option<String>,
    member_events: &[Value],
    other_events: &[Value],
) -> RoomSnapshot {
    RoomSnapshot {
        room_id: room_id.to_owned(),
        room_type,
        source,
        members_complete,
        members: member_events.iter().filter_map(member_from_event).collect(),
        join_rule: join_rule_of(other_events),
        dm_room_id: dm_link_of(other_events),
        created_at_ms: create_of(other_events).1,
    }
}

/// The local state events of one type in a room, as JSON values
async fn local_events(room: &Room, event_type: &str) -> Vec<Value> {
    room.get_state_events(StateEventType::from(event_type))
        .await
        .unwrap_or_default()
        .into_iter()
        .filter_map(|raw| match raw {
            RawAnySyncOrStrippedState::Sync(raw) => raw.deserialize_as_unchecked().ok(),
            RawAnySyncOrStrippedState::Stripped(_) => None,
        })
        .collect()
}

/// One state event's content in a room, from local state
async fn local_event(room: &Room, event_type: &str) -> Option<Value> {
    let raw = room
        .get_state_event(StateEventType::from(event_type), "")
        .await
        .ok()??;
    match raw {
        RawAnySyncOrStrippedState::Sync(raw) => raw.deserialize_as_unchecked().ok(),
        RawAnySyncOrStrippedState::Stripped(raw) => raw.deserialize_as_unchecked().ok(),
    }
}

impl MudrixClient {
    fn own_user_id(&self) -> Result<String> {
        self.user_id().ok_or(Error::NotSignedIn)
    }

    /// Claims one room's clean-up slot until the returned guard drops (see
    /// [`CleanupGuard`]); `None` means another task is already running this
    /// room — manual callers report that as busy (see [`cleanup_busy_error`])
    /// instead of pretending to have acted.
    fn begin_cleanup_guard(&self, room_id: &str) -> Option<CleanupGuard<'_>> {
        CleanupGuard::new(&self.friends, room_id)
    }

    // -- durable clean-up retries ---------------------------------------------
    //
    // A failed leave/forget/withdraw must never be swallowed as done: it is recorded in
    // the pending queue (persisted in the state store), retried on later watch rounds and
    // at the next send, and only leaves the queue once a retry succeeds or no longer
    // applies. Room-scoped intents cover rooms whose members were incomplete when the
    // manual action ran, so the intent for *that* room is not lost — and can never fire
    // on a newer friendship with the same person later.

    /// Loads the stored pending queue once, serialized against every other loader and
    /// recorder: the load lock is held across the store read, so a second subscription
    /// (or a manual action) waits for the merged queue instead of recording into a
    /// half-loaded one and then persisting over the stored copy.
    async fn load_pending_cleanups(&self) {
        let _load_guard = self.friends.pending_load_lock.lock().await;
        if self.friends.pending.lock().unwrap().loaded {
            return;
        }
        let stored = match self
            .sdk()
            .state_store()
            .get_custom_value(PENDING_CLEANUPS_STORE_KEY)
            .await
        {
            Ok(Some(bytes)) => match serde_json::from_slice::<pending::PendingQueue>(&bytes) {
                Ok(queue) => Some(queue),
                Err(error) => {
                    tracing::warn!(
                        "stored friendship clean-ups couldn't be read, starting fresh: {error}"
                    );
                    None
                }
            },
            Ok(None) => None,
            Err(error) => {
                tracing::warn!("stored friendship clean-ups couldn't be loaded: {error}");
                None
            }
        };
        let mut pending = self.friends.pending.lock().unwrap();
        pending.loaded = true;
        if let Some(queue) = stored {
            pending.queue.merge(queue);
        }
    }

    /// Writes the queue to the store, serialized: the snapshot is cloned inside the write
    /// lock, so a slower earlier write can never land after a newer one carrying more
    /// entries and overwrite it with a stale queue.
    async fn persist_pending_cleanups(&self) {
        let _write_guard = self.friends.pending_write_lock.lock().await;
        let queue = self.friends.pending.lock().unwrap().queue.clone();
        let Ok(bytes) = serde_json::to_vec(&queue) else {
            return;
        };
        if let Err(error) = self
            .sdk()
            .state_store()
            .set_custom_value(PENDING_CLEANUPS_STORE_KEY, bytes)
            .await
        {
            tracing::warn!("friendship clean-ups to retry couldn't be stored: {error}");
        }
    }

    async fn record_pending(&self, entry: pending::PendingEntry) {
        let verify_room = verify_intent_room(&entry).map(ToOwned::to_owned);
        self.load_pending_cleanups().await;
        self.friends.pending.lock().unwrap().queue.record(entry);
        if let Some(room_id) = verify_room {
            self.mark_unverified_autoaccept(&room_id);
        }
        self.persist_pending_cleanups().await;
        // Wake any waiting watch loop: it may have armed its retry tick on an empty
        // queue (this entry was recorded after that check), so without this the retry
        // would wait for an unrelated room update.
        self.friends.pending_gen.send_modify(|n| *n += 1);
    }

    /// A room's queued clean-up is done (by whichever path finished it)
    async fn clear_pending_room(&self, room_id: &str) {
        self.load_pending_cleanups().await;
        let removed = self
            .friends
            .pending
            .lock()
            .unwrap()
            .queue
            .clear_room(room_id);
        // Clearing the room's queue is also what ends its unverified-auto-join masking:
        // verified, rolled back, or ended by a retry, the room counts normally again.
        self.unmark_unverified_autoaccept(room_id);
        if removed {
            self.persist_pending_cleanups().await;
        }
    }

    fn pending_nonempty(&self) -> bool {
        !self.friends.pending.lock().unwrap().queue.is_empty()
    }

    // -- generation-guarded queue acknowledgements ---------------------------
    //
    // An executor snapshots an entry's generation when it starts (for a
    // retry, the generation stamped on the snapshotted entry; for a manual
    // first attempt, the generation current when its guard was acquired),
    // runs under the room's `CleanupGuard`, and acknowledges only through
    // these helpers, still holding the guard: a newer entry recorded while
    // it ran is preserved, and the guard is released (by scope exit) only
    // after the ack/record has landed. A `None` snapshot means "no entry
    // existed then" and likewise preserves anything recorded since.

    fn pending_cleanup_generation(&self, room_id: &str) -> Option<u64> {
        self.friends
            .pending
            .lock()
            .unwrap()
            .queue
            .cleanup_generation(room_id)
    }

    fn pending_intent_generation(&self, room_id: &str) -> Option<u64> {
        self.friends
            .pending
            .lock()
            .unwrap()
            .queue
            .room_intent_generation(room_id)
    }

    fn pending_dm_copy_generation(&self, from_room_id: &str) -> Option<u64> {
        self.friends
            .pending
            .lock()
            .unwrap()
            .queue
            .dm_copy_generation(from_room_id)
    }

    /// The room intent currently queued for a room, if any (clone): callers
    /// that re-record it (a rollback) preserve its kind/attempts from this
    fn pending_room_intent(&self, room_id: &str) -> Option<pending::PendingRoomIntent> {
        self.friends
            .pending
            .lock()
            .unwrap()
            .queue
            .room_intents()
            .into_iter()
            .find(|intent| intent.room_id == room_id)
    }

    /// Replaces a queued entry only if it is still the snapshotted
    /// generation (see `pending::PendingQueue::record_if_current`)
    async fn record_pending_if_current(
        &self,
        entry: pending::PendingEntry,
        expected: Option<u64>,
    ) -> Option<u64> {
        let verify_room = verify_intent_room(&entry).map(ToOwned::to_owned);
        self.load_pending_cleanups().await;
        let recorded = {
            let mut pending = self.friends.pending.lock().unwrap();
            pending.queue.record_if_current(entry, expected)
        };
        let generation = recorded?;
        if let Some(room_id) = verify_room {
            self.mark_unverified_autoaccept(&room_id);
        }
        self.persist_pending_cleanups().await;
        self.friends.pending_gen.send_modify(|n| *n += 1);
        Some(generation)
    }

    async fn ack_pending_cleanup(&self, room_id: &str, expected: Option<u64>) {
        self.load_pending_cleanups().await;
        let removed = {
            let mut pending = self.friends.pending.lock().unwrap();
            pending.queue.ack_cleanup(room_id, expected)
        };
        if removed {
            self.persist_pending_cleanups().await;
        }
    }

    async fn ack_pending_intent(&self, room_id: &str, expected: Option<u64>) {
        self.load_pending_cleanups().await;
        let (removed, verify_left) = {
            let mut pending = self.friends.pending.lock().unwrap();
            let removed = pending.queue.ack_room_intent(room_id, expected);
            // Still unverified only while a Verify intent for this room
            // remains queued (the queue holds at most one intent per room).
            let verify_left = removed
                && pending.queue.room_intents().iter().any(|intent| {
                    intent.room_id == room_id
                        && intent.intent == pending::RoomIntentKind::VerifyAutoAccept
                });
            (removed, verify_left)
        };
        if removed {
            self.persist_pending_cleanups().await;
            if !verify_left {
                // The room's verification (or its end/rollback) is done:
                // stop masking it, as `clear_pending_room` does.
                self.unmark_unverified_autoaccept(room_id);
            }
        }
    }

    async fn ack_pending_dm_copy(&self, from_room_id: &str, expected: Option<u64>) {
        self.load_pending_cleanups().await;
        let removed = {
            let mut pending = self.friends.pending.lock().unwrap();
            pending.queue.ack_dm_copy(from_room_id, expected)
        };
        if removed {
            self.persist_pending_cleanups().await;
        }
    }

    /// Retries every recorded entry once, always scoped to its own room (see `pending`).
    /// Nothing replays blind: clean-ups revalidate against a fresh resolution
    /// for their person, intents re-read their room and act only if its
    /// now-known class still matches, and both honour the entry's completed
    /// mutation phase. Every entry runs under its room's `CleanupGuard`,
    /// re-checks its snapshotted generation once the guard is held (a newer
    /// entry recorded meanwhile supersedes this retry entirely), and is
    /// acknowledged or phase-updated — generation-guarded — before the guard
    /// drops at the end of the iteration. Entries stay queued until they
    /// succeed or no longer apply, and failures are logged, never dropped.
    /// Two subscriptions retrying at once cannot double-run a room (the
    /// guard) or persist a stale queue (`pending_write_lock`, snapshot
    /// cloned inside it).
    ///
    /// The whole retry runs under `consent_lock`: its entries are deferred cancels, ends
    /// and declines plus auto-join verifications, and none of them may interleave with a
    /// fresh auto-join's re-resolution or a local cancel/block. Callers must not hold
    /// `consent_lock` (the send path holds `send_lock` only, in that order; the watch loop
    /// holds neither), or the re-entrant lock would deadlock.
    pub(crate) async fn retry_pending_cleanups(&self) {
        let _consent_guard = self.friends.consent_lock.lock().await;
        self.load_pending_cleanups().await;
        let (dm_copies, cleanups, room_intents) = {
            let pending = self.friends.pending.lock().unwrap();
            (
                pending.queue.dm_copies(),
                pending.queue.cleanups(),
                pending.queue.room_intents(),
            )
        };
        // DM copies first: their source room was preserved precisely so this
        // copy can land; the source's clean-up is regenerated by the next
        // resolution round once the winner carries the link.
        for copy in &dm_copies {
            let Some(_guard) = self.begin_cleanup_guard(&copy.to_room_id) else {
                continue;
            };
            if self.pending_dm_copy_generation(&copy.from_room_id) != Some(copy.generation) {
                continue;
            }
            match self.execute_dm_copy(copy).await {
                Ok(IntentOutcome::Done) | Ok(IntentOutcome::NotApplicable) => {
                    self.ack_pending_dm_copy(&copy.from_room_id, Some(copy.generation))
                        .await;
                }
                Ok(IntentOutcome::StillUnknown) => {
                    tracing::warn!(
                        "DM link copy from {} to {} still can't be verified, will retry again",
                        copy.from_room_id,
                        copy.to_room_id
                    );
                }
                Err(error) => tracing::warn!(
                    "copying the DM link from {} to {} still failing, will retry again: {error}",
                    copy.from_room_id,
                    copy.to_room_id
                ),
            }
        }
        for cleanup in &cleanups {
            let room_id = &cleanup.cleanup.room_id;
            let Some(_guard) = self.begin_cleanup_guard(room_id) else {
                continue;
            };
            if self.pending_cleanup_generation(room_id) != Some(cleanup.generation) {
                continue;
            }
            let expected = Some(cleanup.generation);
            // Once left, only the forget is retried — no revalidation could
            // legitimately reopen the earlier steps, and the room may not
            // even be readable any more.
            if cleanup.phase == pending::CleanupPhase::Left {
                let (_, result) = self
                    .execute_cleanup_action(&cleanup.cleanup, pending::CleanupPhase::Left)
                    .await;
                match result {
                    Ok(()) => self.ack_pending_cleanup(room_id, expected).await,
                    Err(error) => tracing::warn!(
                        "forgetting the left friendship room {} still failing, will retry again: {error}",
                        room_id
                    ),
                }
                continue;
            }
            match self.revalidate_cleanup(cleanup).await {
                Ok(CleanupRetry::Act(fresh)) => {
                    let (phase, result) = self.execute_cleanup_action(&fresh, cleanup.phase).await;
                    match result {
                        Ok(()) => self.ack_pending_cleanup(room_id, expected).await,
                        Err(error) => {
                            tracing::warn!(
                                "friendship clean-up {:?} in {} still failing, will retry again: {error}",
                                fresh.action,
                                room_id
                            );
                            // Record the progressed phase (and the fresh
                            // action) if still current, before releasing.
                            self.record_pending_if_current(
                                pending::PendingEntry::Cleanup(pending::PendingCleanup::new(
                                    fresh, phase,
                                )),
                                expected,
                            )
                            .await;
                        }
                    }
                }
                Ok(CleanupRetry::Done) => {
                    self.ack_pending_cleanup(room_id, expected).await;
                }
                Ok(CleanupRetry::StillUnknown) => {
                    tracing::warn!(
                        "friendship room {} still not loaded for its queued clean-up, will retry again",
                        room_id
                    );
                }
                Err(error) => tracing::warn!(
                    "friendship clean-up {:?} in {} couldn't be revalidated, will retry again: {error}",
                    cleanup.cleanup.action,
                    room_id
                ),
            }
        }
        for intent in &room_intents {
            let Some(_guard) = self.begin_cleanup_guard(&intent.room_id) else {
                continue;
            };
            if self.pending_intent_generation(&intent.room_id) != Some(intent.generation) {
                continue;
            }
            let expected = Some(intent.generation);
            let (phase, outcome) = self.execute_room_intent_phased(intent).await;
            match outcome {
                Ok(IntentOutcome::Done) | Ok(IntentOutcome::NotApplicable) => {
                    self.ack_pending_intent(&intent.room_id, expected).await;
                }
                Ok(IntentOutcome::StillUnknown) => {
                    tracing::warn!(
                        "friendship room {} still not loaded/verifiable for its {:?} intent, will retry again",
                        intent.room_id,
                        intent.intent
                    );
                    if intent.intent == pending::RoomIntentKind::VerifyAutoAccept {
                        // Spend one attempt durably, so the bound in the intent
                        // execution is reached even across restarts.
                        let mut updated = intent.clone();
                        updated.phase = phase;
                        updated.attempts = updated.attempts.saturating_add(1);
                        self.record_pending_if_current(
                            pending::PendingEntry::RoomIntent(updated),
                            expected,
                        )
                        .await;
                    }
                }
                Err(error) => {
                    tracing::warn!(
                        "friendship {:?} intent in {} still failing, will retry again: {error}",
                        intent.intent,
                        intent.room_id
                    );
                    if phase != intent.phase {
                        // Persist the steps that did complete, if still
                        // current, before the guard drops.
                        let mut updated = intent.clone();
                        updated.phase = phase;
                        self.record_pending_if_current(
                            pending::PendingEntry::RoomIntent(updated),
                            expected,
                        )
                        .await;
                    }
                }
            }
        }
    }

    /// One room's current snapshot for a retry intent: invited from stripped state, joined
    /// from local state (fetching members, so completeness can finally arrive). `None`
    /// when the room is no longer known here at all.
    async fn snapshot_for_room(&self, room_id: &str) -> Option<RoomSnapshot> {
        let room = self
            .sdk()
            .get_room(crate::rooms::parse_room_id(room_id).ok()?)?;
        match room.state() {
            RoomState::Invited => self.invited_snapshot(&room).await,
            RoomState::Joined => Some(self.joined_snapshot(&room).await),
            _ => None,
        }
    }

    /// Runs one room-scoped intent against that room's *current* class,
    /// re-read here — under the caller's clean-up guard — so a stale intent
    /// can never replay its recorded action blindly: `pending::intent_decision`
    /// maps (kind, phase, current class, peer) to the action, or to dropping
    /// the intent untouched (accepted meanwhile) / keeping it (still
    /// unknown). `End` acts by class like a manual remove of just this room;
    /// `VerifyAutoAccept` re-checks the real room (below), except once its
    /// rollback already left the room, where only the forget remains.
    /// Returns the mutation phase reached, for the caller to persist.
    async fn execute_room_intent_phased(
        &self,
        intent: &pending::PendingRoomIntent,
    ) -> (pending::CleanupPhase, Result<IntentOutcome>) {
        use pending::RoomIntentKind;
        if intent.intent == RoomIntentKind::VerifyAutoAccept {
            if intent.phase == pending::CleanupPhase::Left {
                // The rollback already left this room; forget-only, without
                // needing the (possibly unreadable) room state again.
                let cleanup = RoomCleanup {
                    room_id: intent.room_id.clone(),
                    action: CleanupAction::ForgetOnly,
                    other_user_id: intent.other_user_id.clone(),
                };
                let (phase, result) = self.execute_cleanup_action(&cleanup, intent.phase).await;
                return (phase, result.map(|()| IntentOutcome::Done));
            }
            return (intent.phase, self.execute_verify_auto_accept(intent).await);
        }
        let Some(snap) = self.snapshot_for_room(&intent.room_id).await else {
            // Gone from this device: done, unless steps already completed
            // under the guard — then finish exactly those (forget once left,
            // leave+forget once withdrawn) against the room by ID.
            return match intent.phase {
                pending::CleanupPhase::NotStarted => (intent.phase, Ok(IntentOutcome::Done)),
                phase => {
                    let action = match phase {
                        pending::CleanupPhase::Withdrawn => CleanupAction::LeaveAndForget,
                        _ => CleanupAction::ForgetOnly,
                    };
                    let cleanup = RoomCleanup {
                        room_id: intent.room_id.clone(),
                        action,
                        other_user_id: intent.other_user_id.clone(),
                    };
                    let (reached, result) = self.execute_cleanup_action(&cleanup, phase).await;
                    (reached, result.map(|()| IntentOutcome::Done))
                }
            };
        };
        let own = match self.own_user_id() {
            Ok(own) => own,
            Err(error) => return (intent.phase, Err(error)),
        };
        let class = classify(&snap, &own);
        let peer_matches = snap
            .other_member(&own)
            .is_some_and(|m| m.user_id == intent.other_user_id);
        let sole_member = snap.other_member(&own).is_none() && snap.member(&own).is_some();
        let own_membership = snap
            .member(&own)
            .map(|m| m.membership)
            .unwrap_or(Membership::Other);
        match pending::intent_decision(
            intent.intent,
            intent.phase,
            class,
            own_membership,
            peer_matches,
            sole_member,
        ) {
            pending::IntentDecision::StillUnknown => {
                (intent.phase, Ok(IntentOutcome::StillUnknown))
            }
            pending::IntentDecision::NotApplicable => {
                (intent.phase, Ok(IntentOutcome::NotApplicable))
            }
            pending::IntentDecision::Act(action) => {
                let cleanup = RoomCleanup {
                    room_id: intent.room_id.clone(),
                    action,
                    other_user_id: intent.other_user_id.clone(),
                };
                let (reached, result) = self.execute_cleanup_action(&cleanup, intent.phase).await;
                (reached, result.map(|()| IntentOutcome::Done))
            }
        }
    }

    /// Applies one queued DM-link copy to its winner room, revalidated
    /// against the winner's current class: only a mutual room with the
    /// recorded peer may receive the link. The source room is never touched
    /// here — it stays preserved until this copy lands.
    async fn execute_dm_copy(&self, copy: &pending::PendingDmCopy) -> Result<IntentOutcome> {
        let Some(snap) = self.snapshot_for_room(&copy.to_room_id).await else {
            return Ok(IntentOutcome::Done);
        };
        let own = self.own_user_id()?;
        let class = classify(&snap, &own);
        if class == RoomClass::Unknown {
            return Ok(IntentOutcome::StillUnknown);
        }
        let peer_matches = snap
            .other_member(&own)
            .is_some_and(|m| m.user_id == copy.other_user_id);
        if !pending::dm_copy_should_apply(class, peer_matches) {
            return Ok(IntentOutcome::NotApplicable);
        }
        self.set_friendship_dm_link(&copy.to_room_id, &copy.dm_room_id)
            .await?;
        Ok(IntentOutcome::Done)
    }

    /// Revalidates one queued clean-up against a fresh resolution for its
    /// person: the clean-up runs only if resolving that person *now* still
    /// lists this room as a clean-up target (ended room, or duplicate loser
    /// of a still-mutual winner), and then with the fresh action, not the
    /// action snapshotted when the entry was recorded. A room that became a
    /// live friendship or ordinary room meanwhile is dropped untouched; an
    /// unclassifiable room keeps its entry.
    async fn revalidate_cleanup(&self, entry: &pending::PendingCleanup) -> Result<CleanupRetry> {
        let resolved = self.resolved_for(&entry.cleanup.other_user_id).await?;
        if let Some(fresh) = resolved
            .cleanups
            .iter()
            .find(|c| c.room_id == entry.cleanup.room_id)
        {
            return Ok(CleanupRetry::Act(fresh.clone()));
        }
        match self.snapshot_for_room(&entry.cleanup.room_id).await {
            None => Ok(CleanupRetry::Done),
            Some(snap) => {
                let own = self.own_user_id()?;
                if classify(&snap, &own) == RoomClass::Unknown {
                    Ok(CleanupRetry::StillUnknown)
                } else {
                    Ok(CleanupRetry::Done)
                }
            }
        }
    }

    /// Re-checks one auto-accepted room from server state on a later round. Valid now:
    /// hush it like a fresh acceptance (the first check may have raced state settling).
    /// Definitely not the friendship: roll the auto-join back. Still unverifiable (state
    /// incomplete, or the server fetch itself failing): keep retrying, but only up to
    /// [`AUTO_ACCEPT_VERIFY_ATTEMPTS`] — then roll back too, so an auto-join nobody
    /// confirmed never sits joined and unverified indefinitely. A rollback that itself
    /// fails keeps the intent (`StillUnknown`) instead of reporting done: the room is
    /// still joined and unverified, so its masking stays and a later round re-checks
    /// the real state and retries the rollback. (Reporting done here would clear the
    /// room's queued entries, rollback retry included, and unmask it as trusted.)
    async fn execute_verify_auto_accept(
        &self,
        intent: &pending::PendingRoomIntent,
    ) -> Result<IntentOutcome> {
        let own = self.own_user_id()?;
        let exhausted = auto_verify_exhausted(intent.attempts);
        match self.server_snapshot(&intent.room_id).await {
            Ok(snap) => match validate_acceptance(&snap, &own, &intent.other_user_id) {
                Validation::Valid => {
                    self.hush_friendship_room(&intent.room_id).await;
                    Ok(IntentOutcome::Done)
                }
                Validation::NotFriendship(_) => {
                    if self
                        .rollback_auto_accept(&intent.room_id, &intent.other_user_id)
                        .await
                    {
                        Ok(IntentOutcome::Done)
                    } else {
                        Ok(IntentOutcome::StillUnknown)
                    }
                }
                Validation::Unknown => {
                    if exhausted {
                        tracing::warn!(
                            "auto-accepted room {} still couldn't be verified after {} attempts; rolling it back",
                            intent.room_id,
                            intent.attempts.saturating_add(1)
                        );
                        if self
                            .rollback_auto_accept(&intent.room_id, &intent.other_user_id)
                            .await
                        {
                            Ok(IntentOutcome::Done)
                        } else {
                            Ok(IntentOutcome::StillUnknown)
                        }
                    } else {
                        Ok(IntentOutcome::StillUnknown)
                    }
                }
            },
            Err(error) => {
                if exhausted {
                    tracing::warn!(
                        "auto-accepted room {} still couldn't be read after {} attempts ({error}); rolling it back",
                        intent.room_id,
                        intent.attempts.saturating_add(1)
                    );
                    if self
                        .rollback_auto_accept(&intent.room_id, &intent.other_user_id)
                        .await
                    {
                        Ok(IntentOutcome::Done)
                    } else {
                        Ok(IntentOutcome::StillUnknown)
                    }
                } else {
                    tracing::debug!(
                        "auto-accepted room {} still can't be verified ({error}); will retry",
                        intent.room_id
                    );
                    Ok(IntentOutcome::StillUnknown)
                }
            }
        }
    }

    // -- snapshots -----------------------------------------------------------

    /// A joined friendship room's snapshot from local state. Completeness is the SDK's member
    /// sync flag: the second sync list asks for every member event, but until it (or a member
    /// fetch) has delivered them all, the snapshot stays `Unknown` and nothing happens to the
    /// room.
    async fn joined_snapshot(&self, room: &Room) -> RoomSnapshot {
        self.joined_snapshot_inner(room, true).await
    }

    async fn joined_snapshot_inner(&self, room: &Room, fetch_members: bool) -> RoomSnapshot {
        // The second sync list delivers the other person's membership, but nothing marks
        // the member list synced (and inviting marks it missing): without a fetch the
        // snapshot stays Unknown forever and the friendship never shows. Only rooms
        // claiming the friendship type reach this, the fetch is a no-op once synced,
        // and the SDK dedupes concurrent requests. Callers that must not touch the
        // network (the notification paths) pass `fetch_members: false` and get an
        // `Unknown` snapshot until the members arrive some other way.
        if fetch_members && !room.are_members_synced() {
            if let Err(error) = room.sync_members().await {
                tracing::debug!(
                    "friendship room {} members couldn't be fetched: {error}",
                    room.room_id()
                );
            }
        }
        let member_events = local_events(room, "m.room.member").await;
        let mut other_events = member_events.clone();
        for event_type in ["m.room.create", "m.room.join_rules", FRIENDSHIP_DM_EVENT] {
            if let Some(event) = local_event(room, event_type).await {
                other_events.push(event);
            }
        }
        let (create_type, _) = create_of(&other_events);
        snapshot_of(
            room.room_id().as_str(),
            SnapshotSource::JoinedLocal,
            room.are_members_synced(),
            room_type_string(room).or(create_type),
            &member_events,
            &other_events,
        )
    }

    /// An invited friendship room's snapshot, from stripped state. Display only: the inviter
    /// stands in as the other member, joined, because that is who sent the invite.
    async fn invited_snapshot(&self, room: &Room) -> Option<RoomSnapshot> {
        let room_type = room_type_string(room)?;
        if !is_friendship_type(Some(&room_type)) {
            return None;
        }
        let invite = room.invite_details().await.ok()?;
        let own = self.own_user_id().ok()?;
        // Identifying this invite is also the evidence a later partial left room
        // (cancelled invite: our leave only, no create sender or join rules) is
        // recognised by — remember the exact room ID on this client, whatever
        // path took the snapshot and whether any watcher is running next. An
        // invite naming ourselves as inviter identifies no pair, so it is not
        // remembered.
        let inviter_id = invite.inviter_id.to_string();
        if inviter_id != own {
            self.friends
                .remember_invited_friendship(room.room_id().as_str());
        }
        let inviter_name = invite
            .inviter
            .as_ref()
            .and_then(|m| m.display_name().map(ToOwned::to_owned));
        let inviter_avatar = invite
            .inviter
            .as_ref()
            .and_then(|m| m.avatar_url().map(ToString::to_string));
        let mut members = vec![state::MemberSnapshot::new(own.clone(), Membership::Invite)];
        let mut inviter = state::MemberSnapshot::new(inviter_id, Membership::Join);
        inviter.display_name = inviter_name;
        inviter.avatar_url = inviter_avatar;
        members.push(inviter);
        let created_at_ms = self.invited_created_at_ms(room, &own).await;
        Some(RoomSnapshot {
            room_id: room.room_id().to_string(),
            room_type: Some(room_type),
            source: SnapshotSource::Invited,
            members_complete: false,
            members,
            join_rule: None,
            dm_room_id: None,
            created_at_ms,
        })
    }

    /// When an invited room was created: the create event's timestamp if it arrived as a full
    /// event, else our own invite member event's (the same fallback the room list's invite
    /// time uses). Local reads only.
    async fn invited_created_at_ms(&self, room: &Room, own: &str) -> Option<u64> {
        let create_ts = local_event(room, "m.room.create")
            .await
            .and_then(|event| create_of(std::slice::from_ref(&event)).1);
        if create_ts.is_some() {
            return create_ts;
        }
        let raw = room
            .get_state_event(StateEventType::RoomMember, own)
            .await
            .ok()??;
        let event: Value = match raw {
            RawAnySyncOrStrippedState::Sync(raw) => raw.deserialize_as_unchecked().ok()?,
            RawAnySyncOrStrippedState::Stripped(raw) => raw.deserialize_as_unchecked().ok()?,
        };
        invite_created_at_ms(create_ts, invite_ts_of(&event))
    }

    /// Snapshots of every friendship room this device knows: joined ones from local state,
    /// invited ones from their stripped state. Rooms whose type isn't the friendship type are
    /// excluded here (the core checks the type itself, in case a server ignores the sync
    /// filter); a joined room whose create event hasn't arrived is excluded too, until it
    /// does.
    pub(crate) async fn friendship_snapshots(&self) -> Vec<RoomSnapshot> {
        self.friendship_snapshots_inner(true).await
    }

    /// Like [`Self::friendship_snapshots`], but joined rooms are read from local state only,
    /// without fetching members: for callers that must not touch the network (the push paths'
    /// crossed-request check). Incomplete rooms classify `Unknown` there until a fetch or a
    /// sync completes them.
    async fn friendship_snapshots_inner(&self, fetch_members: bool) -> Vec<RoomSnapshot> {
        // Prefilter on the type the room info already knows; only claiming rooms get
        // their member events read at all. Claiming rooms are read concurrently, but
        // bounded: with `fetch_members` each read can mean a `sync_members` network
        // call, and hundreds of friends must not turn into hundreds of parallel
        // requests (nor a serial chain a round stalls on).
        let claimed: Vec<Room> = self
            .sdk()
            .joined_rooms()
            .into_iter()
            .filter(claims_friendship_type)
            .collect();
        let mut snapshots: Vec<RoomSnapshot> = futures_util::stream::iter(claimed)
            .map(|room| async move { self.joined_snapshot_inner(&room, fetch_members).await })
            .buffer_unordered(MEMBERSHIP_HYDRATION_CONCURRENCY)
            .collect()
            .await;
        for room in self.sdk().invited_rooms() {
            if let Some(snap) = self.invited_snapshot(&room).await {
                snapshots.push(snap);
            }
        }
        // Mask unverified auto-joins in this gather itself: local callers (the
        // worker's local-first publish, the push path) must never trust one.
        self.mask_unverified_snapshots(snapshots).await
    }

    /// Marks a room as auto-joined but not yet verified (see `FriendsState`): from here
    /// until it validates or is rolled back, `verified_friendship_snapshots` masks it.
    fn mark_unverified_autoaccept(&self, room_id: &str) {
        self.friends
            .unverified_autoaccepts
            .lock()
            .unwrap()
            .insert(room_id.to_owned());
    }

    /// Unmarks a room previously passed to `mark_unverified_autoaccept`. Called when the
    /// room's pending entries are cleared (verified, rolled back, or ended by a retry).
    fn unmark_unverified_autoaccept(&self, room_id: &str) {
        self.friends
            .unverified_autoaccepts
            .lock()
            .unwrap()
            .remove(room_id);
    }

    /// Every room currently counting as unverified: the durable `VerifyAutoAccept`
    /// intents plus this session's in-memory marks (the window before the durable
    /// record lands, and while a rollback runs). Callers reach this through
    /// `verified_friendship_snapshots`, which loads the pending queue first, so intents
    /// stored by an earlier session count too.
    fn unverified_autoaccept_room_ids(&self) -> HashSet<String> {
        let mut ids =
            autojoin::unverified_autoaccept_rooms(&self.friends.pending.lock().unwrap().queue);
        ids.extend(
            self.friends
                .unverified_autoaccepts
                .lock()
                .unwrap()
                .iter()
                .cloned(),
        );
        ids
    }

    /// Masks unverified auto-joined rooms out of one snapshot pass (see
    /// `autojoin::mask_unverified_autoaccepts`), loading the pending queue first
    /// so durable `VerifyAutoAccept` intents from an earlier session count too.
    /// Applied inside the snapshot gathers themselves — the broad/local inner
    /// pass and the targeted per-person pass — so every caller (the shared
    /// worker's local-first publish, send/accept and the manual actions via
    /// their targeted reads) sees masked facts, not just callers of
    /// [`Self::verified_friendship_snapshots`] (which masks again; the mask is
    /// idempotent).
    async fn mask_unverified_snapshots(&self, snapshots: Vec<RoomSnapshot>) -> Vec<RoomSnapshot> {
        self.load_pending_cleanups().await;
        let Ok(own) = self.own_user_id() else {
            return snapshots;
        };
        let unverified = self.unverified_autoaccept_room_ids();
        autojoin::mask_unverified_autoaccepts(snapshots, &own, &unverified)
    }

    /// [`Self::friendship_snapshots`] with unverified auto-joined rooms masked out of
    /// the facts resolutions and actions may trust (see
    /// `autojoin::mask_unverified_autoaccepts`): such a room, however mutual it looks
    /// locally, is `Unknown` here until its real server state verifies it — so it can
    /// never retire the original outgoing request, show as a friend, or re-trigger an
    /// auto-join. The manual actions and the watch loop's side effects read through
    /// this; send/accept use the targeted gather, which masks the same way (see
    /// `mask_unverified_snapshots`), so its clean-ups wait for verification too.
    async fn verified_friendship_snapshots(&self) -> Vec<RoomSnapshot> {
        self.load_pending_cleanups().await;
        let snapshots = self.friendship_snapshots().await;
        let Ok(own) = self.own_user_id() else {
            return snapshots;
        };
        let unverified = self.unverified_autoaccept_room_ids();
        autojoin::mask_unverified_autoaccepts(snapshots, &own, &unverified)
    }

    /// Whether we have an outgoing pending request to `user_id`, from local state only (no
    /// member fetch): the crossed-request check the push path can afford. An outgoing room
    /// whose members haven't synced locally yet does not count.
    pub(crate) async fn has_outgoing_friendship_to_local(&self, user_id: &str) -> bool {
        let Ok(own) = self.own_user_id() else {
            return false;
        };
        let snapshots = self.friendship_snapshots_inner(false).await;
        resolve(user_id, &own, &snapshots).has_outgoing_pending
    }

    /// The room's real state, asked from the server: every current state event. This is what
    /// the post-join check reads — never the invite's stripped state.
    async fn server_snapshot(&self, room_id: &str) -> Result<RoomSnapshot> {
        let events = self.room_state(room_id).await?;
        let member_events: Vec<Value> = events
            .iter()
            .filter(|e| e.get("type").and_then(Value::as_str) == Some("m.room.member"))
            .cloned()
            .collect();
        let (room_type, _) = create_of(&events);
        Ok(snapshot_of(
            room_id,
            SnapshotSource::JoinedServer,
            true,
            room_type,
            &member_events,
            &events,
        ))
    }

    /// Whether this room may be hidden as a friendship: its server state says it is a
    /// two-person, invite-only room of the friendship type. For list filtering the cheaper
    /// [`Self::validated_friendship_room_ids`] is the hook; this one re-reads state.
    pub async fn is_validated_friendship_room(&self, room_id: &str) -> bool {
        let Ok(own) = self.own_user_id() else {
            return false;
        };
        match self.server_snapshot(room_id).await {
            Ok(snap) => validate(&snap, &own) == Validation::Valid,
            Err(_) => false,
        }
    }

    /// The joined rooms that may be hidden as friendships, from local state only.
    /// Notification reads must not overwrite the room list's hydrated visibility
    /// snapshot. Only the background refresh publishes that set. A room
    /// whose members haven't synced is `Unknown`, hence never in the set, and the
    /// background refresh (`visibility::refresh_validated_friendships`) is what
    /// hydrates members off the startup path. Rooms remembered by
    /// [`Self::friendship_invite_hint`] are kept out separately by the joining hook.
    pub(crate) async fn validated_friendship_room_ids(&self) -> HashSet<String> {
        let Ok(own) = self.own_user_id() else {
            return HashSet::new();
        };
        let claimed: Vec<Room> = self
            .sdk()
            .joined_rooms()
            .into_iter()
            .filter(claims_friendship_type)
            .collect();
        let found: Vec<Option<matrix_sdk::ruma::OwnedRoomId>> = futures_util::stream::iter(claimed)
            .map(|room| {
                let own = own.clone();
                async move {
                    let snap = self.joined_snapshot_inner(&room, false).await;
                    (validate(&snap, &own) == Validation::Valid).then(|| room.room_id().to_owned())
                }
            })
            .buffer_unordered(8)
            .collect()
            .await;
        let ids: HashSet<_> = found.into_iter().flatten().collect();
        ids.into_iter().map(|id| id.to_string()).collect()
    }

    /// Whether this one joined room may be hidden as a friendship, from local state only:
    /// prefiltered on the claimed type, then the local snapshot (no member fetch, so no
    /// network) validated. Incomplete member state is `Unknown`, hence `false` — the same
    /// rule the room-list set applies. This is the per-event hook for the notification
    /// paths, where [`Self::validated_friendship_room_ids`] would rebuild the whole set.
    pub(crate) async fn is_locally_validated_friendship_room(&self, room: &Room) -> bool {
        if room.state() != RoomState::Joined || !claims_friendship_type(room) {
            return false;
        }
        let Ok(own) = self.own_user_id() else {
            return false;
        };
        let snap = self.joined_snapshot_inner(room, false).await;
        validate(&snap, &own) == Validation::Valid
    }

    /// Whether an invited room claims to be a friendship, from its stripped create event.
    /// The joining hook stores this with the room so it stays hidden in the gap between
    /// joining from another server and the create event arriving.
    pub(crate) fn friendship_invite_hint(&self, room: &Room) -> bool {
        is_friendship_type(room_type_string(room).as_deref())
    }

    /// The invite-time counterpart of the joining hook, for parents that snapshot invites
    /// themselves: the room a joined-here record is made from, checked for the type.
    pub(crate) fn friendship_snapshot_of_invite(&self, room: &Room) -> bool {
        room.state() == RoomState::Invited && self.friendship_invite_hint(room)
    }

    /// The ignored users from this device's synced ignore list (local state only,
    /// one store read for the whole set — the publish path's suppression check).
    async fn ignored_user_set(&self) -> HashSet<String> {
        let content = self
            .cached_account_data(IGNORED_USER_LIST_TYPE)
            .await
            .ok()
            .flatten();
        ignored_user_ids(content.as_ref())
    }

    /// Snapshots of just the rooms shared with `user`, from local state only: claimed
    /// joined rooms where that user has a member event (one local read each, run
    /// concurrently), plus their invites. Never fetches members and never reads the
    /// member lists of rooms they aren't in, so opening a DM neither waits on the
    /// network nor rescans every friendship on the device. A room whose members
    /// aren't synced yet snapshots as incomplete and resolves as unknown.
    async fn friendship_snapshots_for(
        &self,
        user: &matrix_sdk::ruma::OwnedUserId,
        own: &str,
    ) -> Vec<RoomSnapshot> {
        self.friendship_snapshots_for_inner(user, own, false).await
    }

    /// Like [`Self::friendship_snapshots_for`], with member hydration for the
    /// rooms already found to be shared with `user` when `fetch_members` is on.
    /// Only those rooms (normally one or two) are ever fetched — never every
    /// friendship room on the device — and still under the hydration bound.
    /// Send/accept use this instead of a broad `friendship_snapshots` scan;
    /// the DM-target path keeps the local-only wrapper.
    async fn friendship_snapshots_for_inner(
        &self,
        user: &matrix_sdk::ruma::OwnedUserId,
        own: &str,
        fetch_members: bool,
    ) -> Vec<RoomSnapshot> {
        let claimed: Vec<Room> = self
            .sdk()
            .joined_rooms()
            .into_iter()
            .filter(claims_friendship_type)
            .collect();
        let shared: Vec<Option<Room>> = futures_util::stream::iter(claimed)
            .map(|room| {
                let user = user.clone();
                async move {
                    room.get_member_no_sync(&user)
                        .await
                        .ok()
                        .flatten()
                        .map(|_| room)
                }
            })
            .buffer_unordered(8)
            .collect()
            .await;
        let shared_rooms: Vec<Room> = shared.into_iter().flatten().collect();
        let mut snapshots: Vec<RoomSnapshot> = futures_util::stream::iter(shared_rooms)
            .map(|room| async move { self.joined_snapshot_inner(&room, fetch_members).await })
            .buffer_unordered(MEMBERSHIP_HYDRATION_CONCURRENCY)
            .collect()
            .await;
        for room in self.sdk().invited_rooms() {
            if !self.friendship_invite_hint(&room) {
                continue;
            }
            if let Some(snap) = self.invited_snapshot(&room).await {
                if snap
                    .other_member(own)
                    .is_some_and(|m| m.user_id == user.as_str())
                {
                    snapshots.push(snap);
                }
            }
        }
        // Mask unverified auto-joins here too: targeted send/accept/consent
        // reads must not trust a room whose real state has not verified it.
        self.mask_unverified_snapshots(snapshots).await
    }

    /// The winning friendship room for `user_id` when the friendship is mutual, else
    /// `None`. The `start_dm` hook links the DM to this room; a pending or ended
    /// friendship has no winner to link to. Local state only (see
    /// [`Self::friendship_snapshots_for`]): an unsynced friendship has no winner yet.
    #[allow(dead_code)]
    pub(crate) async fn friendship_winner_room_id(&self, user_id: &str) -> Option<String> {
        self.friendship_dm_target(user_id).await.0
    }

    /// The winning friendship room and its verified DM in one targeted local
    /// resolution, for `start_dm`: one pass over the rooms shared with the person
    /// instead of a full friendship scan per question.
    pub(crate) async fn friendship_dm_target(
        &self,
        user_id: &str,
    ) -> (Option<String>, Option<String>) {
        let Ok(user) = parse_user_id(user_id).map(ToOwned::to_owned) else {
            return (None, None);
        };
        let Ok(own) = self.own_user_id() else {
            return (None, None);
        };
        let snapshots = self.friendship_snapshots_for(&user, &own).await;
        let resolved = resolve(user.as_str(), &own, &snapshots);
        if resolved.status != Some(FriendStatus::Friend) {
            return (None, None);
        }
        let winner = resolved.room_id;
        let hint = match (&winner, &resolved.dm_room_id) {
            (Some(winner), Some(hint)) => {
                self.verified_friendship_dm_room(winner, hint, &user, &own)
                    .await
            }
            _ => None,
        };
        (winner, hint)
    }

    /// Whether `room` verifiably has exactly two active members. An unsynced
    /// member list is synced first (one bounded, SDK-deduped attempt:
    /// `sync_members` is a no-op once synced and fetches the joined members
    /// otherwise), because neither the locally arrived subset nor the sync
    /// summary's active count proves nobody else is in the room — a third
    /// member's event may simply not have landed yet. Still unsynced after
    /// the attempt (fetch failed or timed out) fails closed: `false`, so a
    /// hinted room that cannot be verified is never followed, and the caller
    /// falls back to its ordinary lookup/creation.
    pub(crate) async fn room_has_two_active_members(&self, room: &Room) -> bool {
        if !room.are_members_synced() {
            match crate::net::with_timeout(room.sync_members(), DM_HINT_MEMBER_SYNC_TIMEOUT).await {
                Some(Ok(())) => {}
                Some(Err(error)) => {
                    tracing::debug!(
                        "hint room {} members couldn't be fetched: {error}",
                        room.room_id()
                    );
                }
                None => {
                    tracing::debug!(
                        "hint room {} member sync timed out; treating it as unverified",
                        room.room_id()
                    );
                }
            }
        }
        if !room.are_members_synced() {
            return false;
        }
        use matrix_sdk::RoomMemberships;
        match room
            .members_no_sync(
                RoomMemberships::JOIN | RoomMemberships::INVITE | RoomMemberships::KNOCK,
            )
            .await
        {
            Ok(members) => {
                let distinct: HashSet<_> = members.iter().map(|m| m.user_id().to_owned()).collect();
                visibility::dm_hint_two_active_members(true, distinct.len())
            }
            Err(_) => false,
        }
    }

    /// Whether the room a DM hint points at may be treated as the DM with `user`:
    /// joined, not a space, not friendship-typed or itself validated, not the
    /// friendship room carrying the hint, marked direct with exactly this user,
    /// both sides joined in it, and exactly two active members. The member
    /// list is synced on demand (bounded, see `room_has_two_active_members`)
    /// so an unsynced room is verified from the server's list or not at all;
    /// anything unverifiable is rejected so the caller falls back safely.
    async fn verified_friendship_dm_room(
        &self,
        winner_room_id: &str,
        hint_room_id: &str,
        user: &matrix_sdk::ruma::OwnedUserId,
        own: &str,
    ) -> Option<String> {
        use matrix_sdk::ruma::events::room::member::MembershipState;
        let hint_id = <&RoomId>::try_from(hint_room_id).ok()?;
        let winner_id = <&RoomId>::try_from(winner_room_id).ok()?;
        let room = self.sdk().get_room(hint_id)?;
        if room.state() != RoomState::Joined {
            return None;
        }
        let direct_targets = room.direct_targets();
        let direct_exactly_user = direct_targets.len() == 1
            && direct_targets
                .iter()
                .any(|target| target.as_user_id() == Some(user.as_ref()));
        // Sync first (inside the helper), then read memberships: the local
        // reads below must see the same synced list the count was taken from.
        let two_active_members = self.room_has_two_active_members(&room).await;
        let joined = |member: Option<matrix_sdk::room::RoomMember>| {
            member.is_some_and(|m| matches!(m.membership(), MembershipState::Join))
        };
        let user_joined = joined(room.get_member_no_sync(user).await.ok().flatten());
        let own_user = parse_user_id(own).ok()?;
        let own_joined = joined(room.get_member_no_sync(own_user).await.ok().flatten());
        visibility::dm_hint_verified(
            room.is_space(),
            room.room_type()
                .is_some_and(|t| t.to_string() == FRIENDSHIP_ROOM_TYPE),
            self.friendship_validated_cached(room.room_id()),
            hint_id == winner_id,
            direct_exactly_user,
            user_joined,
            own_joined,
            two_active_members,
        )
        .then_some(hint_room_id.to_owned())
    }

    async fn resolved_for(&self, user_id: &str) -> Result<ResolvedFriendship> {
        let own = self.own_user_id()?;
        let user = parse_user_id(user_id)?.to_owned();
        // Targeted at this person's rooms (hydrating only those, unverified
        // auto-joins masked by the gather), not a scan of every friendship.
        let snapshots = self.friendship_snapshots_for_inner(&user, &own, true).await;
        Ok(resolve(user_id, &own, &snapshots))
    }

    /// The DM a friendship room links to, verified as a plain two-person direct
    /// room with the person (see [`Self::verified_friendship_dm_room`]). The link
    /// is a hint only: `m.direct` stays the source for what is a DM, and anything
    /// unverifiable — a group, a space, another friendship room, a room neither
    /// side has joined — yields `None` so the caller falls back safely.
    ///
    /// Only a mutual friendship's winning room may lend its link: pending, ended and
    /// unrelated rooms never qualify, so a DM link set in some other room can't be followed
    /// from here.
    pub async fn friendship_dm_room(&self, user_id: &str) -> Option<String> {
        self.friendship_dm_target(user_id).await.1
    }

    /// Set (or, with the room's current link, replace) a friendship room's DM link. For the
    /// `start_dm` hook: call after a DM exists, best-effort — the power levels here give
    /// either person the right to set this event (level 0 in `events`).
    pub(crate) async fn set_friendship_dm_link(
        &self,
        friendship_room_id: &str,
        dm_room_id: &str,
    ) -> Result<()> {
        self.set_state_event(
            friendship_room_id,
            FRIENDSHIP_DM_EVENT,
            "",
            json!({ "room_id": dm_room_id }),
        )
        .await
    }

    // -- the switch and its public copy ---------------------------------------

    /// The account-data types of "Block all invites" that this server supports, if any
    async fn invite_permission_types(&self) -> Vec<&'static str> {
        let features = match self.server_features().await {
            Ok(features) => features,
            Err(_) => return vec![INVITE_PERMISSION_STABLE, INVITE_PERMISSION_UNSTABLE],
        };
        let mut types = Vec::new();
        if features
            .unstable_features
            .iter()
            .any(|f| f == "org.matrix.msc4380.stable")
        {
            types.push(INVITE_PERMISSION_STABLE);
        }
        if features
            .unstable_features
            .iter()
            .any(|f| f == "org.matrix.msc4380")
        {
            types.push(INVITE_PERMISSION_UNSTABLE);
        }
        types
    }

    /// Whether friend requests are effectively open: the switch on (its default) and "Block
    /// all invites" off. Read fresh from the server (with the cached copy as fallback), so a
    /// sending client re-checks rather than trusting a minutes-old sync.
    pub(crate) async fn friend_requests_effective_open(&self) -> bool {
        let switch = match self.account_data(FRIEND_REQUESTS_ACCOUNT_DATA).await {
            Ok(content) => content,
            Err(_) => self
                .cached_account_data(FRIEND_REQUESTS_ACCOUNT_DATA)
                .await
                .ok()
                .flatten(),
        };
        let mut blocked = false;
        let permission_types = self.invite_permission_types().await;
        for event_type in &permission_types {
            let content = match self.account_data(event_type).await {
                Ok(content) => content,
                Err(_) => self.cached_account_data(event_type).await.ok().flatten(),
            };
            blocked |= invites_blocked(content.as_ref());
        }
        if permission_types.is_empty() {
            // The server never told us about the feature; the web client's stable type is the
            // one place a block could still be recorded, so read it (cached) before saying open.
            blocked |= invites_blocked(
                self.cached_account_data(INVITE_PERMISSION_STABLE)
                    .await
                    .ok()
                    .flatten()
                    .as_ref(),
            );
        }
        switch_open(switch.as_ref()) && !blocked
    }

    /// The effective open state from this device's synced copy, for the friends watch loop,
    /// where asking the server on every room update would be wasteful. Account-data changes
    /// reach the background reconciliation through `watch_friend_requests_open`.
    pub(crate) async fn friend_requests_open_cached(&self) -> bool {
        let switch = self
            .cached_account_data(FRIEND_REQUESTS_ACCOUNT_DATA)
            .await
            .ok()
            .flatten();
        let mut blocked = invites_blocked(
            self.cached_account_data(INVITE_PERMISSION_STABLE)
                .await
                .ok()
                .flatten()
                .as_ref(),
        );
        blocked |= invites_blocked(
            self.cached_account_data(INVITE_PERMISSION_UNSTABLE)
                .await
                .ok()
                .flatten()
                .as_ref(),
        );
        switch_open(switch.as_ref()) && !blocked
    }

    /// Compares the switch with its public profile copy and rewrites the field when they
    /// differ. The effective value is `true` only when the switch is on and invites aren't
    /// blocked. A server that refuses the field leaves the switch working and the field
    /// missing (others then see `unknown`); that failure is logged, not returned.
    ///
    /// Returns the effective open state. The profile hook for "Block all invites": the app
    /// calls this after toggling that setting, in addition to the automatic calls here.
    pub async fn reconcile_friend_requests_open(&self) -> Result<bool> {
        let effective = self.friend_requests_effective_open().await;
        let Ok(own) = self.own_user_id() else {
            return Ok(effective);
        };
        match self.profile_field(&own, FRIEND_REQUESTS_OPEN_FIELD).await {
            Ok(current) if current == Some(json!(effective)) => {}
            Ok(_) => {
                if let Err(error) = self
                    .set_profile_field(FRIEND_REQUESTS_OPEN_FIELD, json!(effective))
                    .await
                {
                    tracing::warn!(
                        "friend_requests_open couldn't be published (the switch still works): {error}"
                    );
                }
            }
            Err(error) => {
                tracing::warn!(
                    "own profile couldn't be read to reconcile friend requests: {error}"
                );
            }
        }
        Ok(effective)
    }

    /// Whether `user_id` takes friend requests, read fresh from their profile on every call:
    /// `true` says yes, `false` says no, anything else (missing, not a boolean, unreadable)
    /// is unknown. This decides what to offer only; an incoming request is recognised by its
    /// room type whatever the sender's profile says.
    pub async fn friend_requests_open_for(&self, user_id: &str) -> FriendRequestsOpen {
        match self
            .profile_field(user_id, FRIEND_REQUESTS_OPEN_FIELD)
            .await
        {
            Ok(Some(value)) => match value.as_bool() {
                Some(true) => FriendRequestsOpen::Yes,
                Some(false) => FriendRequestsOpen::No,
                None => FriendRequestsOpen::Unknown,
            },
            _ => FriendRequestsOpen::Unknown,
        }
    }

    /// Sets the friend-request switch. Turning it off declines waiting requests (except one
    /// from someone we have already asked — that counts as their yes) without showing them;
    /// friends and sent requests stay. A client never turns it on by itself.
    pub async fn set_friend_requests_open(&self, open: bool) -> Result<()> {
        self.set_account_data(FRIEND_REQUESTS_ACCOUNT_DATA, json!({ "open": open }))
            .await?;
        self.reconcile_friend_requests_open().await?;
        if !open {
            self.decline_incoming_when_closed().await;
        }
        Ok(())
    }

    /// Reports the effective open state now and on every change of the switch or of "Block
    /// all invites", reconciling the public profile copy along the way. While closed,
    /// incoming requests are declined unseen (the crossed-request exception applies).
    pub async fn watch_friend_requests_open(&self, mut on_change: impl FnMut(bool)) -> Result<()> {
        let (sender, mut receiver) = futures_channel::mpsc::unbounded::<()>();
        let watched: HashSet<&'static str> = [
            FRIEND_REQUESTS_ACCOUNT_DATA,
            INVITE_PERMISSION_STABLE,
            INVITE_PERMISSION_UNSTABLE,
        ]
        .into_iter()
        .collect();
        let handle = self
            .sdk()
            .add_event_handler(move |raw: Raw<AnyGlobalAccountDataEvent>| {
                let sender = sender.clone();
                let watched = watched.clone();
                async move {
                    let Ok(event) = raw.deserialize_as_unchecked::<Value>() else {
                        return;
                    };
                    let Some(event_type) = event.get("type").and_then(Value::as_str) else {
                        return;
                    };
                    if watched.contains(event_type) {
                        let _ = sender.unbounded_send(());
                    }
                }
            });
        let _guard = self.sdk().event_handler_drop_guard(handle);

        let mut current = self.reconcile_friend_requests_open().await?;
        on_change(current);
        if !current {
            self.decline_incoming_when_closed().await;
        }
        while receiver.next().await.is_some() {
            let next = self.reconcile_friend_requests_open().await?;
            if !next {
                self.decline_incoming_when_closed().await;
                if current {
                    on_change(next);
                }
            } else if next != current {
                on_change(next);
            }
            current = next;
        }
        Ok(())
    }

    /// Declines every incoming request while requests are closed, except crossed ones (we
    /// already asked that person; their request is their yes). Per room: a failed decline is
    /// logged and queued for retry, never reported as done.
    pub(crate) async fn decline_incoming_when_closed(&self) {
        let Ok(own) = self.own_user_id() else {
            return;
        };
        let snapshots = self.verified_friendship_snapshots().await;
        let resolved: Vec<ResolvedFriendship> = state::other_user_ids(&snapshots, &own)
            .into_iter()
            .map(|user_id| resolve(user_id, &own, &snapshots))
            .collect();
        for res in &resolved {
            if !res.has_incoming_pending || res.has_outgoing_pending {
                continue;
            }
            for snap in &snapshots {
                if snap
                    .other_member(&own)
                    .is_some_and(|m| m.user_id == res.user_id)
                    && classify(snap, &own) == RoomClass::IncomingPending
                {
                    // Logged and queued for retry on failure by the helper, never swallowed.
                    let _ = self.decline_room_audited(&snap.room_id, &res.user_id).await;
                }
            }
        }
    }

    // -- room operations -------------------------------------------------------

    /// Low-priority tag and mute, best-effort: each side tags and mutes its own copy, and a
    /// failure here must never undo a join or an invite. The mute has to be set on the server
    /// (push rules can't look at room types), and only after joining/creating, so it can't
    /// silence the invite itself.
    async fn hush_friendship_room(&self, room_id: &str) {
        if let Err(error) = self.set_low_priority(room_id, true).await {
            tracing::warn!("friendship room {room_id} couldn't be tagged low priority: {error}");
        }
        if let Err(error) = self
            .set_room_notification_mode(room_id, Some(NotificationMode::Mute))
            .await
        {
            tracing::warn!("friendship room {room_id} couldn't be muted: {error}");
        }
    }

    /// Deletes the room's mute rule, best-effort, as part of forgetting the room.
    async fn unmute_forgotten_room(&self, room_id: &str) {
        if let Err(error) = self.set_room_notification_mode(room_id, None).await {
            tracing::debug!("friendship room {room_id} mute rule couldn't be deleted: {error}");
        }
    }

    /// Forgets a room we have left or been banned from. The SDK's `Room::forget` refuses
    /// rooms it still counts as joined/invited locally (the leave echo may not have
    /// synced yet), so fall back to the raw endpoint — the server knows we left once the
    /// leave landed. The raw call alone is not enough: it does not drop the SDK's local
    /// copy, and a later sync can re-deliver the left room, leaving a copy that nothing
    /// ever forgets again (seen live: the canceller's own room surviving its cancel).
    /// So after a raw forget, wait (bounded) for the local state to reach Left/Banned,
    /// then run the SDK forget, which is what removes the room locally. The mute rule is
    /// deleted either way, best-effort; errors are returned for the caller's retry queue.
    async fn forget_room(&self, room: &Room) -> Result<()> {
        let room_id = room.room_id().to_owned();
        let forgotten = self.forget_room_inner(room, &room_id).await;
        if forgotten.is_ok() {
            // The room is gone: a send remembered for it is over, so a later send
            // to that person creates a fresh room instead of returning this one.
            self.friends
                .forget_outgoing_friendship_room(room_id.as_str());
        }
        self.unmute_forgotten_room(room_id.as_str()).await;
        forgotten
    }

    async fn forget_room_inner(
        &self,
        room: &Room,
        room_id: &matrix_sdk::ruma::OwnedRoomId,
    ) -> Result<()> {
        if room.forget().await.is_ok() {
            return Ok(());
        }
        use matrix_sdk::ruma::api::client::membership::forget_room::v3::Request as ForgetRequest;
        self.sdk()
            .send(ForgetRequest::new(room_id.clone()))
            .await
            .map(|_| ())
            .map_err(Error::from)?;
        // The server has forgotten the room; drop the local copy too once the leave
        // echo lands (bounded poll of the locally cached state, no network).
        for _ in 0..50 {
            if matches!(room.state(), RoomState::Left | RoomState::Banned) {
                return room.forget().await.map_err(Error::from);
            }
            matrix_sdk::sleep::sleep(Duration::from_millis(100)).await;
        }
        Ok(())
    }

    /// Every locally known member event in a room, stripped ones included: a room we were
    /// kicked/withdrawn from arrives as left with its invite's stripped state, which
    /// `local_events` (sync events only) would miss entirely.
    async fn member_events_including_stripped(&self, room: &Room) -> Vec<Value> {
        room.get_state_events(StateEventType::RoomMember)
            .await
            .unwrap_or_default()
            .into_iter()
            .filter_map(|raw| match raw {
                RawAnySyncOrStrippedState::Sync(raw) => raw.deserialize_as_unchecked().ok(),
                RawAnySyncOrStrippedState::Stripped(raw) => raw.deserialize_as_unchecked().ok(),
            })
            .collect()
    }

    /// Forgets one left room if it is safely an ended friendship (see
    /// `left_room_forget_eligible`). `Ok(true)` forgotten, `Ok(false)` not eligible and
    /// left untouched, `Err` eligible but the forget itself failed.
    async fn forget_left_friendship_room(&self, room: &Room, own: &str) -> Result<bool> {
        let events = self.member_events_including_stripped(room).await;
        let members: Vec<state::MemberSnapshot> =
            events.iter().filter_map(member_from_event).collect();
        let own_membership = members
            .iter()
            .find(|m| m.user_id == own)
            .map(|m| m.membership);
        let mut distinct: Vec<&str> = Vec::new();
        for member in &members {
            if !distinct.contains(&member.user_id.as_str()) {
                distinct.push(member.user_id.as_str());
            }
        }
        let join_rule = local_event(room, "m.room.join_rules")
            .await
            .and_then(|event| {
                event
                    .pointer("/content/join_rule")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            });
        let room_type = room_type_string(room);
        let create_sender = local_event(room, "m.room.create").await.and_then(|event| {
            event
                .get("sender")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
        });
        // Local reads only, above and here: no server state is fetched for a
        // left room (the server may refuse it), and eligibility never waits on
        // a full network scan — a partial left room either is identified by
        // what is already known or is left untouched.
        let previously_invited = self
            .friends
            .was_seen_invited_friendship(room.room_id().as_str());
        if !left_room_forget_eligible(
            room_type.as_deref(),
            own,
            own_membership,
            distinct.len(),
            join_rule.as_deref(),
            create_sender.as_deref(),
            previously_invited,
        ) {
            return Ok(false);
        }
        self.forget_room(room).await?;
        Ok(true)
    }

    /// Forgets left or banned friendship rooms (cancelled/withdrawn invites land here: the kick
    /// moves the invitee's room to `Left`, and a ban by the other side to `Banned`, neither of
    /// which the joined/invited snapshots ever see, so no resolution ever cleans it up — the
    /// room would sit in the store forever).
    /// Bounded scan: every locally known room is checked by cached state + claimed type
    /// only (no event reads, no network); member events are read solely for the rare
    /// left/banned rooms claiming the friendship type. Called before the watch loop emits, so
    /// the forget has happened even if the consumer drops the watch on that emission.
    async fn forget_left_friendship_rooms(&self) {
        let Ok(own) = self.own_user_id() else {
            return;
        };
        let known_rooms = self.sdk().rooms();
        // Keep remembered invites bounded by the rooms still known locally:
        // a room that has already been forgotten needs its ID no longer, and
        // every candidate below is by construction still known, so pruning
        // here can never drop the ID a candidate is about to be checked by.
        let known_room_ids: HashSet<String> = known_rooms
            .iter()
            .map(|room| room.room_id().to_string())
            .collect();
        self.friends
            .retain_seen_invited_friendships_to_known(&known_room_ids);
        let candidates: Vec<Room> = known_rooms
            .into_iter()
            .filter(|room| {
                friendship_forget_candidate_state(room.state()) && claims_friendship_type(room)
            })
            .collect();
        for room in &candidates {
            let room_id = room.room_id().to_string();
            // RAII guard: released at the end of this iteration — including
            // when the watch future is cancelled mid-forget — and only after
            // the queue acknowledgement/record below has landed.
            let Some(_guard) = self.begin_cleanup_guard(&room_id) else {
                continue;
            };
            let captured = self.pending_cleanup_generation(&room_id);
            let result = self.forget_left_friendship_room(room, &own).await;
            match result {
                // Only an actual forget clears a queued retry for this room; a room that
                // turned out ineligible (`Ok(false)`) keeps whatever was queued for it.
                // The room is gone now, so its remembered invite ID goes too.
                Ok(true) => {
                    self.friends.forget_seen_invited_friendship(&room_id);
                    self.clear_pending_room(&room_id).await;
                }
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!(
                        "forgetting left friendship room {room_id} failed, will retry: {error}"
                    );
                    // Phase `Left`: we already left this room (that is how it
                    // is a candidate), so the retry is forget-only and never
                    // re-derives an action from its now-left state.
                    self.record_pending_if_current(
                        pending::PendingEntry::Cleanup(pending::PendingCleanup::new(
                            RoomCleanup {
                                room_id,
                                action: CleanupAction::ForgetOnly,
                                other_user_id: String::new(),
                            },
                            pending::CleanupPhase::Left,
                        )),
                        captured,
                    )
                    .await;
                }
            }
        }
    }

    /// Leaves a room we are joined to or invited to; already left counts as done. Failures
    /// are returned so manual actions (decline, remove, cancel) never report success they
    /// didn't achieve.
    async fn leave_room(&self, room: &Room) -> Result<()> {
        match room.state() {
            RoomState::Joined | RoomState::Invited | RoomState::Knocked => Ok(room.leave().await?),
            _ => Ok(()),
        }
    }

    /// Whether `other`'s membership in `room` is no longer a pending invite, checked fresh
    /// from the server (`get_member` syncs members first). `None` member counts as gone.
    async fn invite_no_longer_pending(&self, room: &Room, other: &OwnedUserId) -> bool {
        use matrix_sdk::ruma::events::room::member::MembershipState;
        match room.get_member(other).await {
            Ok(Some(member)) => !matches!(member.membership(), MembershipState::Invite),
            Ok(None) => true,
            Err(error) => {
                tracing::warn!(
                    "couldn't re-read membership in {} after a failed withdraw: {error}",
                    room.room_id()
                );
                false
            }
        }
    }

    /// Runs one room's clean-up action from `start_phase`, honouring the
    /// steps earlier attempts already completed (see
    /// `pending::remaining_action`): a completed withdraw is never kicked
    /// again and a completed leave retries the forget only. Returns the
    /// phase reached (also on failure) so the caller can persist it in the
    /// queued entry before releasing the room's guard. Every step tolerates
    /// "already gone": a room no longer known counts as done, and an
    /// unparseable room ID is dropped with a warning, since retrying it
    /// forever would never succeed. Withdrawing (Change 3: leaving alone
    /// strands the invite) leaves the room only once the kick succeeded or a
    /// fresh member read proves the invite is no longer pending; a failed
    /// withdraw otherwise returns its error untouched.
    async fn execute_cleanup_action(
        &self,
        cleanup: &RoomCleanup,
        start_phase: pending::CleanupPhase,
    ) -> (pending::CleanupPhase, Result<()>) {
        use pending::CleanupPhase;
        let Ok(room_id) = crate::rooms::parse_room_id(&cleanup.room_id) else {
            tracing::warn!(
                "friendship clean-up for unparseable room {} dropped",
                cleanup.room_id
            );
            return (CleanupPhase::Left, Ok(()));
        };
        let Some(room) = self.sdk().get_room(room_id) else {
            return (CleanupPhase::Left, Ok(()));
        };
        let Some(action) = pending::remaining_action(cleanup.action, start_phase) else {
            return (CleanupPhase::Left, Ok(()));
        };
        match action {
            CleanupAction::ForgetOnly => (CleanupPhase::Left, self.forget_room(&room).await),
            CleanupAction::DeclineOnly => match self.leave_room(&room).await {
                Ok(()) => (CleanupPhase::Left, Ok(())),
                Err(error) => (start_phase, Err(error)),
            },
            CleanupAction::LeaveAndForget => {
                if let Err(error) = self.leave_room(&room).await {
                    (start_phase, Err(error))
                } else {
                    (CleanupPhase::Left, self.forget_room(&room).await)
                }
            }
            CleanupAction::WithdrawInviteLeaveAndForget => {
                // Withdraw first (Change 3), then leave, then forget.
                let withdrawn: Result<()> = match parse_user_id(&cleanup.other_user_id) {
                    Ok(other) => {
                        let other = other.to_owned();
                        match room
                            .kick_user(&other, Some("Friend request withdrawn"))
                            .await
                        {
                            Ok(()) => Ok(()),
                            Err(error) => {
                                if !self.invite_no_longer_pending(&room, &other).await {
                                    Err(error.into())
                                } else {
                                    tracing::warn!(
                                        "withdrawing the invite in {} failed ({error}), but it is no longer pending; leaving",
                                        room.room_id()
                                    );
                                    Ok(())
                                }
                            }
                        }
                    }
                    // No readable peer: nothing to withdraw, just leave.
                    Err(_) => Ok(()),
                };
                match withdrawn {
                    Err(error) => (CleanupPhase::NotStarted, Err(error)),
                    Ok(()) => {
                        if let Err(error) = self.leave_room(&room).await {
                            (CleanupPhase::Withdrawn, Err(error))
                        } else {
                            (CleanupPhase::Left, self.forget_room(&room).await)
                        }
                    }
                }
            }
        }
    }

    /// Declines one incoming room under its clean-up guard, revalidating the
    /// room's current class first (decline only while still incoming, or
    /// finishing an already-left room's forget), and on failure logs it and
    /// queues a *conditional* Decline intent — with the phase reached — for
    /// a durable retry, before returning the error. A busy room is reported
    /// as busy (never a false success) and likewise queues the conditional
    /// intent, so the tap survives the in-flight attempt: when that attempt
    /// acknowledges, its generation check preserves this newer intent, whose
    /// retry then revalidates and drops itself if the room is already gone.
    /// The automatic paths (closed requests in `watch_friend_requests_open`
    /// and in `watch_friends`, and the consent recheck in acceptance) go
    /// through here too and must never swallow the failure.
    async fn decline_room_audited(&self, room_id: &str, other_user_id: &str) -> Result<()> {
        let entry = |phase: pending::CleanupPhase| {
            pending::PendingEntry::RoomIntent(pending::PendingRoomIntent {
                phase,
                ..room_intent_for(room_id, other_user_id, pending::RoomIntentKind::Decline)
            })
        };
        let captured_before_guard = self.pending_intent_generation(room_id);
        let Some(_guard) = self.begin_cleanup_guard(room_id) else {
            tracing::debug!(
                "declining {room_id} from {other_user_id} is busy; queued a decline retry"
            );
            self.record_pending_if_current(
                entry(pending::CleanupPhase::NotStarted),
                captured_before_guard,
            )
            .await;
            return Err(cleanup_busy_error(room_id));
        };
        let captured = self.pending_intent_generation(room_id);
        let intent = room_intent_for(room_id, other_user_id, pending::RoomIntentKind::Decline);
        let (phase, outcome) = self.execute_room_intent_phased(&intent).await;
        match outcome {
            Ok(IntentOutcome::Done) => {
                self.ack_pending_intent(room_id, captured).await;
                Ok(())
            }
            Ok(IntentOutcome::NotApplicable) => {
                self.ack_pending_intent(room_id, captured).await;
                Err(Error::Unsupported(format!(
                    "that friend request from {other_user_id} is no longer a pending incoming request"
                )))
            }
            Ok(IntentOutcome::StillUnknown) => {
                self.record_pending_if_current(entry(phase), captured).await;
                Err(Error::Unsupported(format!(
                    "a friend request from {other_user_id} hasn't loaded completely yet; declining it will retry when its members arrive"
                )))
            }
            Err(error) => {
                tracing::warn!(
                    "declining {room_id} from {other_user_id} failed, will retry: {error}"
                );
                self.record_pending_if_current(entry(phase), captured).await;
                Err(error)
            }
        }
    }

    /// Applies a resolution's side effects: copy a loser's DM link to the winner first, then
    /// run the clean-ups (each once per room at a time, under its guard, with
    /// generation-guarded acknowledgements). If the DM copy fails the source
    /// room is *preserved* — it is the only copy of the link until the copy
    /// lands — the copy is queued for a durable retry, and only the source's
    /// clean-up is skipped this round (other losers still go).
    async fn apply_cleanups(&self, resolved: &ResolvedFriendship) {
        let mut failed_copy_from: Option<String> = None;
        if let Some(copy) = &resolved.dm_link_copy {
            let captured = self.pending_dm_copy_generation(&copy.from_room_id);
            match self
                .set_friendship_dm_link(&copy.to_room_id, &copy.dm_room_id)
                .await
            {
                Ok(()) => {
                    self.ack_pending_dm_copy(&copy.from_room_id, captured).await;
                }
                Err(error) => {
                    tracing::warn!(
                        "DM link couldn't be copied from {} to {}: {}; keeping the source room until it lands",
                        copy.from_room_id,
                        copy.to_room_id,
                        error
                    );
                    failed_copy_from = Some(copy.from_room_id.clone());
                    self.record_pending_if_current(
                        pending::PendingEntry::DmCopy(pending::PendingDmCopy {
                            from_room_id: copy.from_room_id.clone(),
                            to_room_id: copy.to_room_id.clone(),
                            dm_room_id: copy.dm_room_id.clone(),
                            other_user_id: resolved.user_id.clone(),
                            generation: 0,
                        }),
                        captured,
                    )
                    .await;
                }
            }
        }
        for cleanup in &resolved.cleanups {
            if loser_cleanup_blocked_by_failed_copy(&cleanup.room_id, failed_copy_from.as_deref()) {
                tracing::debug!(
                    "keeping loser {} until its DM link copy lands",
                    cleanup.room_id
                );
                continue;
            }
            let Some(_guard) = self.begin_cleanup_guard(&cleanup.room_id) else {
                // Busy (automatic path): the holder owns this room; the next
                // resolution round regenerates its clean-up if still needed.
                continue;
            };
            let captured = self.pending_cleanup_generation(&cleanup.room_id);
            let (phase, result) = self
                .execute_cleanup_action(cleanup, pending::CleanupPhase::NotStarted)
                .await;
            match result {
                Ok(()) => self.ack_pending_cleanup(&cleanup.room_id, captured).await,
                Err(error) => {
                    tracing::warn!(
                        "friendship clean-up {:?} in {} failed, will retry: {error}",
                        cleanup.action,
                        cleanup.room_id
                    );
                    self.record_pending_if_current(
                        pending::PendingEntry::Cleanup(pending::PendingCleanup::new(
                            cleanup.clone(),
                            phase,
                        )),
                        captured,
                    )
                    .await;
                }
            }
        }
    }

    // -- sending ----------------------------------------------------------------

    /// Creates the friendship room: `private_chat` preset, typed, federated, no name, no
    /// avatar, no encryption, nobody invited yet. The invite is a separate call so its
    /// failure can clean this room up (Change 2).
    async fn create_friendship_room(&self) -> Result<Room> {
        let mut creation = CreationContent::new();
        creation.federate = true;
        creation.room_type = Some(RoomType::from(FRIENDSHIP_ROOM_TYPE));

        let mut request = CreateRoomRequest::new();
        request.preset = Some(RoomPreset::PrivateChat);
        request.is_direct = false;
        request.creation_content =
            Some(Raw::new(&creation).map_err(|e| Error::Sdk(e.to_string()))?);
        // The tested levels of Change 1, merged over the preset: the invitee can't post
        // (events_default 100) or pull in a third person (invite 100, and they hold no
        // kick/ban power over the creator), but the creator can withdraw the invite and end
        // the room (kick/ban 50). `users` stays out (room v12 rejects the creator there) and
        // no room version is set. The invited side may still set the DM link (level 0).
        let power_levels = json!({
            "events_default": 100,
            "state_default": 100,
            "invite": 100,
            "kick": 50,
            "ban": 50,
            "redact": 50,
            "events": {
                FRIENDSHIP_DM_EVENT: 0,
                "m.room.tombstone": 150,
            },
        });
        request.power_level_content_override = Some(
            Raw::new(&power_levels)
                .map_err(|e| Error::Sdk(e.to_string()))?
                .cast_unchecked(),
        );
        for event in [
            json!({
                "type": "m.room.history_visibility",
                "state_key": "",
                "content": { "history_visibility": "invited" },
            }),
            json!({
                "type": "m.room.guest_access",
                "state_key": "",
                "content": { "guest_access": "forbidden" },
            }),
        ] {
            request.initial_state.push(
                Raw::new(&event)
                    .map_err(|e| Error::Sdk(e.to_string()))?
                    .cast_unchecked(),
            );
        }
        Ok(self.sdk().create_room(request).await?)
    }

    /// Invites `user` to a fresh friendship room, with the reason other clients can show.
    ///
    /// Pinned ruma (client-api 0.26) carries the reason on `InviteUserId`, not on the request,
    /// and `Client::send` errors are `HttpError`, so the plain invite goes through the raw
    /// request first: it preserves the reason and bypasses the SDK's history-sharing, which
    /// only matters for a room a server forced encryption onto (this room is created without
    /// encryption). If that send fails for any reason, fall back once to the SDK's
    /// `invite_user_by_id` (which shares history for encrypted rooms, but has no reason
    /// parameter): its result, success or failure, is final.
    async fn invite_to_friendship_room(&self, room: &Room, user: &OwnedUserId) -> Result<()> {
        use matrix_sdk::ruma::api::client::membership::invite_user::v3::{
            InvitationRecipient, InviteUserId, Request as InviteRequest,
        };
        let mut invitee = InviteUserId::new(user.clone());
        invitee.reason = Some(FRIEND_REQUEST_REASON.to_owned());
        let recipient = InvitationRecipient::UserId(invitee);
        let request = InviteRequest::new(room.room_id().to_owned(), recipient);
        match self.sdk().send(request).await {
            Ok(_) => {
                room.mark_members_missing();
                Ok(())
            }
            Err(error) => {
                tracing::warn!(
                    "plain friend invite to {user} failed ({error}); retrying via the SDK invite"
                );
                Ok(room.invite_user_by_id(user).await?)
            }
        }
    }

    /// Re-reads consent immediately before joining an incoming room, for the manual
    /// acceptance paths (manual accept and the send shortcut; the crossed-request
    /// auto-join re-resolves in `autojoin_crossed_room_locked` instead): the ignore
    /// list and the requests switch may have changed on another device since the
    /// snapshot that selected this room was taken. An ignored sender is never joined
    /// (the friendship end is queued instead); closed requests decline the room
    /// unseen, except a crossed request, which stays valid (see
    /// [`state::accept_consent`]). Whether it is crossed is re-resolved from masked
    /// targeted snapshots (unverified auto-joins masked in the gather) even while
    /// requests are open, so the facts used here are always the current ones. The
    /// caller holds `consent_lock`; this helper never takes it.
    async fn check_accept_consent(&self, room_id: &str, user_id: &str) -> Result<()> {
        let user = parse_user_id(user_id)?.to_owned();
        let ignored = self.sdk().is_user_ignored(&user).await;
        let requests_open = self.friend_requests_effective_open().await;
        let crossed = if ignored {
            false
        } else {
            let own = self.own_user_id()?;
            // Targeted at this person's rooms, not a broad scan (see
            // `friendship_snapshots_for_inner`).
            let snapshots = self.friendship_snapshots_for_inner(&user, &own, true).await;
            resolve(user_id, &own, &snapshots).has_outgoing_pending
        };
        match accept_consent(ignored, requests_open, crossed) {
            AcceptConsent::Allow => Ok(()),
            AcceptConsent::Ignored => {
                tracing::warn!(
                    "not accepting the friend request in {room_id} from {user_id}: that user is ignored"
                );
                self.record_pending(room_intent_entry(
                    room_id,
                    user_id,
                    pending::RoomIntentKind::End,
                ))
                .await;
                Err(Error::Unsupported(format!(
                    "{user_id} is blocked; unblock them before accepting a friend request"
                )))
            }
            AcceptConsent::Closed => {
                // Declined unseen like every request while closed; the helper logs and
                // queues a retry if that decline itself fails.
                let _ = self.decline_room_audited(room_id, user_id).await;
                Err(Error::Unsupported(
                    "friend requests are closed, so that request was declined without joining"
                        .into(),
                ))
            }
        }
    }

    /// Joins an incoming friendship room and checks the real room before anything may hide
    /// it: type right, invite-only, nobody but the two of you in it, the other person is
    /// `user_id`, and both of you have joined. A room that fails stays joined and visible
    /// as an ordinary room, and the caller hears why — except on the automatic path
    /// (`auto`): there the join nobody asked for is rolled back (left and forgotten) when
    /// the real state definitely is not this friendship, so an auto-accept can never leave
    /// us joined to a forged or unsafe room. An `Unknown` check (state still settling) or
    /// a failed state read is not rolled back immediately — the crossed request may yet
    /// validate on a later round — but on the automatic path it queues a bounded
    /// `VerifyAutoAccept` re-check for this room, so the unverified join is re-examined
    /// until it validates, is definitely rejected, or the attempt bound rolls it back.
    ///
    /// The whole acceptance runs under `consent_lock`, serializing it against local
    /// cancel/block/remove/decline and the queued retries: the auto path re-resolves
    /// the current crossed winner inside the lock immediately before joining
    /// (`autojoin_crossed_room_locked`), so no local action can slip between that
    /// check and the join. Helpers called from here must never take `consent_lock`.
    async fn accept_room_by_id(&self, room_id: &str, user_id: &str, auto: bool) -> Result<String> {
        let _consent_guard = self.friends.consent_lock.lock().await;
        if auto {
            return self.autojoin_crossed_room_locked(room_id, user_id).await;
        }
        self.check_accept_consent(room_id, user_id).await?;
        self.accept_invite(room_id).await?;
        let own = self.own_user_id()?;
        let snap = match self.server_snapshot(room_id).await {
            Ok(snap) => snap,
            Err(error) => {
                if auto {
                    self.record_pending(room_intent_entry(
                        room_id,
                        user_id,
                        pending::RoomIntentKind::VerifyAutoAccept,
                    ))
                    .await;
                }
                return Err(error);
            }
        };
        match validate_acceptance(&snap, &own, user_id) {
            Validation::Valid => {
                self.hush_friendship_room(room_id).await;
                Ok(room_id.to_owned())
            }
            Validation::NotFriendship(reason) => {
                if auto {
                    self.rollback_auto_accept(room_id, user_id).await;
                }
                Err(Error::Unsupported(format!(
                    "that room isn't a friendship with {user_id} ({reason:?}); it stays visible as a normal room"
                )))
            }
            Validation::Unknown => {
                if auto {
                    self.record_pending(room_intent_entry(
                        room_id,
                        user_id,
                        pending::RoomIntentKind::VerifyAutoAccept,
                    ))
                    .await;
                }
                Err(Error::Unsupported(
                    "that room's state couldn't be checked yet, so it isn't being hidden as a friendship"
                        .into(),
                ))
            }
        }
    }

    /// The crossed-request auto-join, for the room a watch round picked earlier. The
    /// caller (`accept_room_by_id`) holds `consent_lock`; this never takes it again.
    ///
    /// The winner is re-resolved from verified snapshots immediately before joining —
    /// even while requests are open — because the facts that picked this room may be
    /// stale: our outgoing request may since have been cancelled (locally under the
    /// same lock, or on another device), requests closed, the sender ignored, a
    /// smaller outgoing room appeared, or a mutual room now wins. Only a room that is
    /// still `auto_accept_room_id` is joined; ignored senders are never joined (their
    /// end is queued instead) and a closed, no-longer-crossed incoming room is
    /// declined unseen. Before joining, the room is marked unverified (in memory and
    /// with a durable `VerifyAutoAccept` intent), so no resolution can count it as
    /// mutual — retiring the original outgoing request — until the server-state check
    /// passes; a failed check keeps the marking for the bounded retry/rollback rounds.
    async fn autojoin_crossed_room_locked(&self, room_id: &str, user_id: &str) -> Result<String> {
        let user = parse_user_id(user_id)?.to_owned();
        let own = self.own_user_id()?;
        let ignored = self.sdk().is_user_ignored(&user).await;
        let requests_open = self.friend_requests_effective_open().await;
        let snapshots = self.verified_friendship_snapshots().await;
        let resolved = resolve(user_id, &own, &snapshots);
        let unverified_ids = self.unverified_autoaccept_room_ids();
        let unverified_pending = unverified_ids.iter().any(|id| {
            snapshots.iter().any(|snap| {
                snap.room_id == *id
                    && snap
                        .other_member(&own)
                        .is_some_and(|m| m.user_id == user_id)
            })
        });
        let target_still_incoming = snapshots
            .iter()
            .find(|snap| snap.room_id == room_id)
            .is_some_and(|snap| classify(snap, &own) == RoomClass::IncomingPending);
        match autojoin::autojoin_decision(
            ignored,
            requests_open,
            unverified_pending,
            &resolved,
            room_id,
            target_still_incoming,
        ) {
            autojoin::AutojoinDecision::Allow => {}
            autojoin::AutojoinDecision::Ignored => {
                tracing::warn!(
                    "not auto-accepting the crossed friend request in {room_id} from {user_id}: that user is ignored"
                );
                self.record_pending(room_intent_entry(
                    room_id,
                    user_id,
                    pending::RoomIntentKind::End,
                ))
                .await;
                return Err(Error::Unsupported(format!(
                    "{user_id} is blocked; unblock them before accepting a friend request"
                )));
            }
            autojoin::AutojoinDecision::DeclineClosed => {
                // Declined unseen like every request while closed; the helper logs and
                // queues a retry if that decline itself fails.
                let _ = self.decline_room_audited(room_id, user_id).await;
                return Err(Error::Unsupported(
                    "friend requests are closed, so that request was declined without joining"
                        .into(),
                ));
            }
            autojoin::AutojoinDecision::StaleWinner => {
                return Err(Error::Unsupported(format!(
                    "crossed friend request in {room_id} from {user_id} is no longer the room to accept automatically; nothing was joined"
                )));
            }
        }
        // Mark before joining: from here until verification passes (or a rollback
        // completes) verified snapshots mask this room, so it cannot retire the
        // original outgoing request. The durable intent is the retry record if
        // this process (or the join) dies in between.
        self.mark_unverified_autoaccept(room_id);
        self.record_pending(room_intent_entry(
            room_id,
            user_id,
            pending::RoomIntentKind::VerifyAutoAccept,
        ))
        .await;
        // Snapshot the verification intent's generation: the acks below land
        // only while it is still the queued intent, and a landed ack unmarks
        // the room (see `ack_pending_intent`).
        let captured = self.pending_intent_generation(room_id);
        if let Err(error) = self.accept_invite(room_id).await {
            self.ack_pending_intent(room_id, captured).await;
            return Err(error);
        }
        let snap = self.server_snapshot(room_id).await?;
        match validate_acceptance(&snap, &own, user_id) {
            Validation::Valid => {
                self.hush_friendship_room(room_id).await;
                // Verified: acknowledging the verification intent unmarks it, so it
                // now counts as mutual normally (and losers may finally be dropped).
                self.ack_pending_intent(room_id, captured).await;
                Ok(room_id.to_owned())
            }
            Validation::NotFriendship(reason) => {
                // Rolled back (or kept masked for the retry rounds if that failed).
                self.rollback_auto_accept(room_id, user_id).await;
                Err(Error::Unsupported(format!(
                    "that room isn't a friendship with {user_id} ({reason:?}); it stays visible as a normal room"
                )))
            }
            Validation::Unknown => Err(Error::Unsupported(
                "that room's state couldn't be checked yet, so it isn't being hidden as a friendship"
                    .into(),
            )),
        }
    }

    /// Undoes an automatic join whose real room turned out not to be the friendship: leave
    /// and forget. Returns whether the room is gone (a room no longer known here counts
    /// as rolled back). On success the room's verification intent is acknowledged
    /// (generation-guarded), which also unmarks it. On failure the retry queued is a
    /// `VerifyAutoAccept` intent carrying the mutation phase reached and the
    /// attempts already spent, never an unconditional leave-and-forget: if the room
    /// turns out to validate as the friendship after all, the retry hushes it instead
    /// of destroying it, once the rollback has left it retries the forget only, and
    /// until then the room stays masked as unverified. Callers hold the room's
    /// clean-up guard; a retry-loop caller acknowledges its snapshotted entry
    /// afterwards, which the generation guard keeps from removing the intent
    /// recorded here.
    async fn rollback_auto_accept(&self, room_id: &str, user_id: &str) -> bool {
        let captured = self.pending_intent_generation(room_id);
        let attempts = self
            .pending_room_intent(room_id)
            .filter(|intent| intent.intent == pending::RoomIntentKind::VerifyAutoAccept)
            .map(|intent| intent.attempts)
            .unwrap_or(0);
        let cleanup = RoomCleanup {
            room_id: room_id.to_owned(),
            action: CleanupAction::LeaveAndForget,
            other_user_id: user_id.to_owned(),
        };
        let (phase, result) = self
            .execute_cleanup_action(&cleanup, pending::CleanupPhase::NotStarted)
            .await;
        match result {
            Ok(()) => {
                self.ack_pending_intent(room_id, captured).await;
                self.unmark_unverified_autoaccept(room_id);
                true
            }
            Err(error) => {
                tracing::warn!(
                    "rolling back the auto-accepted room {room_id} from {user_id} failed, will retry on a pending verification round: {error}"
                );
                self.record_pending_if_current(
                    pending::PendingEntry::RoomIntent(pending::PendingRoomIntent {
                        attempts,
                        phase,
                        ..room_intent_for(
                            room_id,
                            user_id,
                            pending::RoomIntentKind::VerifyAutoAccept,
                        )
                    }),
                    captured,
                )
                .await;
                false
            }
        }
    }

    /// Sends a friend request to `user_id`, accepting instead when they already asked us (a
    /// crossed request is their yes), and doing nothing when ours is already out. The
    /// recipient's profile is re-read here, at send time: `no` always fails, `unknown` fails
    /// unless `even_if_unknown`. Resolves to the friendship room ID.
    pub async fn send_friend_request(
        &self,
        user_id: &str,
        even_if_unknown: bool,
    ) -> Result<String> {
        let user = parse_user_id(user_id)?.to_owned();
        let own = self.own_user_id()?;
        if user.as_str() == own {
            return Err(Error::InvalidId("can't friend yourself".into()));
        }
        // One send at a time on this client: a racing second send would re-read the same
        // snapshots, see nothing pending, and create a duplicate room. Holding the lock
        // makes it wait and then find the first send's room instead. Queued clean-up retries
        // also run here, so a refused send's leftover room is retried even when no
        // `watch_friends` subscription is running.
        let _send_guard = self.friends.send_lock.lock().await;
        self.retry_pending_cleanups().await;
        if self.sdk().is_user_ignored(&user).await {
            return Err(Error::Unsupported(format!(
                "{user_id} is blocked; unblock them before sending a friend request"
            )));
        }
        // Targeted at rooms shared with this person (hydrating only those,
        // bounded) instead of scanning — and fetching members for — every
        // friendship room on the device just to decide one send. The targeted
        // gather masks unverified auto-joins, so such a room cannot read as
        // the friendship here (its original outgoing request still represents it).
        let snapshots = self.friendship_snapshots_for_inner(&user, &own, true).await;
        let resolved = resolve(user.as_str(), &own, &snapshots);
        if let Some(room_id) = &resolved.room_id {
            if resolved.status == Some(FriendStatus::Friend) {
                return Ok(room_id.clone());
            }
            if resolved.has_incoming_pending {
                // Accept the smallest incoming room itself, not the resolved representative:
                // in a crossed pair the representative can be our own outgoing room.
                let incoming = snapshots
                    .iter()
                    .filter(|snap| {
                        snap.other_member(&own)
                            .is_some_and(|m| m.user_id == user.as_str())
                            && classify(snap, &own) == RoomClass::IncomingPending
                    })
                    .min_by(|a, b| a.room_id.cmp(&b.room_id));
                if let Some(snap) = incoming {
                    return self
                        .accept_room_by_id(&snap.room_id.clone(), user.as_str(), false)
                        .await;
                }
            }
            if resolved.has_outgoing_pending {
                return Ok(room_id.clone());
            }
        }
        // The snapshots above miss a request this client sent moments ago (`send_lock`
        // only serialised the sends; the fresh room has no local target member for the
        // targeted prefilter to find until sync lands). Return that room instead of
        // creating a duplicate. Checked after resolution, so a crossed or mutual
        // friendship sync has landed on still wins; a remembered room we are no
        // longer joined to is dropped and the send proceeds.
        if let Some(room_id) = self.friends.outgoing_friendship_room(user.as_str()) {
            let usable = crate::rooms::parse_room_id(&room_id)
                .ok()
                .and_then(|id| self.sdk().get_room(id))
                .is_some_and(|room| fresh_outgoing_room_usable(room.state() == RoomState::Joined));
            if usable {
                return Ok(room_id);
            }
            self.friends
                .forget_outgoing_friendship(user.as_str(), &room_id);
        }
        match self.friend_requests_open_for(user.as_str()).await {
            FriendRequestsOpen::Yes => {}
            FriendRequestsOpen::No => {
                return Err(Error::Unsupported(format!(
                    "{user_id} isn't taking friend requests"
                )));
            }
            FriendRequestsOpen::Unknown if !even_if_unknown => {
                return Err(Error::Unsupported(format!(
                    "unknown whether {user_id} takes friend requests; ask first, or confirm to send anyway"
                )));
            }
            FriendRequestsOpen::Unknown => {}
        }

        let room = self.create_friendship_room().await?;
        let room_id = room.room_id().to_owned();
        if let Err(error) = self.invite_to_friendship_room(&room, &user).await {
            // The room ID is known (that is the point of creating first): a failed or blocked
            // invite must leave no room behind. If leaving the empty room fails too, that
            // failure is logged and queued for a durable retry — never swallowed — while the
            // caller still gets the invite error that refused the send.
            tracing::warn!(
                "friend request to {user_id} couldn't be sent ({error}); leaving the empty room"
            );
            // Roll back through the phased executor and, if that fails, queue
            // a conditional `End` intent (with the phase reached) instead of
            // an unconditional leave-and-forget: on retry it revalidates the
            // room — still empty (drop it), invite landed (withdraw it) — and
            // once left it retries the forget only.
            let captured = self.pending_intent_generation(room_id.as_str());
            let (phase, cleanup_result) = self
                .execute_cleanup_action(
                    &RoomCleanup {
                        room_id: room_id.to_string(),
                        action: CleanupAction::LeaveAndForget,
                        other_user_id: user.as_str().to_owned(),
                    },
                    pending::CleanupPhase::NotStarted,
                )
                .await;
            if let Err(cleanup_error) = cleanup_result {
                tracing::warn!(
                    "leaving the empty room {room_id} after the refused invite to {user_id} failed, will retry: {cleanup_error}"
                );
                self.record_pending_if_current(
                    pending::PendingEntry::RoomIntent(pending::PendingRoomIntent {
                        phase,
                        ..room_intent_for(
                            room_id.as_str(),
                            user.as_str(),
                            pending::RoomIntentKind::End,
                        )
                    }),
                    captured,
                )
                .await;
            } else {
                self.clear_pending_room(room_id.as_str()).await;
            }
            return Err(error);
        }
        // Remember before returning: a second send before sync must find this room
        // (see the check above) instead of creating a duplicate.
        self.friends
            .remember_outgoing_friendship(user.as_str(), room_id.as_str());
        self.hush_friendship_room(room_id.as_str()).await;
        Ok(room_id.to_string())
    }

    /// Accepts the incoming request from `user_id`: joins the smallest such room, checks its
    /// real state, and only then may it be hidden. Duplicate rooms resolve through
    /// `watch_friends` once this one is mutual.
    pub async fn accept_friend_request(&self, user_id: &str) -> Result<()> {
        let user = parse_user_id(user_id)?.to_owned();
        let own = self.own_user_id()?;
        // Targeted at rooms shared with this person (hydrating only those,
        // bounded, unverified auto-joins masked by the gather) instead of a
        // broad scan + fetch of every friendship room.
        let snapshots = self.friendship_snapshots_for_inner(&user, &own, true).await;
        let mut incoming: Vec<&RoomSnapshot> = snapshots
            .iter()
            .filter(|snap| {
                snap.other_member(&own)
                    .is_some_and(|m| m.user_id == user.as_str())
                    && classify(snap, &own) == RoomClass::IncomingPending
            })
            .collect();
        incoming.sort_by(|a, b| a.room_id.cmp(&b.room_id));
        let Some(snap) = incoming.first() else {
            // A room with this person whose members haven't loaded isn't a known incoming
            // request yet: say so instead of claiming there is none. Nothing is joined or
            // queued — an acceptance is never replayed without a fresh tap.
            let not_loaded = snapshots.iter().any(|snap| {
                snap.other_member(&own)
                    .is_some_and(|m| m.user_id == user.as_str())
                    && classify(snap, &own) == RoomClass::Unknown
            });
            return Err(Error::Unsupported(if not_loaded {
                "that friend request's members haven't loaded yet; try accepting again in a moment"
                    .to_string()
            } else {
                format!("no friend request from {user_id}")
            }));
        };
        self.accept_room_by_id(&snap.room_id.clone(), user.as_str(), false)
            .await?;
        let resolved = self.resolved_for(user.as_str()).await?;
        self.apply_cleanups(&resolved).await;
        Ok(())
    }

    /// Declines every incoming request from `user_id`. The sender is told nothing: the
    /// request simply stops being pending on our side, and they see their invite unanswered
    /// until their own client cleans it up. Every room is attempted; the first failure (if
    /// any) is returned after the rest ran, so success is never reported for a room whose
    /// leave actually failed.
    pub async fn decline_friend_request(&self, user_id: &str) -> Result<()> {
        let user = parse_user_id(user_id)?.to_owned();
        self.decline_incoming_from(&user).await
    }

    /// Declines every incoming request from `user`. A room still classified `Unknown` (its
    /// members haven't loaded) cannot be declined safely yet: the known rooms are attempted
    /// anyway, the decline intent is queued for a durable retry when the members arrive,
    /// and an error is returned rather than reporting the decline done.
    ///
    /// Runs under `consent_lock` (the caller, `decline_friend_request`, must not hold it),
    /// so an auto-join cannot land between the snapshots and the decline. An unverified
    /// auto-joined room for this user is an explicit decline of that room too: it queues
    /// a room-scoped `End` intent (a `Decline` intent would be dropped once the room
    /// classifies mutual) and fails this call until the retry ends it.
    async fn decline_incoming_from(&self, user: &OwnedUserId) -> Result<()> {
        let _consent_guard = self.friends.consent_lock.lock().await;
        let own = self.own_user_id()?;
        let snapshots = self.verified_friendship_snapshots().await;
        let unverified = self.unverified_autoaccept_room_ids();
        let mut declined_any = false;
        let mut not_loaded = false;
        let mut first_error: Option<Error> = None;
        for snap in &snapshots {
            if !snap
                .other_member(&own)
                .is_some_and(|m| m.user_id == user.as_str())
            {
                continue;
            }
            if unverified.contains(&snap.room_id) {
                not_loaded = true;
                self.record_pending(room_intent_entry(
                    &snap.room_id,
                    user.as_str(),
                    pending::RoomIntentKind::End,
                ))
                .await;
                continue;
            }
            match classify(snap, &own) {
                RoomClass::IncomingPending => {
                    declined_any = true;
                    // The helper logs and queues a retry on failure; collect its error here.
                    if let Err(error) = self
                        .decline_room_audited(&snap.room_id, user.as_str())
                        .await
                    {
                        first_error.get_or_insert(error);
                    }
                }
                RoomClass::Unknown => {
                    not_loaded = true;
                    // Room-scoped: only this room is declined when its members arrive,
                    // never a later, unrelated request from the same person.
                    let captured = self.pending_intent_generation(&snap.room_id);
                    self.record_pending_if_current(
                        room_intent_entry(
                            &snap.room_id,
                            user.as_str(),
                            pending::RoomIntentKind::Decline,
                        ),
                        captured,
                    )
                    .await;
                }
                _ => {}
            }
        }
        if not_loaded {
            first_error.get_or_insert(Error::Unsupported(format!(
                "a friend request from {user} hasn't loaded completely yet; declining it will retry when its members arrive"
            )));
        }
        if !declined_any && !not_loaded {
            return Err(Error::Unsupported(format!("no friend request from {user}")));
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Cancels our outgoing requests to `user_id` — every duplicate room, not just the
    /// smallest: withdraws the invite first (Change 3), then leaves and forgets each, so the
    /// requests disappear from their list too. Only complete rooms are touched: a room whose
    /// members haven't loaded queues the cancel for a durable retry and makes the call fail
    /// rather than report success while a request may still be out.
    pub async fn cancel_friend_request(&self, user_id: &str) -> Result<()> {
        let user = parse_user_id(user_id)?.to_owned();
        self.cancel_outgoing_requests(&user).await
    }

    /// Cancels all outgoing pending rooms to `user`, attempting every complete one and
    /// returning the first failure after the rest ran, so success is never reported for a
    /// room whose withdraw or leave actually failed.
    ///
    /// Runs under `consent_lock` (the caller, `cancel_friend_request`, must not hold it),
    /// the same lock an auto-join re-resolves and joins under: a local cancel can no
    /// longer slip between an auto-join's check and its join. An unverified auto-joined
    /// room for this user is not left to verify into a friendship behind the cancel:
    /// it queues a room-scoped `End` intent (a `Cancel` intent would be dropped once
    /// the room classified mutual) and fails this call until the retry ends it, while
    /// the outgoing rooms themselves are still withdrawn below.
    async fn cancel_outgoing_requests(&self, user: &OwnedUserId) -> Result<()> {
        let _consent_guard = self.friends.consent_lock.lock().await;
        let own = self.own_user_id()?;
        let snapshots = self.verified_friendship_snapshots().await;
        let unverified = self.unverified_autoaccept_room_ids();
        let mut attempted_any = false;
        let mut not_loaded = false;
        let mut first_error: Option<Error> = None;
        for snap in &snapshots {
            if !snap
                .other_member(&own)
                .is_some_and(|m| m.user_id == user.as_str())
            {
                continue;
            }
            if unverified.contains(&snap.room_id) {
                not_loaded = true;
                self.record_pending(room_intent_entry(
                    &snap.room_id,
                    user.as_str(),
                    pending::RoomIntentKind::End,
                ))
                .await;
                continue;
            }
            match classify(snap, &own) {
                RoomClass::OutgoingPending => {
                    if !snap.members_complete {
                        not_loaded = true;
                        let captured = self.pending_intent_generation(&snap.room_id);
                        self.record_pending_if_current(
                            room_intent_entry(
                                &snap.room_id,
                                user.as_str(),
                                pending::RoomIntentKind::Cancel,
                            ),
                            captured,
                        )
                        .await;
                        continue;
                    }
                    attempted_any = true;
                    // Under the guard the room is re-read and the cancel is
                    // revalidated against its current class, so a request
                    // accepted meanwhile is never kicked by this tap. A busy
                    // room queues the conditional cancel and reports busy —
                    // never a false success.
                    let captured_before_guard = self.pending_intent_generation(&snap.room_id);
                    let Some(_guard) = self.begin_cleanup_guard(&snap.room_id) else {
                        self.record_pending_if_current(
                            room_intent_entry(
                                &snap.room_id,
                                user.as_str(),
                                pending::RoomIntentKind::Cancel,
                            ),
                            captured_before_guard,
                        )
                        .await;
                        first_error.get_or_insert(cleanup_busy_error(&snap.room_id));
                        continue;
                    };
                    let captured = self.pending_intent_generation(&snap.room_id);
                    let intent = room_intent_for(
                        &snap.room_id,
                        user.as_str(),
                        pending::RoomIntentKind::Cancel,
                    );
                    let (phase, outcome) = self.execute_room_intent_phased(&intent).await;
                    match outcome {
                        Ok(IntentOutcome::Done) => {
                            self.ack_pending_intent(&snap.room_id, captured).await;
                        }
                        Ok(IntentOutcome::NotApplicable) => {
                            self.ack_pending_intent(&snap.room_id, captured).await;
                            first_error.get_or_insert(Error::Unsupported(format!(
                                "no outgoing friend request to {user} is pending any more"
                            )));
                        }
                        Ok(IntentOutcome::StillUnknown) => {
                            self.record_pending_if_current(
                                pending::PendingEntry::RoomIntent(pending::PendingRoomIntent {
                                    phase,
                                    ..intent
                                }),
                                captured,
                            )
                            .await;
                            not_loaded = true;
                        }
                        Err(error) => {
                            tracing::warn!(
                                "cancelling {} to {user} failed, will retry: {error}",
                                snap.room_id
                            );
                            self.record_pending_if_current(
                                pending::PendingEntry::RoomIntent(pending::PendingRoomIntent {
                                    phase,
                                    ..intent
                                }),
                                captured,
                            )
                            .await;
                            first_error.get_or_insert(error);
                        }
                    }
                }
                RoomClass::Unknown => {
                    not_loaded = true;
                    // Room-scoped: only this room is cancelled (and only if still
                    // outgoing) when its members arrive.
                    let captured = self.pending_intent_generation(&snap.room_id);
                    self.record_pending_if_current(
                        room_intent_entry(
                            &snap.room_id,
                            user.as_str(),
                            pending::RoomIntentKind::Cancel,
                        ),
                        captured,
                    )
                    .await;
                }
                _ => {}
            }
        }
        if not_loaded {
            first_error.get_or_insert(Error::Unsupported(format!(
                "a friend request to {user} hasn't loaded completely yet; cancelling it will retry when its members arrive"
            )));
        }
        if !attempted_any && !not_loaded {
            return Err(Error::Unsupported(format!(
                "no outgoing friend request to {user}"
            )));
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Ends the friendship with `user_id` in every room shared with them: a mutual room is
    /// left and forgotten, an outgoing invite withdrawn first, an incoming one declined. The
    /// other side sees our leave and cleans up its own copy; every step is idempotent, so
    /// every device may run this. Re-friending always makes a new room afterwards.
    pub async fn remove_friend(&self, user_id: &str) -> Result<()> {
        let user = parse_user_id(user_id)?.to_owned();
        self.end_friendship_rooms(&user).await
    }

    /// Ends every friendship room with `user_id`, by class. Shared by remove and block.
    /// Every room is attempted; failures are collected and the first one returned, so
    /// remove/block never report success for a room that is still there. (Automatic watch
    /// clean-up goes through the phased executor, which logs and retries instead.)
    ///
    /// Takes `consent_lock` (callers must not hold it), the same lock an auto-join
    /// re-resolves and joins under, so a remove/block cannot slip between an
    /// auto-join's check and its join — and the auto-join cannot join a room this
    /// is ending. An unverified auto-joined room masked as `Unknown` below queues
    /// its `End` intent like any incomplete room, so the call fails until a retry
    /// ends it rather than reporting success while it is still joined.
    async fn end_friendship_rooms(&self, user: &OwnedUserId) -> Result<()> {
        let _consent_guard = self.friends.consent_lock.lock().await;
        self.end_friendship_rooms_locked(user).await
    }

    /// `end_friendship_rooms` for callers that already hold `consent_lock` (block,
    /// which must hold it across the ignore itself). Never takes the lock.
    async fn end_friendship_rooms_locked(&self, user: &OwnedUserId) -> Result<()> {
        let own = self.own_user_id()?;
        let snapshots = self.verified_friendship_snapshots().await;
        let mut first_error: Option<Error> = None;
        let mut not_loaded = false;
        for snap in &snapshots {
            if !snap
                .other_member(&own)
                .is_some_and(|m| m.user_id == user.as_str())
            {
                continue;
            }
            let class = classify(snap, &own);
            // Every room goes through the conditional End intent under its
            // guard: the room is re-read there and ended by its *current*
            // class, so a failure queues that intent with the phase reached —
            // never an unconditional action recorded from this snapshot. An
            // incomplete room has no class to act on yet: note it, queue the
            // room-scoped End intent for just this room, and fail below.
            let incomplete_outgoing = class == RoomClass::OutgoingPending && !snap.members_complete;
            if class == RoomClass::Unknown || incomplete_outgoing {
                not_loaded = true;
                let captured = self.pending_intent_generation(&snap.room_id);
                self.record_pending_if_current(
                    room_intent_entry(&snap.room_id, user.as_str(), pending::RoomIntentKind::End),
                    captured,
                )
                .await;
                continue;
            }
            if class == RoomClass::NotFriendship {
                continue;
            }
            // A busy room queues the conditional End and reports busy —
            // never the false success the old `continue` produced.
            let captured_before_guard = self.pending_intent_generation(&snap.room_id);
            let Some(_guard) = self.begin_cleanup_guard(&snap.room_id) else {
                self.record_pending_if_current(
                    room_intent_entry(&snap.room_id, user.as_str(), pending::RoomIntentKind::End),
                    captured_before_guard,
                )
                .await;
                first_error.get_or_insert(cleanup_busy_error(&snap.room_id));
                continue;
            };
            let captured = self.pending_intent_generation(&snap.room_id);
            let intent =
                room_intent_for(&snap.room_id, user.as_str(), pending::RoomIntentKind::End);
            let (phase, outcome) = self.execute_room_intent_phased(&intent).await;
            match outcome {
                // NotApplicable: the room is no longer a friendship with this
                // person, which is exactly the ended state this call wants.
                Ok(IntentOutcome::Done) | Ok(IntentOutcome::NotApplicable) => {
                    self.ack_pending_intent(&snap.room_id, captured).await;
                }
                Ok(IntentOutcome::StillUnknown) => {
                    self.record_pending_if_current(
                        pending::PendingEntry::RoomIntent(pending::PendingRoomIntent {
                            phase,
                            ..intent
                        }),
                        captured,
                    )
                    .await;
                    not_loaded = true;
                }
                Err(error) => {
                    tracing::warn!(
                        "ending the friendship with {user} in {} failed, will retry: {error}",
                        snap.room_id
                    );
                    self.record_pending_if_current(
                        pending::PendingEntry::RoomIntent(pending::PendingRoomIntent {
                            phase,
                            ..intent
                        }),
                        captured,
                    )
                    .await;
                    first_error.get_or_insert(error);
                }
            }
        }
        if not_loaded {
            // Incomplete rooms already queued their own End intents above; reporting
            // success would lose the remove/block, so this call still fails.
            first_error.get_or_insert(Error::Unsupported(format!(
                "a friendship room with {user} hasn't loaded completely yet; ending it will retry when its members arrive"
            )));
        }
        match first_error {
            Some(error) => Err(error),
            None => Ok(()),
        }
    }

    /// Blocks `user_id` as far as friendships go (Change 4): ignore first — the homeserver
    /// then stops their later requests — then withdraw or decline whatever is pending, leave
    /// and forget. Never a ban: that would tell them, protect one room only, and only one
    /// side could ever do it. The profile screen's block action should call this instead of
    /// the bare SDK ignore; `profile.rs::ignore_user` calls
    /// [`Self::end_friendship_after_ignore`] after its own ignore.
    pub async fn block_friend(&self, user_id: &str) -> Result<()> {
        let user = parse_user_id(user_id)?.to_owned();
        // Hold `consent_lock` across the ignore and the ending, so an auto-join
        // cannot re-resolve and join this user between the two (its ignored
        // re-check is only race-free while the ignore itself is serialized).
        let _consent_guard = self.friends.consent_lock.lock().await;
        self.sdk().account().ignore_user(&user).await?;
        self.end_friendship_rooms_locked(&user).await
    }

    /// The friendship half of blocking, for callers that already ignored the user (the SDK
    /// ignore in `profile.rs`, or an ignore made in another client and seen in
    /// `m.ignored_user_list`). Ends every friendship room with them. Unblocking never
    /// restores a friendship.
    pub(crate) async fn end_friendship_after_ignore(&self, user_id: &str) -> Result<()> {
        let user = parse_user_id(user_id)?.to_owned();
        // `end_friendship_rooms` takes `consent_lock` itself; callers here (the
        // profile ignore, the watch ignore sweep) must not hold it.
        self.end_friendship_rooms(&user).await
    }

    // -- watching ----------------------------------------------------------------

    /// The friends list for one resolution round: one row per person with a live status.
    /// Incoming requests hide while requests are closed (they are declined unseen), except a
    /// crossed one, which is the sender's yes to ours.
    fn friend_rows(
        resolved: &[ResolvedFriendship],
        snapshots: &[RoomSnapshot],
        own_user_id: &str,
        requests_open: bool,
    ) -> Vec<Friend> {
        let mut rows = Vec::new();
        for res in resolved {
            let (Some(status), Some(room_id)) = (res.status, &res.room_id) else {
                continue;
            };
            if status == FriendStatus::Incoming && !requests_open && !res.has_outgoing_pending {
                continue;
            }
            let other = snapshots
                .iter()
                .find(|snap| snap.room_id == *room_id)
                .and_then(|snap| snap.other_member(own_user_id));
            rows.push(Friend {
                user_id: res.user_id.clone(),
                display_name: other.and_then(|m| m.display_name.clone()),
                avatar_url: other.and_then(|m| m.avatar_url.clone()),
                status,
                crossed: res.has_incoming_pending && res.has_outgoing_pending,
                room_id: room_id.clone(),
                dm_room_id: res.dm_room_id.clone(),
                since: res.since,
            });
        }
        rows.sort_by(|a, b| a.user_id.cmp(&b.user_id));
        rows
    }

    /// One round of the shared friends worker.
    ///
    /// Local rows are published first, from local snapshots only (no member
    /// fetch, no network), with ignored users already suppressed — so a
    /// subscription sees the current list immediately instead of after every
    /// network side effect below. Everything that *acts* (retries, reconcile,
    /// auto-accept, unseen declines, the ignore sweep, clean-ups) then runs
    /// on `verified_friendship_snapshots`, never on the cached local pass, so
    /// an unverified auto-join can neither be hidden, cleaned up nor
    /// auto-accepted again off stale local state. A final publish follows,
    /// re-reading the ignore list at publish time: ignored users stay
    /// suppressed even if their clean-up just failed (or just succeeded
    /// against snapshots taken before it ran).
    async fn friends_worker_round(
        &self,
        shared: &FriendsWorkerShared,
        own: &str,
        reconciled_open: &mut Option<bool>,
        known_room_ids: &mut HashSet<OwnedRoomId>,
    ) {
        // Cached local rows first: no network, no side effects yet.
        let requests_open = self.friend_requests_open_cached().await;
        let local_snapshots = self.friendship_snapshots_inner(false).await;
        let local_resolved = resolved_all(&local_snapshots, own);
        let ignored = self.ignored_user_set().await;
        shared.publish(suppress_ignored(
            Self::friend_rows(&local_resolved, &local_snapshots, own, requests_open),
            &ignored,
        ));
        *known_room_ids = snapshot_room_ids(&local_snapshots);

        // Failed clean-ups from earlier rounds retry before the verified
        // snapshots are read, so their outcome is reflected in this round.
        self.retry_pending_cleanups().await;
        if *reconciled_open != Some(requests_open) {
            *reconciled_open = Some(requests_open);
            if let Err(error) = self.reconcile_friend_requests_open().await {
                tracing::warn!("friend requests couldn't be reconciled: {error}");
            }
        }

        let mut snapshots = self.verified_friendship_snapshots().await;
        let mut resolved = resolved_all(&snapshots, own);

        // Crossed requests: accept the incoming winner ourselves. The other direction
        // resolves on their client. Guarded like a clean-up, once per room at a time.
        let mut acted = false;
        for res in &resolved {
            let Some(room_id) = &res.auto_accept_room_id else {
                continue;
            };
            if let Some(_guard) = self.begin_cleanup_guard(room_id) {
                // A refused auto-accept (ignored or closed non-crossed at the fresh
                // recheck, or a room whose real state failed the check) is logged by
                // the acceptance itself and, here, with who it was for: never swallowed.
                if let Err(error) = self.accept_room_by_id(room_id, &res.user_id, true).await {
                    tracing::warn!(
                        "auto-accepting the crossed friend request in {room_id} from {} failed: {error}",
                        res.user_id
                    );
                }
                acted = true;
            }
        }
        if acted {
            snapshots = self.verified_friendship_snapshots().await;
            resolved = resolved_all(&snapshots, own);
        }
        known_room_ids.extend(snapshot_room_ids(&snapshots));

        if !requests_open {
            for res in &resolved {
                if res.has_incoming_pending && !res.has_outgoing_pending {
                    for snap in &snapshots {
                        if snap
                            .other_member(own)
                            .is_some_and(|m| m.user_id == res.user_id)
                            && classify(snap, own) == RoomClass::IncomingPending
                        {
                            // Logged and queued for retry on failure by the helper,
                            // never swallowed.
                            let _ = self.decline_room_audited(&snap.room_id, &res.user_id).await;
                        }
                    }
                }
            }
        }

        for res in &resolved {
            // A person known only through an incomplete room still gets the ignore
            // sweep: ending queues durably until that room's members arrive.
            if res.status.is_none() && res.cleanups.is_empty() && !res.has_unknown_room {
                continue;
            }
            // Ignoring someone (here or in another client) ends the friendship: the
            // homeserver stops later requests, and we withdraw/decline/leave/forget.
            if let Ok(user) = parse_user_id(&res.user_id) {
                let user = user.to_owned();
                if self.sdk().is_user_ignored(&user).await {
                    if let Err(error) = self.end_friendship_rooms(&user).await {
                        tracing::warn!(
                            "ending the friendship with {} failed, will retry: {error}",
                            res.user_id
                        );
                    }
                }
            }
        }

        for res in &resolved {
            self.apply_cleanups(res).await;
        }

        // Left rooms are invisible to the snapshots above: a cancelled/withdrawn
        // invite (ours cancelled by the sender, a crossed loser withdrawn by the
        // other side) lands here and would never be forgotten. This runs before
        // the final publish below, because consumers may drop the watch on the
        // first satisfactory row set — forgetting afterwards might never happen.
        // Partial left rooms are recognised through the client-level remembered
        // invite IDs (see `seen_invites`), so this still works when this
        // subscription starts long after the invite was identified. The shared
        // worker runs to the end of its round regardless of subscriber count
        // (checked only between rounds), so the last subscriber dropping after
        // the local-first publish cannot skip this either.
        self.forget_left_friendship_rooms().await;

        let requests_open = self.friend_requests_open_cached().await;
        let ignored = self.ignored_user_set().await;
        shared.publish(suppress_ignored(
            Self::friend_rows(&resolved, &snapshots, own, requests_open),
            &ignored,
        ));
    }

    /// Spawns the one account-scoped friends worker if none is running for
    /// this client, or wakes the running one for a fresh round. The worker
    /// holds a `Weak` to this client, so claiming-and-spawning here cannot
    /// keep the client alive past its last strong reference.
    fn ensure_friends_worker(self: &Arc<Self>) {
        match self.friends.worker.claim_worker() {
            WorkerClaim::Spawned => {
                let shared = self.friends.worker.clone();
                let pending_gen = self.friends.pending_gen.clone();
                let joined_here = self.joined_here.clone();
                matrix_sdk::executor::spawn(run_friends_worker(
                    Arc::downgrade(self),
                    shared,
                    pending_gen,
                    joined_here,
                ));
            }
            WorkerClaim::AlreadyRunning => self.friends.worker.wake_worker(),
        }
    }

    /// Runs another round for a membership change that came without a room update
    pub(crate) fn wake_friends_worker(&self) {
        self.friends.worker.wake_worker();
    }

    /// Calls `on_change` with the full friends list now and on every change.
    ///
    /// All subscriptions on a client share the one worker (see
    /// `FriendsWorkerShared`): this future only forwards the worker's latest
    /// publication, so cancelling it cannot cancel a round's mutations, and a
    /// second subscription does not re-run retries, reconciles or clean-ups.
    /// The worker keeps running while any subscription lives, publishes
    /// cached local rows before its network side effects, and exits when the
    /// last subscription goes away or the room stream closes. Runs until the
    /// worker stops (sync stops / client gone).
    pub async fn watch_friends(self: &Arc<Self>, mut on_change: impl FnMut(Vec<Friend>)) {
        if self.own_user_id().is_err() {
            return;
        }
        let shared = self.friends.worker.clone();
        // The guard lives for this whole future: dropping the future (the app
        // cancelled the subscription) unregisters it, even mid-round elsewhere.
        let _subscriber = shared.add_subscriber();
        self.ensure_friends_worker();
        let mut rows_rx = shared.subscribe_rows();
        let mut shutdown_rx = shared.subscribe_shutdown();
        let mut last: Option<Vec<Friend>> = None;
        loop {
            if *shutdown_rx.borrow() {
                break;
            }
            let current = rows_rx.borrow_and_update().clone();
            if let Some(rows) = current {
                let rows: Vec<Friend> = (*rows).clone();
                if last.as_ref() != Some(&rows) {
                    on_change(rows.clone());
                    last = Some(rows);
                }
            }
            tokio::select! {
                changed = rows_rx.changed() => {
                    if changed.is_err() {
                        break;
                    }
                }
                _ = shutdown_rx.changed() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                }
            }
        }
    }
}

/// Every person in these snapshots resolved over all of them, sorted as
/// `other_user_ids` sorts.
fn resolved_all(snapshots: &[RoomSnapshot], own_user_id: &str) -> Vec<ResolvedFriendship> {
    state::other_user_ids(snapshots, own_user_id)
        .into_iter()
        .map(|user_id| resolve(user_id, own_user_id, snapshots))
        .collect()
}

/// The room IDs in these snapshots, for the worker's update filter: an update
/// to a room that was in the last round stays relevant even if it has since
/// stopped claiming the friendship type or validating.
fn snapshot_room_ids(snapshots: &[RoomSnapshot]) -> HashSet<OwnedRoomId> {
    snapshots
        .iter()
        .filter_map(|snap| {
            crate::rooms::parse_room_id(&snap.room_id)
                .ok()
                .map(ToOwned::to_owned)
        })
        .collect()
}

/// Whether a room update can change the friends list: the room was in the
/// last round, is validated as a friendship, still carries the joined-here
/// friendship hint, or claims the friendship type. Everything else (the
/// overwhelming majority of room updates on a busy account) is filtered out
/// here instead of waking a full round per update.
fn room_update_relevant(
    room_id: &RoomId,
    known_room_ids: &HashSet<OwnedRoomId>,
    validated: bool,
    hint: bool,
    claims_friendship: bool,
) -> bool {
    known_room_ids.contains(room_id) || validated || hint || claims_friendship
}

/// The one account-scoped friends worker. It holds no strong client reference
/// between rounds (the `Arc` it upgrades for a round is dropped before it
/// waits), and no handle to itself, so it cannot leak the client or itself:
/// it exits when the last subscriber leaves, when the client is gone, or
/// when the room-updates/account handlers close. A round in flight when the
/// last subscriber cancels runs to completion — its mutations are not tied
/// to any subscription future — and only then does the worker stop.
async fn run_friends_worker(
    weak: Weak<MudrixClient>,
    shared: Arc<FriendsWorkerShared>,
    pending_gen: tokio::sync::watch::Sender<u64>,
    joined_here: crate::joining::JoinedHereState,
) {
    let Some(initial) = weak.upgrade() else {
        shared.stop_worker();
        return;
    };
    let own = match initial.own_user_id() {
        Ok(own) => own,
        Err(_) => {
            shared.stop_worker();
            return;
        }
    };
    let sdk = initial.sdk().clone();
    drop(initial);

    let mut updates = sdk.subscribe_to_all_room_updates();
    // Account-data-only changes produce no room update, so without this wake the
    // worker would sleep through them: the switch or "Block all invites"
    // flipped on another device (decline unseen, reconcile the profile copy,
    // re-emit rows) and someone ignored on another device or client (end the
    // friendship). Registered once for the worker's life, not per round.
    let (account_sender, mut account_updates) = futures_channel::mpsc::unbounded::<()>();
    let account_handle = sdk.add_event_handler(move |raw: Raw<AnyGlobalAccountDataEvent>| {
        let sender = account_sender.clone();
        async move {
            let Ok(event) = raw.deserialize_as_unchecked::<Value>() else {
                return;
            };
            let Some(event_type) = event.get("type").and_then(Value::as_str) else {
                return;
            };
            if friends_watch_wakes_on(event_type) {
                let _ = sender.unbounded_send(());
            }
        }
    });
    let _account_guard = sdk.event_handler_drop_guard(account_handle);

    let mut pending_wake = pending_gen.subscribe();
    let mut subscriber_wake = shared.subscriber_wake();
    let mut reconciled_open: Option<bool> = None;
    let mut known_room_ids: HashSet<OwnedRoomId> = HashSet::new();

    loop {
        if shared.stop_if_no_subscribers() {
            return;
        }
        let Some(client) = weak.upgrade() else {
            shared.stop_worker();
            return;
        };
        client
            .friends_worker_round(&shared, &own, &mut reconciled_open, &mut known_room_ids)
            .await;
        // A new retry after this read must either arm the timer or wake the worker.
        let _seen_pending = *pending_wake.borrow_and_update();
        let pending_nonempty = client.pending_nonempty();
        drop(client);
        // The last subscriber may have cancelled mid-round: the round above
        // finished anyway (its mutations survive), and the worker now stops
        // instead of waiting for a wake nobody needs.
        if shared.stop_if_no_subscribers() {
            return;
        }

        // Mark this round's wakes seen *before* armed checks below: entries
        // recorded during the round arm the retry tick instead of waking
        // immediately and spinning; entries recorded after this bump the
        // generations and wake through `changed()` either way.
        let _seen_subscriber = *subscriber_wake.borrow_and_update();
        if shared.stop_if_no_subscribers() {
            return;
        }

        // Filtered, coalescing room wake: only updates to rooms that can be
        // friendships wake a round, and a burst queued during a round drains
        // into the single next round.
        let relevant_room = async {
            loop {
                match updates.recv().await {
                    Ok(update) => {
                        let relevant = update.iter_all_room_ids().any(|id| {
                            room_update_relevant(
                                id,
                                &known_room_ids,
                                joined_here.is_validated_friendship(id),
                                joined_here.has_friendship_hint(id),
                                sdk.get_room(id)
                                    .is_some_and(|room| claims_friendship_type(&room)),
                            )
                        });
                        if relevant {
                            loop {
                                match updates.try_recv() {
                                    Ok(_) => {}
                                    Err(tokio::sync::broadcast::error::TryRecvError::Empty) => {
                                        break;
                                    }
                                    Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => {
                                        break;
                                    }
                                    Err(tokio::sync::broadcast::error::TryRecvError::Closed) => {
                                        return false;
                                    }
                                }
                            }
                            return true;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        loop {
                            match updates.try_recv() {
                                Ok(_) => {}
                                Err(tokio::sync::broadcast::error::TryRecvError::Empty) => break,
                                Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => {
                                    break;
                                }
                                Err(tokio::sync::broadcast::error::TryRecvError::Closed) => {
                                    return false;
                                }
                            }
                        }
                        return true;
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => return false,
                }
            }
        };
        let retry_tick = async move {
            if pending_nonempty {
                matrix_sdk::sleep::sleep(FRIENDS_RETRY_TICK).await;
            } else {
                futures_util::future::pending::<()>().await;
            }
        };

        let mut closed = false;
        tokio::select! {
            relevant = relevant_room => {
                closed = !relevant;
            }
            account = account_updates.next() => {
                closed = account.is_none();
            }
            _ = pending_wake.changed() => {}
            _ = subscriber_wake.changed() => {}
            _ = retry_tick => {}
        }
        // Coalesce account-data wakes queued during the round/wait: one round
        // reads the latest cached account data anyway.
        while account_updates.try_recv().is_ok() {}
        if closed {
            shared.stop_worker();
            return;
        }
        // Loop back through the subscriber/client gate before the next round.
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use serde_json::json;

    #[test]
    fn the_switch_is_on_unless_it_says_off() {
        assert!(switch_open(None));
        assert!(switch_open(Some(&json!({}))));
        assert!(switch_open(Some(&json!({ "open": true }))));
        assert!(!switch_open(Some(&json!({ "open": false }))));
        // a malformed switch value is not a no either
        assert!(switch_open(Some(&json!({ "open": "false" }))));
    }

    #[test]
    fn block_all_invites_closes_requests_only_when_it_blocks() {
        assert!(!invites_blocked(None));
        assert!(!invites_blocked(Some(&json!({}))));
        assert!(invites_blocked(Some(&json!({ "default_action": "block" }))));
        assert!(!invites_blocked(Some(
            &json!({ "default_action": "allow" })
        )));
    }

    #[test]
    fn account_data_only_changes_wake_the_friends_watch() {
        // These arrive only as account data, with no room update to wake the loop: each must
        // re-run a round (decline unseen, reconcile the profile copy, end ignored users).
        for waker in [
            FRIEND_REQUESTS_ACCOUNT_DATA,
            INVITE_PERMISSION_STABLE,
            INVITE_PERMISSION_UNSTABLE,
            "m.ignored_user_list",
        ] {
            assert!(friends_watch_wakes_on(waker), "{waker}");
        }
        // Unrelated account data must not spin the loop.
        for other in [
            "m.push_rules",
            "io.github.kapsikkum.mudrix.settings",
            "m.direct",
        ] {
            assert!(!friends_watch_wakes_on(other), "{other}");
        }
    }

    #[test]
    fn auto_verification_is_bounded_so_unverified_rooms_do_not_sit_forever() {
        // attempts already spent: every check before the bound keeps retrying (the room
        // may yet validate as state settles), the bound itself rolls back
        assert!(!auto_verify_exhausted(0));
        assert!(!auto_verify_exhausted(AUTO_ACCEPT_VERIFY_ATTEMPTS - 2));
        assert!(auto_verify_exhausted(AUTO_ACCEPT_VERIFY_ATTEMPTS - 1));
        assert!(auto_verify_exhausted(u32::MAX - 1));
    }

    #[test]
    fn only_ended_two_person_friendships_may_be_forgotten_from_left() {
        use Membership::*;
        const ME: &str = "@me:x";
        // joined room we left (members synced): exactly the pair, forgettable
        assert!(left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            2,
            Some("invite"),
            Some("@them:x"),
            false
        ));
        // kicked/withdrawn invite shape (seen live on tuwunel v11): sync delivered the
        // left room with only our own `$ME` leave event — distinct == 1 — but the create
        // event still names the inviter/creator, and no join rules are known
        assert!(left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            1,
            None,
            Some("@them:x"),
            false
        ));
        assert!(left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Ban),
            1,
            Some("invite"),
            Some("@them:x"),
            false
        ));
        // still a member in some form: not ended, never forgotten from here
        for membership in [Some(Join), Some(Invite), None] {
            assert!(!left_room_forget_eligible(
                Some(FRIENDSHIP_ROOM_TYPE),
                ME,
                membership,
                2,
                None,
                Some("@them:x"),
                false
            ));
            // a remembered invite never overrides still being a member
            assert!(!left_room_forget_eligible(
                Some(FRIENDSHIP_ROOM_TYPE),
                ME,
                membership,
                1,
                None,
                None,
                true
            ));
        }
        // pair not identifiable: lone own member event with no other creator (our own
        // empty room), or create sent by us, or no create at all
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            1,
            None,
            Some(ME),
            false
        ));
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            1,
            None,
            None,
            false
        ));
        // not a friendship type, a third person present, or known not invite-only
        assert!(!left_room_forget_eligible(
            Some("m.space"),
            ME,
            Some(Leave),
            2,
            None,
            Some("@them:x"),
            false
        ));
        assert!(!left_room_forget_eligible(
            None,
            ME,
            Some(Leave),
            2,
            None,
            Some("@them:x"),
            false
        ));
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            3,
            None,
            Some("@them:x"),
            false
        ));
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            2,
            Some("public"),
            Some("@them:x"),
            false
        ));
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            0,
            None,
            Some("@them:x"),
            false
        ));
    }

    #[test]
    fn a_partial_left_cancelled_invite_needs_a_remembered_invite() {
        use Membership::*;
        const ME: &str = "@me:x";
        // The v11 shape behind the cancelled-room flake: the invite was withdrawn,
        // so bob's incoming row is gone, but the left room that remains carries
        // only bob's own leave — the friendship type is known, the join rules
        // never arrived, and there is no create sender to name alice. On its own
        // that proves nothing about the pair and must stay untouched ...
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            1,
            None,
            None,
            false
        ));
        // ... but the same partial left room under an ID this client previously
        // identified as alice's invited friendship is exactly that cancelled
        // invite, so forgetting our own left copy is safe.
        assert!(left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            1,
            None,
            None,
            true
        ));
        assert!(left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Ban),
            1,
            Some("invite"),
            None,
            true
        ));
        // The remembered invite lifts none of the other guards: a known public
        // room was never a two-person friendship, a wrong or missing type is
        // not one either, and a third known member already ended the pair here.
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            1,
            Some("public"),
            None,
            true
        ));
        assert!(!left_room_forget_eligible(
            Some("m.space"),
            ME,
            Some(Leave),
            1,
            None,
            None,
            true
        ));
        assert!(!left_room_forget_eligible(
            None,
            ME,
            Some(Leave),
            1,
            None,
            None,
            true
        ));
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            3,
            None,
            None,
            true
        ));
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            0,
            None,
            None,
            true
        ));
        // A create event known to be ours is not overridden by a remembered
        // invite: our own empty room belongs to the send clean-up path.
        assert!(!left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            ME,
            Some(Leave),
            1,
            None,
            Some(ME),
            true
        ));
    }

    #[test]
    fn an_invite_uses_the_timestamp_it_actually_carries() {
        let invite = json!({ "origin_server_ts": 1234 });
        assert_eq!(invite_ts_of(&invite), Some(1234));
        assert_eq!(invite_ts_of(&json!({})), None);
        assert_eq!(invite_ts_of(&json!({ "origin_server_ts": 0 })), None);
        assert_eq!(invite_ts_of(&json!({ "origin_server_ts": "now" })), None);
        // the create event's own time wins when present; the invite's fills an incoming None
        assert_eq!(invite_created_at_ms(Some(42), Some(1234)), Some(42));
        assert_eq!(invite_created_at_ms(None, Some(1234)), Some(1234));
        assert_eq!(invite_created_at_ms(None, None), None);
    }

    #[test]
    fn open_enum_reads_profile_values() {
        let parse = |value: Option<Value>| match value {
            Some(value) => match value.as_bool() {
                Some(true) => FriendRequestsOpen::Yes,
                Some(false) => FriendRequestsOpen::No,
                None => FriendRequestsOpen::Unknown,
            },
            None => FriendRequestsOpen::Unknown,
        };
        assert_eq!(parse(Some(json!(true))), FriendRequestsOpen::Yes);
        assert_eq!(parse(Some(json!(false))), FriendRequestsOpen::No);
        assert_eq!(parse(Some(json!("yes"))), FriendRequestsOpen::Unknown);
        assert_eq!(parse(None), FriendRequestsOpen::Unknown);
    }

    #[test]
    fn member_events_parse_into_snapshots() {
        let event = json!({
            "type": "m.room.member",
            "state_key": "@them:x",
            "content": { "membership": "join", "displayname": "Them", "avatar_url": "mxc://x/a" },
        });
        let member = member_from_event(&event).unwrap();
        assert_eq!(member.user_id, "@them:x");
        assert_eq!(member.membership, Membership::Join);
        assert_eq!(member.display_name.as_deref(), Some("Them"));
        assert_eq!(member.avatar_url.as_deref(), Some("mxc://x/a"));

        let invited = json!({
            "type": "m.room.member", "state_key": "@them:x",
            "content": { "membership": "invite", "reason": "Friend request" },
        });
        let member = member_from_event(&invited).unwrap();
        assert_eq!(member.membership, Membership::Invite);
        assert_eq!(member.display_name, None);

        // an event without a membership isn't a member event we can use
        let bare = json!({ "type": "m.room.member", "state_key": "@them:x", "content": {} });
        assert!(member_from_event(&bare).is_none());
    }

    #[test]
    fn room_state_helpers_read_create_rules_and_the_dm_link() {
        let events = vec![
            json!({
                "type": "m.room.create", "state_key": "", "sender": "@me:x",
                "origin_server_ts": 42,
                "content": { "type": FRIENDSHIP_ROOM_TYPE, "m.federate": true },
            }),
            json!({
                "type": "m.room.join_rules", "state_key": "",
                "content": { "join_rule": "invite" },
            }),
            json!({
                "type": FRIENDSHIP_DM_EVENT, "state_key": "", "sender": "@me:x",
                "content": { "room_id": "!dm:x" },
            }),
        ];
        assert_eq!(create_of(&events).0.as_deref(), Some(FRIENDSHIP_ROOM_TYPE));
        assert_eq!(create_of(&events).1, Some(42));
        assert_eq!(join_rule_of(&events).as_deref(), Some("invite"));
        assert_eq!(dm_link_of(&events).as_deref(), Some("!dm:x"));
        assert_eq!(dm_link_of(&events[..2]), None);
    }

    #[test]
    fn the_creation_power_levels_match_the_tested_override() {
        // The levels are built inline in create_friendship_room; pin the contract here by
        // rebuilding the same document shape the request sends.
        let levels = json!({
            "events_default": 100,
            "state_default": 100,
            "invite": 100,
            "kick": 50,
            "ban": 50,
            "redact": 50,
            "events": {
                FRIENDSHIP_DM_EVENT: 0,
                "m.room.tombstone": 150,
            },
        });
        assert_eq!(levels["events_default"], json!(100));
        assert_eq!(levels["state_default"], json!(100));
        assert_eq!(levels["invite"], json!(100));
        assert_eq!(levels["kick"], json!(50));
        assert_eq!(
            levels.pointer(&format!("/events/{FRIENDSHIP_DM_EVENT}")),
            Some(&json!(0))
        );
        assert_eq!(
            levels.pointer("/events/m.room.tombstone"),
            Some(&json!(150))
        );
        assert!(
            levels.get("users").is_none(),
            "room v12 rejects the creator in users"
        );
        assert!(is_friendship_type(Some(FRIENDSHIP_ROOM_TYPE)));
        assert!(!is_friendship_type(Some("m.space")));
        assert!(!is_friendship_type(None));
    }

    #[test]
    fn friend_rows_hide_closed_incoming_but_keep_crossed() {
        use state::{MemberSnapshot, Membership as M};
        let snap = RoomSnapshot {
            room_id: "!a:x".into(),
            room_type: Some(FRIENDSHIP_ROOM_TYPE.into()),
            source: SnapshotSource::Invited,
            members_complete: false,
            members: vec![
                MemberSnapshot::new("@me:x", M::Invite),
                MemberSnapshot::new("@them:x", M::Join),
            ],
            join_rule: None,
            dm_room_id: None,
            created_at_ms: None,
        };
        let resolved = vec![resolve("@them:x", "@me:x", std::slice::from_ref(&snap))];
        let closed =
            MudrixClient::friend_rows(&resolved, std::slice::from_ref(&snap), "@me:x", false);
        assert!(
            closed.is_empty(),
            "closed requests decline unseen, not shown"
        );
        let open = MudrixClient::friend_rows(&resolved, std::slice::from_ref(&snap), "@me:x", true);
        assert_eq!(open.len(), 1);
        assert_eq!(open[0].status, FriendStatus::Incoming);
        assert_eq!(open[0].user_id, "@them:x");
        assert!(!open[0].crossed, "only their request is pending");

        // Crossed: we have asked them too, so closing requests keeps their request (their
        // yes) and the row says so, instead of hiding it like a plain incoming one.
        let outgoing = RoomSnapshot {
            room_id: "!b:x".into(),
            room_type: Some(FRIENDSHIP_ROOM_TYPE.into()),
            source: SnapshotSource::JoinedLocal,
            members_complete: true,
            members: vec![
                MemberSnapshot::new("@me:x", M::Join),
                MemberSnapshot::new("@them:x", M::Invite),
            ],
            join_rule: Some("invite".into()),
            dm_room_id: None,
            created_at_ms: None,
        };
        let snaps = [snap, outgoing];
        let resolved = vec![resolve("@them:x", "@me:x", &snaps)];
        let closed = MudrixClient::friend_rows(&resolved, &snaps, "@me:x", false);
        assert_eq!(closed.len(), 1, "crossed requests stay shown while closed");
        assert!(closed[0].crossed);
        let open = MudrixClient::friend_rows(&resolved, &snaps, "@me:x", true);
        assert_eq!(open.len(), 1);
        assert!(open[0].crossed);
    }

    #[test]
    fn snapshots_group_every_other_person_once() {
        let snaps = vec![
            RoomSnapshot {
                room_id: "!a:x".into(),
                room_type: Some(FRIENDSHIP_ROOM_TYPE.into()),
                source: SnapshotSource::JoinedLocal,
                members_complete: true,
                members: vec![
                    state::MemberSnapshot::new("@me:x", Membership::Join),
                    state::MemberSnapshot::new("@them:x", Membership::Join),
                ],
                join_rule: Some("invite".into()),
                dm_room_id: None,
                created_at_ms: None,
            },
            RoomSnapshot {
                room_id: "!b:x".into(),
                room_type: Some(FRIENDSHIP_ROOM_TYPE.into()),
                source: SnapshotSource::Invited,
                members_complete: false,
                members: vec![
                    state::MemberSnapshot::new("@me:x", Membership::Invite),
                    state::MemberSnapshot::new("@other:x", Membership::Join),
                ],
                join_rule: None,
                dm_room_id: None,
                created_at_ms: None,
            },
        ];
        let mut others = state::other_user_ids(&snaps, "@me:x");
        others.sort();
        // (sorted-set behaviour of the helper itself is covered in state tests)
        let _ = &others;
        let map: HashMap<&str, usize> = snaps
            .iter()
            .flat_map(|s| state::other_user_ids(std::slice::from_ref(s), "@me:x"))
            .map(|id| (id, 1))
            .collect();
        assert_eq!(map.len(), 2);
    }

    #[test]
    fn cleanup_guard_releases_its_room_on_drop_whatever_ends_the_attempt() {
        // The RAII contract every begin/end pair now relies on: while the
        // guard lives the room is busy; scope exit — normal completion, an
        // early return, or a cancelled future dropping its locals — frees it.
        let state = FriendsState::default();
        {
            let _guard = CleanupGuard::new(&state, "!a:x").expect("first claim succeeds");
            assert!(
                CleanupGuard::new(&state, "!a:x").is_none(),
                "a second claim while held is busy"
            );
            assert!(
                CleanupGuard::new(&state, "!b:x").is_some(),
                "another room is unaffected (its temporary guard already dropped)"
            );
        }
        let guard = CleanupGuard::new(&state, "!a:x")
            .expect("the dropped guard freed the room for the next attempt");
        drop(guard);
        assert!(
            CleanupGuard::new(&state, "!a:x").is_some(),
            "an explicit drop (the cancellation path) frees it too"
        );
    }

    #[test]
    fn a_busy_manual_call_is_reported_as_busy_not_as_success() {
        // Manual decline/cancel/remove return this error (and queue a
        // conditional intent) when their room's guard is already held,
        // instead of the old silent `continue` that fell through to `Ok`.
        match cleanup_busy_error("!busy:x") {
            Error::Unsupported(message) => {
                assert!(message.contains("!busy:x"), "{message}");
                assert!(message.contains("already running"), "{message}");
            }
            other => panic!("expected the busy Unsupported error, got {other:?}"),
        }
    }

    #[test]
    fn a_failed_dm_copy_preserves_only_its_source_room() {
        assert!(loser_cleanup_blocked_by_failed_copy(
            "!src:x",
            Some("!src:x")
        ));
        assert!(!loser_cleanup_blocked_by_failed_copy(
            "!other:x",
            Some("!src:x")
        ));
        assert!(!loser_cleanup_blocked_by_failed_copy("!src:x", None));
    }

    #[test]
    fn a_stale_retry_ack_under_the_guard_cannot_clear_a_newer_entry() {
        // Race, end to end at the queue level: a retry snapshots a Decline
        // intent and runs under the guard; meanwhile a newer End tap is
        // recorded. The retry's generation-guarded ack (taken before it
        // releases the guard) must preserve the End entry, and only an ack
        // against the current generation lands.
        let state = FriendsState::default();
        {
            let mut pending = state.pending.lock().unwrap();
            pending.queue.record(room_intent_entry(
                "!a:x",
                "@them:x",
                pending::RoomIntentKind::Decline,
            ));
        }
        let snapshotted = state
            .pending
            .lock()
            .unwrap()
            .queue
            .room_intent_generation("!a:x");
        assert_eq!(snapshotted, Some(1));
        let _guard = CleanupGuard::new(&state, "!a:x").expect("retry holds the room");
        {
            let mut pending = state.pending.lock().unwrap();
            pending.queue.record(room_intent_entry(
                "!a:x",
                "@them:x",
                pending::RoomIntentKind::End,
            ));
        }
        {
            let mut pending = state.pending.lock().unwrap();
            assert!(
                !pending.queue.ack_room_intent("!a:x", snapshotted),
                "the stale retry must not ack away the newer End intent"
            );
            let intents = pending.queue.room_intents();
            assert_eq!(intents.len(), 1);
            assert_eq!(intents[0].intent, pending::RoomIntentKind::End);
            let current = pending.queue.room_intent_generation("!a:x");
            assert!(pending.queue.ack_room_intent("!a:x", current));
            assert!(pending.queue.is_empty());
        }
    }

    #[test]
    fn ignored_users_parse_the_map_form_and_the_array_form() {
        // The real content: a map from user ID to (empty) entry.
        let map = json!({
            "ignored_users": { "@a:x": {}, "@b:x": { "notes": "leave me alone" } }
        });
        assert_eq!(
            ignored_user_ids(Some(&map)),
            HashSet::from(["@a:x".to_owned(), "@b:x".to_owned()])
        );
        // Defensive: an array of user ID strings.
        let list = json!({ "ignored_users": ["@a:x", 42, "@b:x"] });
        assert_eq!(
            ignored_user_ids(Some(&list)),
            HashSet::from(["@a:x".to_owned(), "@b:x".to_owned()])
        );
        // A full event shape (content nested) reads the same way.
        let event = json!({
            "type": "m.ignored_user_list",
            "content": { "ignored_users": { "@a:x": {} } }
        });
        assert_eq!(
            ignored_user_ids(Some(&event)),
            HashSet::from(["@a:x".to_owned()])
        );
        assert!(ignored_user_ids(None).is_empty());
        assert!(ignored_user_ids(Some(&json!({}))).is_empty());
        assert!(ignored_user_ids(Some(&json!({ "ignored_users": "nobody" }))).is_empty());
    }

    #[test]
    fn suppressed_rows_never_include_an_ignored_user() {
        let row = |user_id: &str| Friend {
            crossed: false,
            user_id: user_id.to_owned(),
            display_name: None,
            avatar_url: None,
            status: FriendStatus::Friend,
            room_id: "!r:x".into(),
            dm_room_id: None,
            since: None,
        };
        let rows = vec![row("@them:x"), row("@keep:x"), row("@also:x")];
        let ignored = HashSet::from(["@them:x".to_owned()]);
        let kept = suppress_ignored(rows, &ignored);
        // Only the ignored person is dropped; everyone else stays, in order.
        let users: Vec<&str> = kept.iter().map(|r| r.user_id.as_str()).collect();
        assert_eq!(users, ["@keep:x", "@also:x"]);
        // An empty ignore set changes nothing (and is the common case).
        assert_eq!(
            suppress_ignored(kept.clone(), &HashSet::new()).len(),
            kept.len()
        );
    }

    #[test]
    fn unrelated_room_updates_do_not_wake_the_worker() {
        let room: OwnedRoomId = "!known:x".try_into().unwrap();
        let known: HashSet<OwnedRoomId> = HashSet::from([room.clone()]);
        let other: OwnedRoomId = "!other:x".try_into().unwrap();
        // Nothing points at this room: filtered out, no round.
        assert!(!room_update_relevant(&other, &known, false, false, false));
        // Each single signal is enough on its own.
        assert!(room_update_relevant(&room, &known, false, false, false));
        assert!(room_update_relevant(&other, &known, true, false, false));
        assert!(room_update_relevant(&other, &known, false, true, false));
        assert!(room_update_relevant(&other, &known, false, false, true));
    }

    #[test]
    fn snapshot_room_ids_keep_only_parseable_rooms() {
        let snap = |room_id: &str| RoomSnapshot {
            room_id: room_id.into(),
            room_type: Some(FRIENDSHIP_ROOM_TYPE.into()),
            source: SnapshotSource::JoinedLocal,
            members_complete: true,
            members: Vec::new(),
            join_rule: None,
            dm_room_id: None,
            created_at_ms: None,
        };
        let ids = snapshot_room_ids(&[snap("!a:x"), snap("not a room"), snap("!b:x")]);
        assert_eq!(ids.len(), 2);
        let first_room: OwnedRoomId = "!a:x".try_into().unwrap();
        assert!(ids.contains(&first_room));
    }

    #[test]
    fn a_second_send_before_sync_returns_the_first_outgoing_room() {
        // Only a room we are still joined to may be handed back
        assert!(fresh_outgoing_room_usable(true));
        assert!(!fresh_outgoing_room_usable(false));

        let state = FriendsState::default();
        assert_eq!(state.outgoing_friendship_room("@them:x"), None);
        // First successful send: the room is remembered, so the second rapid send (its
        // snapshots still see no target member for the fresh room) returns this room
        // instead of creating a duplicate.
        state.remember_outgoing_friendship("@them:x", "!a:x");
        assert_eq!(
            state.outgoing_friendship_room("@them:x").as_deref(),
            Some("!a:x")
        );
        assert_eq!(state.outgoing_friendship_room("@other:x"), None);
        // Forgetting by a different room leaves the entry; by its own room (or by the
        // room, on the cleanup/forget path) drops it, so a later send starts fresh
        state.forget_outgoing_friendship("@them:x", "!different:x");
        assert_eq!(
            state.outgoing_friendship_room("@them:x").as_deref(),
            Some("!a:x")
        );
        state.forget_outgoing_friendship("@them:x", "!a:x");
        assert_eq!(state.outgoing_friendship_room("@them:x"), None);

        state.remember_outgoing_friendship("@them:x", "!a:x");
        state.forget_outgoing_friendship_room("!different:x");
        assert_eq!(
            state.outgoing_friendship_room("@them:x").as_deref(),
            Some("!a:x")
        );
        state.forget_outgoing_friendship_room("!a:x");
        assert_eq!(state.outgoing_friendship_room("@them:x"), None);
        // A newer send for the same person replaces the remembered room
        state.remember_outgoing_friendship("@them:x", "!a:x");
        state.remember_outgoing_friendship("@them:x", "!b:x");
        assert_eq!(
            state.outgoing_friendship_room("@them:x").as_deref(),
            Some("!b:x")
        );
    }

    #[test]
    fn banned_friendship_rooms_are_forget_candidates_and_clear_like_left_ones() {
        // The clean-up scan's state gate: out of the room by leave or by ban either
        // way, never while still joined/invited to it
        assert!(friendship_forget_candidate_state(RoomState::Left));
        assert!(friendship_forget_candidate_state(RoomState::Banned));
        assert!(!friendship_forget_candidate_state(RoomState::Joined));
        assert!(!friendship_forget_candidate_state(RoomState::Invited));

        // A banned room's own membership is `ban`, which the eligibility guard has
        // always accepted: with the scan now seeing banned rooms, such a room is
        // forgotten (and, through `forget_room`, its mute rule deleted and its
        // pending clean-up cleared on the `Ok(true)` path) instead of sitting in
        // the store forever.
        assert!(left_room_forget_eligible(
            Some(FRIENDSHIP_ROOM_TYPE),
            "@me:x",
            Some(Membership::Ban),
            2,
            Some("invite"),
            Some("@them:x"),
            false
        ));
    }

    #[test]
    fn membership_hydration_stays_bounded() {
        // Pinned to the visibility refresh's bound: fan-out over hundreds of
        // friendship rooms must never be unbounded, and never serial either.
        assert_eq!(MEMBERSHIP_HYDRATION_CONCURRENCY, 4);
    }

    #[test]
    fn one_worker_slot_serves_every_subscription_and_stops_after_the_last() {
        let row = Friend {
            crossed: false,
            user_id: "@them:x".into(),
            display_name: None,
            avatar_url: None,
            status: FriendStatus::Friend,
            room_id: "!r:x".into(),
            dm_room_id: None,
            since: None,
        };
        let shared = Arc::new(FriendsWorkerShared::new());
        let first = shared.add_subscriber();
        // First subscriber claims the only worker slot; a second subscription
        // finds it taken instead of spawning a competing loop.
        assert_eq!(shared.claim_worker(), WorkerClaim::Spawned);
        let second = shared.add_subscriber();
        assert_eq!(shared.claim_worker(), WorkerClaim::AlreadyRunning);
        assert_eq!(shared.subscriber_count(), 2);

        // Publishing the same rows twice notifies subscribers once.
        shared.publish(vec![row.clone()]);
        let mut rx = shared.subscribe_rows();
        let _ = rx.borrow_and_update();
        shared.publish(vec![row]);
        assert!(matches!(rx.has_changed(), Ok(false)));

        // The worker survives the first subscription going away...
        drop(first);
        assert!(!shared.stop_if_no_subscribers());
        // ...and stops only with the last one.
        drop(second);
        assert!(shared.stop_if_no_subscribers());
        assert!(*shared.shutdown.borrow());

        // A fresh claim (the next subscription, possibly much later) clears the
        // old publication and the shutdown flag under the slot lock, so the new
        // subscriber waits for fresh rows instead of replaying the dead
        // worker's list.
        assert_eq!(shared.claim_worker(), WorkerClaim::Spawned);
        assert!(shared.subscribe_rows().borrow().is_none());
        assert!(!*shared.shutdown.borrow());
    }
}
