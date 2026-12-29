//! Live friendship-room visibility and DM-hint verification (#443 audit fixes).
//!
//! The room-list filter used to snapshot the validated friendship IDs (and wait on a
//! serial `sync_members` per room) when it was built, so a friendship accepted after
//! that stayed visible, and a room that stopped being a friendship (rejected, or a
//! third member joined) stayed hidden. Instead the filter reads a live set
//! ([`crate::joining::JoinedHereState`]) that a background refresh recomputes from
//! local state after hydrating members off the startup path; the set changing bumps
//! the joins-changed watch, which rebuilds the room-list filter.
//!
//! Joined-here hints drop only inside that same publish: a pass hydrates
//! (bounded concurrency), recomputes validation from local state, rechecks
//! each stored join against its current room state, and then installs the
//! validated set and drops the classified hints under one wake
//! (`JoinedHereState::publish_friendship_visibility`). Settling joins from
//! anywhere else — a room-list diff, or a pass that drops the hint before
//! storing validation — flashes a valid friendship into the list in the gap,
//! because the rebuild the drop wakes reads an empty validated set. A room
//! still `Unknown` after its bounded hydration attempt is classified by that
//! attempt: its hint drops with it not validated, so it shows as an unknown
//! (or, when the classification is definite, ordinary) room until a later
//! pass hydrates and validates it.
//!
//! The DM link in a friendship room is only a hint. [`dm_hint_verified`] is the pure
//! decision behind following it: the target must be a plain two-person direct room
//! with that user — never a space, a group, or another friendship room.

use std::collections::HashSet;

use futures_util::{stream, StreamExt};
use matrix_sdk::{
    ruma::{OwnedRoomId, RoomId},
    Client, Room,
};

use super::{
    claims_friendship_type, create_of, local_event, local_events, room_type_string, snapshot_of,
    FRIENDSHIP_DM_EVENT,
};
use crate::{
    friends::state::{validate, RejectReason, RoomSnapshot, SnapshotSource, Validation},
    joining::JoinedHereState,
};

/// Whether the room-list filter must hide a room as a friendship. All three inputs are
/// live (recomputed per filter evaluation): the room is in the validated set, it is an
/// invite claiming the friendship type, or it was joined here from such an invite and
/// has not settled yet. A room in none of them — rejected after joining, a third
/// member arrived, its join settled — is an ordinary visible room.
///
/// Sampling order matters for the last two inputs: callers must read
/// `joined_here_hint` before `validated` (see `rooms.rs::build_filter` and
/// `JoinedHereState::publish_friendship_visibility`), so a publish racing the
/// read yields the old pair or the new pair, never a dropped hint beside a
/// stale validated set.
pub(crate) fn friendship_room_hidden(
    validated: bool,
    invited_claimed: bool,
    joined_here_hint: bool,
) -> bool {
    validated || invited_claimed || joined_here_hint
}

/// Whether a room we created for a friendship is hidden although it isn't validated.
/// Sending a request makes the room first and invites second, so it has its type long
/// before it has a second member or a complete member list, and it would flash up as an
/// unnamed room (here, on our other devices, and at every start until the members load).
///
/// Only rooms this account created: a friendship type on somebody else's room proves
/// nothing until it validates. `rejected` is the last refresh finding that the room is
/// something else after all (see [`own_room_rejected`]), which lists it again.
pub(crate) fn own_friendship_hidden(
    joined: bool,
    type_claims: bool,
    created_by_us: bool,
    rejected: bool,
) -> bool {
    joined && type_claims && created_by_us && !rejected
}

/// Whether this verdict on a friendship-typed room of our own means it is an ordinary
/// room. Missing data doesn't, nor does being alone in it: the invite hasn't landed yet,
/// or it failed and the room is about to be cleaned up.
fn own_room_rejected(verdict: Validation) -> bool {
    match verdict {
        Validation::Valid | Validation::Unknown => false,
        Validation::NotFriendship(reason) => reason != RejectReason::OtherMissing,
    }
}

pub(crate) fn created_by(room: &Room, user_id: &str) -> bool {
    room.creators()
        .is_some_and(|creators| creators.iter().any(|creator| creator.as_str() == user_id))
}

