//! Pure decisions for auto-accepting a crossed friend request.
//!
//! A crossed request (both sides sent one) may be accepted without asking only
//! for the room the tie-breaker currently picks. That pick must be re-resolved
//! immediately before joining — the outgoing request may have been cancelled,
//! the sender may have been ignored, or requests may have been closed since
//! the room was first seen — and a room auto-joined on that basis may not
//! count as mutual (retiring the original outgoing request) until its real
//! server state has verified it. The functions here are that re-resolution
//! and masking, kept pure so both are unit tested with synthetic snapshots.
//! Callers serialize the decision against local cancel/block actions (one
//! async mutex in `friends.rs`); nothing here touches the network.

use std::collections::HashSet;

use super::pending::{PendingQueue, RoomIntentKind};
use super::state::{ResolvedFriendship, RoomClass, RoomSnapshot, SnapshotSource, classify};

/// Room IDs with a `VerifyAutoAccept` intent queued: rooms an auto-join already
/// joined but whose real state has not verified them yet. The in-memory
/// companion set in `friends.rs` covers the window before and around that
/// durable record; this reads the durable one.
pub(crate) fn unverified_autoaccept_rooms(queue: &PendingQueue) -> HashSet<String> {
    queue
        .room_intents()
        .into_iter()
        .filter(|intent| intent.intent == RoomIntentKind::VerifyAutoAccept)
        .map(|intent| intent.room_id)
        .collect()
}

/// Excludes unverified auto-joined rooms from the facts a resolution or an
/// action may trust, without losing the room entirely where that matters:
///
/// - an unverified room still only seen as an invite is dropped (it must never
///   re-trigger an auto-join or look like a fresh incoming request);
/// - an unverified room that local state already shows as mutual is masked to
///   unknown (`members_complete` cleared), so it cannot win resolution,
///   cannot show as `Friend`, and — the point — cannot retire the original
///   outgoing request as a loser until verification passes and the room is
///   unmarked;
/// - every other snapshot is returned unchanged: a non-mutual class cannot
///   retire an outgoing request, and keeping the room lets actions queue a
///   durable room-scoped intent for it instead of losing it.
pub(crate) fn mask_unverified_autoaccepts(
    snapshots: Vec<RoomSnapshot>,
    own_user_id: &str,
    unverified: &HashSet<String>,
) -> Vec<RoomSnapshot> {
    if unverified.is_empty() {
        return snapshots;
    }
    let mut masked = Vec::with_capacity(snapshots.len());
    for mut snap in snapshots {
        if !unverified.contains(&snap.room_id) {
            masked.push(snap);
            continue;
        }
        if snap.source == SnapshotSource::Invited {
            continue;
        }
        if classify(&snap, own_user_id) == RoomClass::Mutual {
            snap.members_complete = false;
        }
        masked.push(snap);
    }
    masked
}

/// What an auto-join may do, decided from facts re-read immediately before
/// joining (see [`autojoin_decision`])
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AutojoinDecision {
    /// Join `target`: it is still the crossed winner.
    Allow,
    /// The sender is ignored: never join; end the friendship instead.
    Ignored,
    /// Requests are closed, this is no longer crossed (we have not asked
    /// them), and the target is still an incoming request: decline it unseen
    /// like any other request while closed, without joining.
    DeclineClosed,
    /// The target is no longer the room to auto-accept (the crossed winner
    /// moved, a mutual room exists, the requests are gone, or another room
    /// for this person is already awaiting verification): join nothing this
    /// round; a later round re-resolves from fresh snapshots.
    StaleWinner,
}