/// Whether an invite capture hides a room. The capture is a snapshot taken when
/// the filter was built (plus the live type check for invites arriving since),
/// so it is only ever a hint about the past: it counts only while the room's
/// *current* state is `Invited`. A captured id whose room has since been
/// joined — and rejected by validation — must not stay hidden on the capture
/// alone; once joined, only the validated set or a still-live joined-here
/// hint (sampled before the validated set, see `rooms.rs::build_filter`) may
/// hide it, and both are published atomically with the classification.
pub(crate) fn invited_friendship_hidden(
    is_actually_invited: bool,
    captured_at_build: bool,
    live_type_claims: bool,
) -> bool {
    is_actually_invited && (captured_at_build || live_type_claims)
}

/// Whether a friendship room's DM hint may be followed to the linked room. Every input
/// must hold: the linked room is not a space, not friendship-typed, not itself a
/// validated friendship, not the friendship room carrying the hint, marked direct with
/// exactly this user (`m.direct` metadata), both people joined in it, and it has
/// exactly two active members (never a group). Anything else is rejected and the
/// caller falls back to the ordinary direct-chat lookup.
#[allow(clippy::too_many_arguments)]
pub(crate) fn dm_hint_verified(
    is_space: bool,
    is_friendship_typed: bool,
    is_validated_friendship: bool,
    is_hint_carrier: bool,
    direct_target_is_exactly_user: bool,
    user_joined: bool,
    own_joined: bool,
    two_active_members: bool,
) -> bool {
    !is_space
        && !is_friendship_typed
        && !is_validated_friendship
        && !is_hint_carrier
        && direct_target_is_exactly_user
        && user_joined
        && own_joined
        && two_active_members
}

/// Whether a DM-hint room verifiably has exactly two active members, for
/// [`dm_hint_verified`]'s `two_active_members` input. Only a synced member list
/// counts: the distinct active count read from an unsynced room is whatever
/// subset happened to arrive locally (a third member's event may simply not
/// have landed yet), and the sync summary's active count lags the same way, so
/// neither may stand in for verification. Callers sync the room's members
/// first (bounded) and pass `members_synced` as re-read after that attempt;
/// still unsynced here means the evidence failed, and the hint is rejected.
pub(crate) fn dm_hint_two_active_members(
    members_synced: bool,
    distinct_active_members: usize,
) -> bool {
    members_synced && distinct_active_members == 2
}

/// A joined room's snapshot from local state only (no member fetch, no network).
/// Mirrors `joined_snapshot_inner(room, false)`; completeness is the SDK's flag, so
/// an unsynced room stays `Unknown` and is never validated from this.
async fn local_snapshot(room: &Room) -> RoomSnapshot {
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

/// The currently validated friendship room IDs, and the rooms of our own that turned out
/// not to be friendships, from local state, claimed rooms only, read concurrently. Never
/// fetches members: hydration is the caller's separate step.
async fn classify_local(
    client: &Client,
    own_user_id: &str,
) -> (HashSet<OwnedRoomId>, HashSet<OwnedRoomId>) {
    let claimed: Vec<Room> = client
        .joined_rooms()
        .into_iter()
        .filter(claims_friendship_type)
        .collect();
    let own = own_user_id.to_owned();
    let verdicts: Vec<(Room, Validation)> = stream::iter(claimed)
        .map(|room| {
            let own = own.clone();
            async move {
                let verdict = validate(&local_snapshot(&room).await, &own);
                (room, verdict)
            }
        })
        .buffer_unordered(8)
        .collect()
        .await;
    let mut validated = HashSet::new();
    let mut rejected_own = HashSet::new();
    for (room, verdict) in verdicts {
        if verdict == Validation::Valid {
            validated.insert(room.room_id().to_owned());
        } else if own_room_rejected(verdict) && created_by(&room, own_user_id) {
            rejected_own.insert(room.room_id().to_owned());
        }
    }
    (validated, rejected_own)
}

/// Background refresh of the live validated set: hydrate the members of
/// friendship-typed rooms in bounded concurrency, recompute the validated set
/// from local state, classify every stored join against its current room
/// state, and publish set and hint drops atomically (one wake, only when
/// either changed). Looking at what is stored, not at any room list, matters:
/// a room the filter hides produces no list diff, so settling from diffs
/// would never classify it. No hint drops before this publish — settling at
/// the start of the pass, or from a diff, dropped the hint ahead of the
/// validation landing and flashed valid friendships into the list. A room
/// still `Unknown` after this pass's hydration attempt is classified by the
/// attempt: joined with its create event present, it is not validated, so
/// its hint drops and it shows until a later pass validates it. A refresh
/// requested while one runs is coalesced into one more pass.
pub(crate) async fn refresh_validated_friendships(
    client: Client,
    own_user_id: &str,
    state: JoinedHereState,
) {
    loop {
        state.clear_friendship_refresh_pending();
        let unsynced: Vec<Room> = client
            .joined_rooms()
            .into_iter()
            .filter(|room| !room.are_members_synced() && claims_friendship_type(room))
            .collect();
        let mut hydration = stream::iter(unsynced)
            .map(|room| async move {
                if let Err(error) = room.sync_members().await {
                    tracing::debug!(
                        "friendship room {} members couldn't be fetched: {error}",
                        room.room_id()
                    );
                }
            })
            .buffer_unordered(4);
        while hydration.next().await.is_some() {}
        let (ids, rejected_own) = classify_local(&client, own_user_id).await;
        state.store_rejected_own_friendships(rejected_own);
        // Classify synchronously from the rooms as they are now, with no
        // await between this read and the publish's own recheck.
        let classified: HashSet<OwnedRoomId> = state
            .joined_room_ids()
            .into_iter()
            .filter(|id| join_hint_droppable_now(&client, id))
            .collect();
        let removed = state.publish_friendship_visibility(ids, &classified, |id| {
            join_hint_droppable_now(&client, id)
        });
        if removed {
            state.save(&client).await;
        }
        if !state.take_friendship_refresh_pending() {
            break;
        }
    }
    state.end_friendship_refresh();
}

/// A stored join's current drop classification, read sync from the client:
/// gone rooms and non-joined/non-invited rooms drop outright, joined rooms
/// only with their create event (hydration for claimed rooms already ran
/// above), invited rooms never — their create is stripped invite state.
fn join_hint_droppable_now(client: &Client, room_id: &RoomId) -> bool {
    match client.get_room(room_id) {
        Some(room) => {
            crate::joining::join_hint_droppable(Some(room.state()), room.create_content().is_some())
        }
        None => crate::joining::join_hint_droppable(None, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validated_rooms_hide_and_unvalidated_rooms_show() {
        // a successful new friendship joins the live set and hides
        assert!(friendship_room_hidden(true, false, false));
        // rejected after joining (settle dropped the hint, validation failed): visible
        assert!(!friendship_room_hidden(false, false, false));
        // a third member arrived: validation drops the room from the set, so it shows
        // again as an ordinary room instead of staying hidden from a stale snapshot
        assert!(!friendship_room_hidden(false, false, false));
        // ordinary rooms were never hidden
        assert!(!friendship_room_hidden(false, false, false));
    }

    #[test]
    fn invites_and_the_join_gap_hide_only_while_they_apply() {
        // an invite claiming the type never reaches the room list as an unnamed room
        assert!(friendship_room_hidden(false, true, false));
        // joined here from such an invite, create not arrived yet: still hidden
        assert!(friendship_room_hidden(false, false, true));
        // once settled and unvalidated, both are gone and the room is ordinary
        assert!(!friendship_room_hidden(false, false, false));
    }

    #[test]
    fn a_request_being_sent_never_shows_its_room() {
        let snapshot = |members: &[&str], members_complete: bool| RoomSnapshot {
            members_complete,
            ..snapshot_of(
                "!sent:example.org",
                SnapshotSource::JoinedLocal,
                true,
                Some(crate::FRIENDSHIP_ROOM_TYPE.to_owned()),
                &members
                    .iter()
                    .map(|user| {
                        serde_json::json!({
                            "type": "m.room.member",
                            "state_key": user,
                            "content": { "membership": "join" },
                        })
                    })
                    .collect::<Vec<_>>(),
                &[serde_json::json!({
                    "type": "m.room.join_rules",
                    "state_key": "",
                    "content": { "join_rule": "invite" },
                })],
            )
        };
        let me = "@me:example.org";
        let hidden = |snap: &RoomSnapshot| {
            let verdict = validate(snap, me);
            friendship_room_hidden(verdict == Validation::Valid, false, false)
                || own_friendship_hidden(true, true, true, own_room_rejected(verdict))
        };
        // created, nobody invited yet; the list may or may not count as loaded
        assert!(hidden(&snapshot(&[me], true)));
        assert!(hidden(&snapshot(&[me], false)));
        // invited, but the members are marked missing until they are fetched again
        assert!(hidden(&snapshot(&[me, "@them:example.org"], false)));
        // validated
        assert!(hidden(&snapshot(&[me, "@them:example.org"], true)));
        // a third person makes it an ordinary room
        assert!(!hidden(&snapshot(
            &[me, "@them:example.org", "@other:example.org"],
            true
        )));
    }

    #[test]
    fn only_our_own_joined_friendship_rooms_hide_before_validation() {
        assert!(own_friendship_hidden(true, true, true, false));
        // somebody else's room with the type isn't trusted until it validates
        assert!(!own_friendship_hidden(true, true, false, false));
        // an ordinary room of ours, and a room we left
        assert!(!own_friendship_hidden(true, false, true, false));
        assert!(!own_friendship_hidden(false, true, true, false));
        assert!(!own_friendship_hidden(true, true, true, true));
    }

    #[test]
    fn captured_invites_hide_only_while_actually_invited() {
        // captured at build, still invited: hidden
        assert!(invited_friendship_hidden(true, true, false));
        // arrived after the filter was built, live type check catches it
        assert!(invited_friendship_hidden(true, false, true));
        // captured at build but joined since — the rejected-join case: the
        // capture alone must not keep it hidden once classification settles
        assert!(!invited_friendship_hidden(false, true, true));
        // neither capture nor live type: an ordinary invite shows
        assert!(!invited_friendship_hidden(true, false, false));
        assert!(!invited_friendship_hidden(false, false, false));
    }

    #[test]
    fn a_rejected_join_stops_hiding_at_every_transition() {
        // while invited, the capture hides it
        assert!(friendship_room_hidden(
            false,
            invited_friendship_hidden(true, true, false),
            false,
        ));
        // joined from that invite, create not arrived: the hint hides it
        assert!(friendship_room_hidden(false, false, true));
        // classified and rejected: capture gated off (joined), hint dropped
        // by the atomic publish, not validated — visible at last
        assert!(!friendship_room_hidden(
            false,
            invited_friendship_hidden(false, true, true),
            false,
        ));
        // and a later valid classification hides it again on validation alone
        assert!(friendship_room_hidden(true, false, false));
    }

    #[test]
    fn a_dm_hint_must_be_a_plain_two_person_direct_room() {
        let ok = |space, typed, validated, carrier, direct, them, me, two| {
            dm_hint_verified(space, typed, validated, carrier, direct, them, me, two)
        };
        // the linked DM itself: every check holds
        assert!(ok(false, false, false, false, true, true, true, true));
        // never a space, never a friendship room (typed, validated, or the carrier)
        assert!(!ok(true, false, false, false, true, true, true, true));
        assert!(!ok(false, true, false, false, true, true, true, true));
        assert!(!ok(false, false, true, false, true, true, true, true));
        assert!(!ok(false, false, false, true, true, true, true, true));
        // never a group: more (or fewer) than the two active members
        assert!(!ok(false, false, false, false, true, true, true, false));
        // never without direct metadata naming exactly this user
        assert!(!ok(false, false, false, false, false, true, true, true));
        // never when either side isn't actually joined in the linked room
        assert!(!ok(false, false, false, false, true, false, true, true));
        assert!(!ok(false, false, false, false, true, true, false, true));
    }

    #[test]
    fn an_unsynced_member_list_never_verifies_two_active_members() {
        // Synced: the exact distinct count decides.
        assert!(dm_hint_two_active_members(true, 2));
        assert!(!dm_hint_two_active_members(true, 3));
        assert!(!dm_hint_two_active_members(true, 1));
        assert!(!dm_hint_two_active_members(true, 0));
        // Unsynced: a locally-arrived subset of two proves nothing — a third
        // member may not have landed yet — so the hint must be rejected
        // whatever the partial list (or stale summary count) says.
        assert!(!dm_hint_two_active_members(false, 2));
        assert!(!dm_hint_two_active_members(false, 0));
    }
}