/// Consent to auto-join, from the facts re-read immediately before joining.
///
/// Ignoring the sender always wins, crossed or not. A crossed winner (its
/// room is still `resolved.auto_accept_room_id`) is allowed even while
/// requests are closed: their request is their yes, and the smaller incoming
/// room being the winner already implies we asked them. While a previous
/// auto-join for this person is still unverified, nothing else is joined —
/// its verification (or rollback) decides the friendship first. A closed,
/// no-longer-crossed target that is still incoming is declined unseen;
/// every other mismatch simply joins nothing this round.
pub(crate) fn autojoin_decision(
    ignored: bool,
    requests_open: bool,
    unverified_pending: bool,
    resolved: &ResolvedFriendship,
    target_room_id: &str,
    target_still_incoming: bool,
) -> AutojoinDecision {
    if ignored {
        return AutojoinDecision::Ignored;
    }
    if unverified_pending {
        return AutojoinDecision::StaleWinner;
    }
    if resolved.auto_accept_room_id.as_deref() == Some(target_room_id) {
        return AutojoinDecision::Allow;
    }
    if !requests_open && !resolved.has_outgoing_pending && target_still_incoming {
        return AutojoinDecision::DeclineClosed;
    }
    AutojoinDecision::StaleWinner
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::friends::pending::{CleanupPhase, PendingCleanup, PendingEntry, PendingRoomIntent};
    use crate::friends::state::{
        CleanupAction, FRIENDSHIP_ROOM_TYPE, MemberSnapshot, Membership, RoomCleanup,
    };

    const ME: &str = "@me:x";
    const THEM: &str = "@them:x";

    fn member(user: &str, membership: Membership) -> MemberSnapshot {
        MemberSnapshot::new(user, membership)
    }

    /// A joined, complete, invite-only friendship room with the two memberships given.
    fn joined(room_id: &str, me: Membership, them: Membership) -> RoomSnapshot {
        RoomSnapshot {
            room_id: room_id.into(),
            room_type: Some(FRIENDSHIP_ROOM_TYPE.into()),
            source: SnapshotSource::JoinedLocal,
            members_complete: true,
            members: vec![member(ME, me), member(THEM, them)],
            join_rule: Some("invite".into()),
            dm_room_id: None,
            created_at_ms: Some(1000),
        }
    }

    fn invited(room_id: &str) -> RoomSnapshot {
        RoomSnapshot {
            room_id: room_id.into(),
            room_type: Some(FRIENDSHIP_ROOM_TYPE.into()),
            source: SnapshotSource::Invited,
            members_complete: false,
            members: vec![
                member(ME, Membership::Invite),
                member(THEM, Membership::Join),
            ],
            join_rule: None,
            dm_room_id: None,
            created_at_ms: None,
        }
    }

    fn resolved(
        status: Option<crate::friends::state::FriendStatus>,
        auto_accept_room_id: Option<&str>,
        has_outgoing_pending: bool,
    ) -> ResolvedFriendship {
        ResolvedFriendship {
            user_id: THEM.into(),
            status,
            room_id: auto_accept_room_id.map(ToOwned::to_owned),
            dm_room_id: None,
            since: None,
            has_incoming_pending: auto_accept_room_id.is_some(),
            has_outgoing_pending,
            cleanups: Vec::new(),
            dm_link_copy: None,
            auto_accept_room_id: auto_accept_room_id.map(ToOwned::to_owned),
            has_unknown_room: false,
        }
    }

    fn unverified(room_id: &str) -> HashSet<String> {
        HashSet::from([room_id.to_owned()])
    }

    #[test]
    fn an_unverified_mutual_cannot_retire_the_outgoing_request() {
        use crate::friends::state::{FriendStatus, resolve};
        use Membership::*;
        // the crossed pair after the smaller incoming room was auto-joined:
        // local state shows it mutual, our original outgoing is still pending
        let snaps = vec![joined("!a:x", Join, Join), joined("!b:x", Join, Invite)];
        // unfiltered, the mutual room wins and the outgoing room is retired
        let raw = resolve(THEM, ME, &snaps);
        assert_eq!(raw.status, Some(FriendStatus::Friend));
        assert_eq!(raw.cleanups.len(), 1);
        assert_eq!(raw.cleanups[0].room_id, "!b:x");

        // masked, the auto-join counts as unknown: the outgoing request
        // stays, nothing is withdrawn, and no friend row is shown yet
        let masked = mask_unverified_autoaccepts(snaps, ME, &unverified("!a:x"));
        let filtered = resolve(THEM, ME, &masked);
        assert_eq!(filtered.status, Some(FriendStatus::Outgoing));
        assert_eq!(filtered.room_id.as_deref(), Some("!b:x"));
        assert!(filtered.cleanups.is_empty(), "{filtered:?}");
        assert!(filtered.has_unknown_room);
        assert_eq!(filtered.auto_accept_room_id, None);
    }

    #[test]
    fn masking_only_touches_unverified_autoaccepts() {
        use crate::friends::state::{FriendStatus, resolve};
        use Membership::*;
        // a mutual room nobody auto-joined for this session is untouched and
        // still resolves (and retires its outgoing duplicate) as before
        let snaps = vec![joined("!a:x", Join, Join), joined("!b:x", Join, Invite)];
        let kept = mask_unverified_autoaccepts(snaps.clone(), ME, &unverified("!elsewhere:x"));
        assert_eq!(kept, snaps);
        let out = resolve(THEM, ME, &kept);
        assert_eq!(out.status, Some(FriendStatus::Friend));
        assert_eq!(out.cleanups.len(), 1);

        // an unverified room still seen as an invite is dropped entirely, so
        // it can never trigger another auto-join this round
        let masked = mask_unverified_autoaccepts(vec![invited("!a:x")], ME, &unverified("!a:x"));
        assert!(masked.is_empty());

        // a non-mutual unverified room is kept as-is (it cannot retire the
        // outgoing request, and actions still see the room to end it)
        let incoming = joined("!a:x", Invite, Join);
        let masked = mask_unverified_autoaccepts(vec![incoming.clone()], ME, &unverified("!a:x"));
        assert_eq!(masked, vec![incoming.clone()]);
        assert_eq!(classify(&masked[0], ME), RoomClass::IncomingPending);

        // no unverified rooms: snapshots pass through untouched
        let masked = mask_unverified_autoaccepts(snaps.clone(), ME, &HashSet::new());
        assert_eq!(masked, snaps);
    }

    #[test]
    fn only_verify_intents_mark_a_room_unverified() {
        let mut queue = PendingQueue::default();
        queue.record(PendingEntry::RoomIntent(PendingRoomIntent {
            room_id: "!verify:x".into(),
            other_user_id: THEM.into(),
            intent: RoomIntentKind::VerifyAutoAccept,
            attempts: 2,
            phase: CleanupPhase::NotStarted,
            generation: 0,
        }));
        queue.record(PendingEntry::RoomIntent(PendingRoomIntent {
            room_id: "!end:x".into(),
            other_user_id: THEM.into(),
            intent: RoomIntentKind::End,
            attempts: 0,
            phase: CleanupPhase::NotStarted,
            generation: 0,
        }));
        queue.record(PendingEntry::Cleanup(PendingCleanup::new(
            RoomCleanup {
                room_id: "!cleanup:x".into(),
                action: CleanupAction::LeaveAndForget,
                other_user_id: THEM.into(),
            },
            CleanupPhase::NotStarted,
        )));
        assert_eq!(
            unverified_autoaccept_rooms(&queue),
            HashSet::from(["!verify:x".to_owned()])
        );
        assert!(unverified_autoaccept_rooms(&PendingQueue::default()).is_empty());
    }

    #[test]
    fn autojoin_only_joins_the_current_crossed_winner() {
        use crate::friends::state::FriendStatus;
        let winner = resolved(Some(FriendStatus::Incoming), Some("!a:x"), true);
        // the current winner joins, open or closed (crossed: their yes)
        assert_eq!(
            autojoin_decision(false, true, false, &winner, "!a:x", true),
            AutojoinDecision::Allow
        );
        assert_eq!(
            autojoin_decision(false, false, false, &winner, "!a:x", true),
            AutojoinDecision::Allow
        );
        // a different room than the current winner never joins, even while
        // requests are open: joined nothing, declined nothing this round
        assert_eq!(
            autojoin_decision(false, true, false, &winner, "!b:x", true),
            AutojoinDecision::StaleWinner
        );
        // no longer crossed (nobody asked any more, or a mutual room won):
        // not the winner any more, so no automatic join either
        let plain_incoming = resolved(Some(FriendStatus::Incoming), None, false);
        assert_eq!(
            autojoin_decision(false, true, false, &plain_incoming, "!a:x", true),
            AutojoinDecision::StaleWinner
        );
        let mutual = resolved(Some(FriendStatus::Friend), None, false);
        assert_eq!(
            autojoin_decision(false, true, false, &mutual, "!a:x", false),
            AutojoinDecision::StaleWinner
        );
        // another auto-join for this person is still unverified: wait for
        // its verification or rollback instead of joining a second room
        assert_eq!(
            autojoin_decision(false, true, true, &winner, "!a:x", true),
            AutojoinDecision::StaleWinner
        );
    }

    #[test]
    fn autojoin_never_joins_ignored_or_closed_non_crossed() {
        use crate::friends::state::FriendStatus;
        let winner = resolved(Some(FriendStatus::Incoming), Some("!a:x"), true);
        // ignored always wins, even for the crossed winner while closed
        assert_eq!(
            autojoin_decision(true, true, false, &winner, "!a:x", true),
            AutojoinDecision::Ignored
        );
        assert_eq!(
            autojoin_decision(true, false, true, &winner, "!a:x", true),
            AutojoinDecision::Ignored
        );
        // closed and no longer crossed, target still an incoming request:
        // decline it unseen instead of joining
        let not_crossed = resolved(Some(FriendStatus::Incoming), None, false);
        assert_eq!(
            autojoin_decision(false, false, false, &not_crossed, "!a:x", true),
            AutojoinDecision::DeclineClosed
        );
        // closed but the smaller room is now our outgoing one: crossed, so
        // the incoming loser is left alone until a winner turns mutual
        let outgoing_wins = resolved(Some(FriendStatus::Outgoing), None, true);
        assert_eq!(
            autojoin_decision(false, false, false, &outgoing_wins, "!a:x", true),
            AutojoinDecision::StaleWinner
        );
        // closed and the target is not incoming any more: decline nothing
        assert_eq!(
            autojoin_decision(false, false, false, &not_crossed, "!a:x", false),
            AutojoinDecision::StaleWinner
        );
    }
}
