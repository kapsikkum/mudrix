//! The friendship state machine, pure: no SDK types, no I/O, so every rule can be unit tested
//! with synthetic snapshots.
//!
//! One friendship per person, worked out from `m.room.member` in every friendship room shared
//! with them. The issue (#443) calls the pairs of memberships; this module turns snapshots of
//! rooms into that classification, resolves duplicates across rooms (simultaneous requests),
//! and decides clean-up. Nothing here cleans up on incomplete data: a snapshot whose members
//! aren't known to be complete classifies as [`RoomClass::Unknown`] and contributes no action.

use serde::{Deserialize, Serialize};

/// The room type every friendship room carries in its `m.room.create`
pub const FRIENDSHIP_ROOM_TYPE: &str = "io.github.kapsikkum.mudrix.friendship";

/// A membership as `m.room.member` content states it
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Membership {
    Join,
    Invite,
    Leave,
    Ban,
    Knock,
    /// A membership this version doesn't know; never guessed at
    Other,
}

impl Membership {
    pub fn parse(content_membership: &str) -> Self {
        match content_membership {
            "join" => Membership::Join,
            "invite" => Membership::Invite,
            "leave" => Membership::Leave,
            "ban" => Membership::Ban,
            "knock" => Membership::Knock,
            _ => Membership::Other,
        }
    }
}

/// One person's member event in a room snapshot
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MemberSnapshot {
    pub user_id: String,
    pub membership: Membership,
    /// The membership before a `leave`, when the caller knows it (from a timeline). Current
    /// state alone doesn't carry it: `invite` before the leave means declined, `join` means
    /// unfriended. The clean-up is the same either way; only the label differs.
    pub membership_before: Option<Membership>,
    pub display_name: Option<String>,
    pub avatar_url: Option<String>,
}

impl MemberSnapshot {
    pub fn new(user_id: impl Into<String>, membership: Membership) -> Self {
        MemberSnapshot {
            user_id: user_id.into(),
            membership,
            membership_before: None,
            display_name: None,
            avatar_url: None,
        }
    }
}

/// Where a snapshot's memberships came from. Only the joined sources can ever be complete:
/// an invite's stripped state is unsigned and may be wrong, so it can show a pending request
/// but never validate a room for hiding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SnapshotSource {
    /// Local state from sliding sync (the second list in `custom_state`)
    JoinedLocal,
    /// The room's state asked from the server after joining (the post-join check)
    JoinedServer,
    /// The stripped state of an invite, before joining
    Invited,
}

/// Everything the state machine needs about one room, and nothing else
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoomSnapshot {
    pub room_id: String,
    /// The create event's `type`; `None` when the create event hasn't arrived
    pub room_type: Option<String>,
    pub source: SnapshotSource,
    /// Whether every member event of the room is known. False means "not loaded yet" and
    /// nothing may be hidden or cleaned up on this snapshot's say-so.
    pub members_complete: bool,
    pub members: Vec<MemberSnapshot>,
    /// `join_rule`, when known
    pub join_rule: Option<String>,
    /// `io.github.kapsikkum.mudrix.friendship.dm` content's `room_id`, a hint only
    pub dm_room_id: Option<String>,
    /// The create event's timestamp, ms since the epoch
    pub created_at_ms: Option<u64>,
}

impl RoomSnapshot {
    pub fn member(&self, user_id: &str) -> Option<&MemberSnapshot> {
        self.members.iter().find(|m| m.user_id == user_id)
    }

    /// The other person: the member who isn't us. In a snapshot with more than two people this
    /// is still just the first of them; validation rejects such rooms before it matters.
    pub fn other_member(&self, own_user_id: &str) -> Option<&MemberSnapshot> {
        self.members.iter().find(|m| m.user_id != own_user_id)
    }

    /// How many distinct users have a member event here
    pub fn distinct_members(&self) -> usize {
        let mut ids: Vec<&str> = Vec::new();
        for member in &self.members {
            if !ids.contains(&member.user_id.as_str()) {
                ids.push(member.user_id.as_str());
            }
        }
        ids.len()
    }
}

/// Why a room carrying the friendship type (or claiming to) must not be treated as one
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RejectReason {
    /// The create event names another type
    WrongType,
    /// The room isn't invite-only, so anyone could walk in
    NotInviteOnly,
    /// More than the two of you have a member event here
    TooManyMembers,
    /// Only we have a member event: the invite never landed (or only we remain known)
    OtherMissing,
    /// Our own member event is missing from a complete member list
    SelfMissing,
    /// The other person in the room isn't the one this acceptance was for
    WrongCounterparty,
    /// The expected person hasn't joined: we joined a room they never entered
    OtherNotJoined,
}

/// Whether a room may be treated as a friendship at all. Hiding a room requires `Valid`;
/// `Unknown` keeps it visible and untouched until state arrives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Validation {
    Valid,
    /// The data needed for the check hasn't arrived (create, join rules, or members)
    Unknown,
    NotFriendship(RejectReason),
}

/// The post-join check: real state only, the two of you only, invite-only only.
///
/// An invite snapshot is never `Valid` here — stripped state is unsigned, so a forged type
/// could otherwise hide a room the user never agreed to. It can still be `NotFriendship`
/// when the stripped create already names another type, which keeps ordinary invites out of
/// the friends list even if a server ignores the sync filter.
pub fn validate(snap: &RoomSnapshot, own_user_id: &str) -> Validation {
    match snap.room_type.as_deref() {
        Some(FRIENDSHIP_ROOM_TYPE) => {}
        Some(_) => return Validation::NotFriendship(RejectReason::WrongType),
        None => return Validation::Unknown,
    }
    if snap.source == SnapshotSource::Invited {
        return Validation::Unknown;
    }
    if !snap.members_complete {
        return Validation::Unknown;
    }
    match snap.join_rule.as_deref() {
        Some("invite") => {}
        Some(_) => return Validation::NotFriendship(RejectReason::NotInviteOnly),
        None => return Validation::Unknown,
    }
    if snap.member(own_user_id).is_none() {
        return Validation::NotFriendship(RejectReason::SelfMissing);
    }
    match snap.distinct_members() {
        0 | 1 => Validation::NotFriendship(RejectReason::OtherMissing),
        2 => Validation::Valid,
        _ => Validation::NotFriendship(RejectReason::TooManyMembers),
    }
}

/// The stricter check an acceptance must pass: [`validate`] plus the expected counterparty,
/// and both of you actually joined. A generic two-person typed room is not enough — someone
/// could invite us into a typed room with a third party's membership in place of the person
/// we think asked, and only the real (server) state after joining tells.
///
/// `Unknown` when our own join isn't in the snapshot yet (state still settling right after
/// the join); the caller must not hide the room then either.
pub fn validate_acceptance(
    snap: &RoomSnapshot,
    own_user_id: &str,
    expected_other_user_id: &str,
) -> Validation {
    let base = validate(snap, own_user_id);
    if base != Validation::Valid {
        return base;
    }
    let Some(other) = snap.other_member(own_user_id) else {
        return Validation::NotFriendship(RejectReason::OtherMissing);
    };
    if other.user_id != expected_other_user_id {
        return Validation::NotFriendship(RejectReason::WrongCounterparty);
    }
    let own_membership = snap
        .member(own_user_id)
        .map(|m| m.membership)
        .unwrap_or(Membership::Other);
    if own_membership != Membership::Join {
        return Validation::Unknown;
    }
    if other.membership != Membership::Join {
        return Validation::NotFriendship(RejectReason::OtherNotJoined);
    }
    Validation::Valid
}

/// Whether an acceptance may join the room, rechecked at join time (never from a snapshot
/// taken when the request was first seen: the switch, "Block all invites" or the ignore list
/// may have changed on another device in between).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AcceptConsent {
    /// Join it.
    Allow,
    /// The other person is ignored: never join; end the friendship instead.
    Ignored,
    /// Requests are closed and this is not a crossed request (we have not asked them): do
    /// not join; decline it unseen like any other request while closed.
    Closed,
}

/// Consent to accept, from the facts re-read immediately before joining. A crossed request
/// (we already asked that person) is allowed while closed: their request is their yes, and
/// the crossed-request resolution depends on it. Ignoring someone always wins, crossed or not.
pub fn accept_consent(ignored: bool, requests_open: bool, crossed: bool) -> AcceptConsent {
    if ignored {
        AcceptConsent::Ignored
    } else if !requests_open && !crossed {
        AcceptConsent::Closed
    } else {
        AcceptConsent::Allow
    }
}

/// Where one room leaves a friendship, from the two memberships in it
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RoomClass {
    /// We invited them and they haven't answered (`join`/`invite`)
    OutgoingPending,
    /// They invited us and we haven't answered (`invite`/`join`). For an invite snapshot the
    /// inviter standing in the room as joined is assumed, not seen.
    IncomingPending,
    /// Both joined
    Mutual,
    /// They left (`join`/`leave`): they declined our invite, or unfriended us. Which of the
    /// two is `was_join` of their membership before leaving, when known. Either way we leave
    /// and forget; we never notify about a decline.
    TheyEnded {
        they_left_from_join: Option<bool>,
    },
    /// We left (`leave`/anything): we declined, unfriended, or a client left without
    /// withdrawing. All that remains is forgetting the room.
    WeEnded,
    /// Either side banned: the friendship is over. Blocking itself is ignore + leave (see the
    /// friends module), never a ban; a ban from another client just ends it here too.
    Blocked,
    /// Not (or not yet known to be) a friendship room: no status, no clean-up.
    Unknown,
    NotFriendship,
}

/// Classify one room. A joined room must first pass [`validate`]; an invited room only shows
/// as incoming pending, which is display state, never a licence to hide or clean up.
pub fn classify(snap: &RoomSnapshot, own_user_id: &str) -> RoomClass {
    if let Validation::NotFriendship(_) = validate(snap, own_user_id) {
        return RoomClass::NotFriendship;
    }
    if snap.source == SnapshotSource::Invited {
        // `validate` above has already rejected a wrong type; a friendship-typed invite is a
        // pending incoming request whatever else is (un)known about the room yet.
        return match snap.room_type.as_deref() {
            Some(FRIENDSHIP_ROOM_TYPE) => RoomClass::IncomingPending,
            _ => RoomClass::Unknown,
        };
    }
    if validate(snap, own_user_id) != Validation::Valid {
        return RoomClass::Unknown;
    }
    let Some(own) = snap.member(own_user_id) else {
        return RoomClass::Unknown;
    };
    let Some(other) = snap.other_member(own_user_id) else {
        return RoomClass::Unknown;
    };
    use Membership::*;
    match (own.membership, other.membership) {
        (Join, Join) => RoomClass::Mutual,
        (Join, Invite) => RoomClass::OutgoingPending,
        (Join, Leave) => RoomClass::TheyEnded {
            they_left_from_join: other.membership_before.map(|before| before == Join),
        },
        (Invite, Join) => RoomClass::IncomingPending,
        (Leave, _) => RoomClass::WeEnded,
        (Ban, _) | (_, Ban) => RoomClass::Blocked,
        _ => RoomClass::Unknown,
    }
}

/// What a client does to one room to end or drop it. Steps run in the order the issue requires
/// (withdraw before leaving) and every step is safe to repeat.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum CleanupAction {
    /// Kick the invited person (withdraws the invite), then leave, then forget
    WithdrawInviteLeaveAndForget,
    /// Leave (declining, if still invited), then forget
    LeaveAndForget,
    /// Already left or banned here: forget only
    ForgetOnly,
    /// Decline an invite we cannot forget yet: leave only
    DeclineOnly,
}

/// The clean-up a room's class calls for, given our own membership in it
pub fn cleanup_for(class: RoomClass, own_membership: Membership) -> Option<CleanupAction> {
    match class {
        RoomClass::OutgoingPending => Some(CleanupAction::WithdrawInviteLeaveAndForget),
        RoomClass::IncomingPending => Some(CleanupAction::DeclineOnly),
        RoomClass::Mutual | RoomClass::TheyEnded { .. } => Some(CleanupAction::LeaveAndForget),
        RoomClass::WeEnded => Some(CleanupAction::ForgetOnly),
        RoomClass::Blocked => Some(match own_membership {
            Membership::Leave | Membership::Ban => CleanupAction::ForgetOnly,
            Membership::Invite => CleanupAction::LeaveAndForget,
            _ => CleanupAction::LeaveAndForget,
        }),
        RoomClass::Unknown | RoomClass::NotFriendship => None,
    }
}

/// A friendship's status across all rooms shared with one person
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(feature = "typegen", derive(specta::Type))]
#[serde(rename_all = "camelCase")]
pub enum FriendStatus {
    Friend,
    Incoming,
    Outgoing,
}

/// Copy a losing room's DM link onto the winning room before the loser is dropped
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DmLinkCopy {
    pub from_room_id: String,
    pub to_room_id: String,
    pub dm_room_id: String,
}

/// One room to clean up, with the action and the other person (needed to withdraw an invite)
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoomCleanup {
    pub room_id: String,
    pub action: CleanupAction,
    pub other_user_id: String,
}

/// Everything a client needs for one person, resolved over every room shared with them
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedFriendship {
    pub user_id: String,
    pub status: Option<FriendStatus>,
    /// The winning (or only, or smallest pending) room behind `status`
    pub room_id: Option<String>,
    /// The winner's DM link, or the copied one when the winner had none
    pub dm_room_id: Option<String>,
    /// The winning room's creation time
    pub since: Option<u64>,
    pub has_incoming_pending: bool,
    pub has_outgoing_pending: bool,
    /// Ended and losing rooms to clean up now. Losers appear here only once the winner is
    /// mutual (Change 5: requests can arrive minutes apart between servers).
    pub cleanups: Vec<RoomCleanup>,
    pub dm_link_copy: Option<DmLinkCopy>,
    /// Both sides sent a request and the smaller room is the incoming one: accept it without
    /// asking. The other sizes round resolve on their side.
    pub auto_accept_room_id: Option<String>,
    /// Some room with this person couldn't be classified yet. Its presence changes no status
    /// and blocks no clean-up of *other*, fully known rooms; it only keeps itself untouched.
    pub has_unknown_room: bool,
}

fn smallest<'a>(rooms: impl Iterator<Item = &'a RoomSnapshot>) -> Option<&'a RoomSnapshot> {
    rooms.min_by(|a, b| a.room_id.cmp(&b.room_id))
}

/// Resolve one person's friendship over every snapshot shared with them. Snapshots of other
/// people and rooms that aren't friendships are ignored; unknown rooms only set
/// `has_unknown_room`.
///
/// Winner rule (Change 5): a mutual room always wins, even with the larger room ID; among
/// mutual rooms the smaller ID wins. Without a mutual room, crossed pending requests pick
/// the smaller ID as representative but nothing is dropped until the winner turns mutual.
pub fn resolve(user_id: &str, own_user_id: &str, snapshots: &[RoomSnapshot]) -> ResolvedFriendship {
    let mut mutual: Vec<&RoomSnapshot> = Vec::new();
    let mut incoming: Vec<&RoomSnapshot> = Vec::new();
    let mut outgoing: Vec<&RoomSnapshot> = Vec::new();
    let mut cleanups: Vec<RoomCleanup> = Vec::new();
    let mut has_unknown_room = false;

    for snap in snapshots {
        let Some(other) = snap.other_member(own_user_id) else {
            continue;
        };
        if other.user_id != user_id {
            continue;
        }
        let own = snap.member(own_user_id);
        match classify(snap, own_user_id) {
            RoomClass::Mutual => mutual.push(snap),
            RoomClass::IncomingPending => incoming.push(snap),
            RoomClass::OutgoingPending => outgoing.push(snap),
            RoomClass::Unknown => has_unknown_room = true,
            RoomClass::NotFriendship => {}
            class @ (RoomClass::TheyEnded { .. } | RoomClass::WeEnded | RoomClass::Blocked) => {
                let own_membership = own.map(|m| m.membership).unwrap_or(Membership::Other);
                if let Some(action) = cleanup_for(class, own_membership) {
                    cleanups.push(RoomCleanup {
                        room_id: snap.room_id.clone(),
                        action,
                        other_user_id: user_id.to_owned(),
                    });
                }
            }
        }
    }
    cleanups.sort_by(|a, b| a.room_id.cmp(&b.room_id));

    let loser_cleanup =
        |snap: &RoomSnapshot, class: RoomClass, own_user_id: &str| -> Option<RoomCleanup> {
            let own_membership = snap
                .member(own_user_id)
                .map(|m| m.membership)
                .unwrap_or(Membership::Other);
            cleanup_for(class, own_membership).map(|action| RoomCleanup {
                room_id: snap.room_id.clone(),
                action,
                other_user_id: user_id.to_owned(),
            })
        };

    let (status, winner, auto_accept_room_id, dm_link_copy);
    if let Some(winner_snap) = smallest(mutual.iter().copied()) {
        status = Some(FriendStatus::Friend);
        winner = Some(winner_snap.clone());
        auto_accept_room_id = None;
        // The winner is mutual, so duplicates may finally go. Copy a DM link first when the
        // winner has none, from the smallest losing room that has one.
        let mut losers: Vec<RoomCleanup> = Vec::new();
        let mut copy_source: Option<&RoomSnapshot> = None;
        for snap in mutual.iter().chain(incoming.iter()).chain(outgoing.iter()) {
            if snap.room_id == winner_snap.room_id {
                continue;
            }
            let class = classify(snap, own_user_id);
            if let Some(cleanup) = loser_cleanup(snap, class, own_user_id) {
                // An invite snapshot declines by leaving; once we're joined to the winner the
                // loser invite is dropped the same way, then forgotten like any left room.
                let cleanup = if cleanup.action == CleanupAction::DeclineOnly {
                    RoomCleanup {
                        action: CleanupAction::LeaveAndForget,
                        ..cleanup
                    }
                } else {
                    cleanup
                };
                losers.push(cleanup);
            }
            if winner_snap.dm_room_id.is_none()
                && snap.dm_room_id.is_some()
                && copy_source.is_none_or(|current| snap.room_id < current.room_id)
            {
                copy_source = Some(snap);
            }
        }
        losers.sort_by(|a, b| a.room_id.cmp(&b.room_id));
        cleanups.extend(losers);
        dm_link_copy = copy_source.and_then(|from| {
            from.dm_room_id.clone().map(|dm_room_id| DmLinkCopy {
                from_room_id: from.room_id.clone(),
                to_room_id: winner_snap.room_id.clone(),
                dm_room_id,
            })
        });
    } else if !incoming.is_empty() && !outgoing.is_empty() {
        // Crossed requests. Representative is the smaller pending room overall; status follows
        // its direction. No loser is touched until one side turns mutual.
        let incoming_winner = smallest(incoming.iter().copied());
        let outgoing_winner = smallest(outgoing.iter().copied());
        let winner_snap = match (incoming_winner, outgoing_winner) {
            (Some(inc), Some(out)) if out.room_id < inc.room_id => {
                status = Some(FriendStatus::Outgoing);
                auto_accept_room_id = None;
                out
            }
            (Some(inc), _) => {
                status = Some(FriendStatus::Incoming);
                auto_accept_room_id = Some(inc.room_id.clone());
                inc
            }
            (None, Some(out)) => {
                status = Some(FriendStatus::Outgoing);
                auto_accept_room_id = None;
                out
            }
            (None, None) => unreachable!("both lists non-empty"),
        };
        winner = Some(winner_snap.clone());
        dm_link_copy = None;
    } else if let Some(snap) = smallest(incoming.iter().copied()) {
        status = Some(FriendStatus::Incoming);
        winner = Some(snap.clone());
        auto_accept_room_id = None;
        dm_link_copy = None;
    } else if let Some(snap) = smallest(outgoing.iter().copied()) {
        status = Some(FriendStatus::Outgoing);
        winner = Some(snap.clone());
        auto_accept_room_id = None;
        dm_link_copy = None;
    } else {
        status = None;
        winner = None;
        auto_accept_room_id = None;
        dm_link_copy = None;
    }

    let dm_room_id = winner
        .as_ref()
        .and_then(|w| w.dm_room_id.clone())
        .or_else(|| dm_link_copy.as_ref().map(|copy| copy.dm_room_id.clone()));

    ResolvedFriendship {
        user_id: user_id.to_owned(),
        status,
        room_id: winner.as_ref().map(|w| w.room_id.clone()),
        dm_room_id,
        since: winner.as_ref().and_then(|w| w.created_at_ms),
        has_incoming_pending: !incoming.is_empty(),
        has_outgoing_pending: !outgoing.is_empty(),
        cleanups,
        dm_link_copy,
        auto_accept_room_id,
        has_unknown_room,
    }
}

/// Every other person who shares a snapshot with us (the `resolve` inputs, grouped by caller)
pub fn other_user_ids<'a>(snapshots: &'a [RoomSnapshot], own_user_id: &str) -> Vec<&'a str> {
    let mut ids: Vec<&str> = Vec::new();
    for snap in snapshots {
        for member in &snap.members {
            if member.user_id != own_user_id && !ids.contains(&member.user_id.as_str()) {
                ids.push(member.user_id.as_str());
            }
        }
    }
    ids.sort_unstable();
    ids
}

#[cfg(test)]
mod tests {
    use super::*;

    const ME: &str = "@me:x";
    const THEM: &str = "@them:x";
    const THIRD: &str = "@third:x";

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

    #[test]
    fn membership_pairs_classify_as_the_issue_says() {
        use Membership::*;
        let cases = [
            ((Join, Invite), RoomClass::OutgoingPending),
            ((Join, Join), RoomClass::Mutual),
            ((Leave, Invite), RoomClass::WeEnded),
            ((Leave, Join), RoomClass::WeEnded),
            ((Leave, Leave), RoomClass::WeEnded),
            ((Join, Ban), RoomClass::Blocked),
            ((Ban, Join), RoomClass::Blocked),
            ((Join, Knock), RoomClass::Unknown),
        ];
        for ((me, them), want) in cases {
            assert_eq!(
                classify(&joined("!r:x", me, them), ME),
                want,
                "{me:?}/{them:?}"
            );
        }
        // join/leave: declined vs unfriended needs the membership before the leave
        let mut snap = joined("!r:x", Join, Leave);
        assert_eq!(
            classify(&snap, ME),
            RoomClass::TheyEnded {
                they_left_from_join: None
            }
        );
        snap.members[1].membership_before = Some(Invite);
        assert_eq!(
            classify(&snap, ME),
            RoomClass::TheyEnded {
                they_left_from_join: Some(false)
            }
        );
        snap.members[1].membership_before = Some(Join);
        assert_eq!(
            classify(&snap, ME),
            RoomClass::TheyEnded {
                they_left_from_join: Some(true)
            }
        );
    }

    #[test]
    fn incomplete_state_never_classifies_or_validates() {
        use Membership::*;
        // members not loaded yet (join/not loaded): wait, never clean up
        let mut snap = joined("!r:x", Join, Join);
        snap.members_complete = false;
        assert_eq!(validate(&snap, ME), Validation::Unknown);
        assert_eq!(classify(&snap, ME), RoomClass::Unknown);
        assert_eq!(cleanup_for(classify(&snap, ME), Join), None);
        // create event not arrived yet
        let mut snap = joined("!r:x", Join, Join);
        snap.room_type = None;
        assert_eq!(validate(&snap, ME), Validation::Unknown);
        // join rules not arrived yet
        let mut snap = joined("!r:x", Join, Join);
        snap.join_rule = None;
        assert_eq!(validate(&snap, ME), Validation::Unknown);
    }

    #[test]
    fn validation_rejects_rooms_that_arent_two_person_invite_only_friendships() {
        use Membership::*;
        let mut snap = joined("!r:x", Join, Join);
        snap.room_type = Some("m.space".into());
        assert_eq!(
            validate(&snap, ME),
            Validation::NotFriendship(RejectReason::WrongType)
        );
        let mut snap = joined("!r:x", Join, Join);
        snap.join_rule = Some("public".into());
        assert_eq!(
            validate(&snap, ME),
            Validation::NotFriendship(RejectReason::NotInviteOnly)
        );
        // a third person with any member event: an ordinary room now, shown as one
        let mut snap = joined("!r:x", Join, Join);
        snap.members.push(member(THIRD, Invite));
        assert_eq!(
            validate(&snap, ME),
            Validation::NotFriendship(RejectReason::TooManyMembers)
        );
        assert_eq!(classify(&snap, ME), RoomClass::NotFriendship);
        // only we exist here: the invite never landed
        let mut snap = joined("!r:x", Join, Join);
        snap.members.retain(|m| m.user_id == ME);
        assert_eq!(
            validate(&snap, ME),
            Validation::NotFriendship(RejectReason::OtherMissing)
        );
    }

    #[test]
    fn acceptance_requires_the_expected_person_and_both_joined() {
        use Membership::*;
        // the normal case: we joined their room, both in
        let snap = joined("!r:x", Join, Join);
        assert_eq!(validate_acceptance(&snap, ME, THEM), Validation::Valid);
        // a typed two-person room with someone else is not the friendship we accepted
        let mut snap = joined("!r:x", Join, Join);
        snap.members[1] = member(THIRD, Join);
        assert_eq!(
            validate_acceptance(&snap, ME, THEM),
            Validation::NotFriendship(RejectReason::WrongCounterparty)
        );
        // the expected person never joined (still just an invite on their side)
        let snap = joined("!r:x", Join, Invite);
        assert_eq!(
            validate_acceptance(&snap, ME, THEM),
            Validation::NotFriendship(RejectReason::OtherNotJoined)
        );
        // our own join not visible yet: settling, not a rejection — and not hideable
        let snap = joined("!r:x", Invite, Join);
        assert_eq!(validate_acceptance(&snap, ME, THEM), Validation::Unknown);
        // and the generic checks still apply first (incomplete stays unknown)
        let mut snap = joined("!r:x", Join, Join);
        snap.members_complete = false;
        assert_eq!(validate_acceptance(&snap, ME, THEM), Validation::Unknown);
        // a third member still rejects outright, whoever they are
        let mut snap = joined("!r:x", Join, Join);
        snap.members.push(member(THIRD, Join));
        assert_eq!(
            validate_acceptance(&snap, ME, THEM),
            Validation::NotFriendship(RejectReason::TooManyMembers)
        );
    }

    #[test]
    fn an_invite_is_incoming_pending_but_never_validated() {
        // stripped state is unsigned: it may look like a request, it may never hide a room
        assert_eq!(validate(&invited("!r:x"), ME), Validation::Unknown);
        assert_eq!(classify(&invited("!r:x"), ME), RoomClass::IncomingPending);
        // ...but a wrong type in the stripped create is still rejected outright
        let mut snap = invited("!r:x");
        snap.room_type = Some("m.space".into());
        assert_eq!(
            validate(&snap, ME),
            Validation::NotFriendship(RejectReason::WrongType)
        );
        assert_eq!(classify(&snap, ME), RoomClass::NotFriendship);
    }

    #[test]
    fn cleanup_actions_follow_the_class() {
        use CleanupAction::*;
        use Membership::*;
        assert_eq!(
            cleanup_for(RoomClass::OutgoingPending, Join),
            Some(WithdrawInviteLeaveAndForget)
        );
        assert_eq!(
            cleanup_for(
                RoomClass::TheyEnded {
                    they_left_from_join: Some(false)
                },
                Join
            ),
            Some(LeaveAndForget)
        );
        assert_eq!(cleanup_for(RoomClass::WeEnded, Leave), Some(ForgetOnly));
        assert_eq!(
            cleanup_for(RoomClass::Blocked, Invite),
            Some(LeaveAndForget)
        );
        assert_eq!(cleanup_for(RoomClass::Blocked, Ban), Some(ForgetOnly));
        assert_eq!(cleanup_for(RoomClass::Unknown, Join), None);
        assert_eq!(cleanup_for(RoomClass::NotFriendship, Join), None);
    }

    #[test]
    fn resolve_picks_the_best_status_over_all_rooms() {
        use Membership::*;
        let snaps = vec![joined("!b:x", Join, Invite), joined("!a:x", Join, Join)];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.status, Some(FriendStatus::Friend));
        assert_eq!(resolved.room_id.as_deref(), Some("!a:x"));
        // the pending duplicate goes only because the winner is mutual
        assert_eq!(resolved.cleanups.len(), 1);
        assert_eq!(resolved.cleanups[0].room_id, "!b:x");
        assert_eq!(
            resolved.cleanups[0].action,
            CleanupAction::WithdrawInviteLeaveAndForget
        );
    }

    #[test]
    fn crossed_requests_keep_the_smaller_room_and_drop_nothing_yet() {
        use Membership::*;
        // our outgoing room is smaller: the other side accepts it, we just wait
        let snaps = vec![joined("!a:x", Join, Invite), invited("!b:x")];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.status, Some(FriendStatus::Outgoing));
        assert_eq!(resolved.room_id.as_deref(), Some("!a:x"));
        assert_eq!(resolved.auto_accept_room_id, None);
        assert!(resolved.cleanups.is_empty(), "{resolved:?}");

        // their incoming room is smaller: we accept it ourselves, still dropping nothing
        let snaps = vec![joined("!b:x", Join, Invite), invited("!a:x")];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.status, Some(FriendStatus::Incoming));
        assert_eq!(resolved.room_id.as_deref(), Some("!a:x"));
        assert_eq!(resolved.auto_accept_room_id.as_deref(), Some("!a:x"));
        assert!(resolved.cleanups.is_empty(), "{resolved:?}");
    }

    #[test]
    fn a_mutual_room_always_wins_and_then_losers_are_dropped() {
        use Membership::*;
        // smaller outgoing pending loses to a larger mutual room (accepted by hand elsewhere)
        let snaps = vec![joined("!a:x", Join, Invite), joined("!b:x", Join, Join)];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.status, Some(FriendStatus::Friend));
        assert_eq!(resolved.room_id.as_deref(), Some("!b:x"));
        assert_eq!(resolved.cleanups.len(), 1);
        assert_eq!(resolved.cleanups[0].room_id, "!a:x");

        // both mutual: smaller ID wins, the other mutual room is the loser
        let snaps = vec![joined("!b:x", Join, Join), joined("!a:x", Join, Join)];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.room_id.as_deref(), Some("!a:x"));
        assert_eq!(resolved.cleanups.len(), 1);
        assert_eq!(resolved.cleanups[0].room_id, "!b:x");
        assert_eq!(resolved.cleanups[0].action, CleanupAction::LeaveAndForget);
    }

    #[test]
    fn dm_link_is_copied_from_a_loser_to_a_winner_without_one() {
        use Membership::*;
        let mut loser = joined("!a:x", Join, Invite);
        loser.dm_room_id = Some("!dm:x".into());
        let snaps = vec![loser, joined("!b:x", Join, Join)];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.dm_room_id.as_deref(), Some("!dm:x"));
        assert_eq!(
            resolved.dm_link_copy,
            Some(DmLinkCopy {
                from_room_id: "!a:x".into(),
                to_room_id: "!b:x".into(),
                dm_room_id: "!dm:x".into(),
            })
        );
        // a winner with its own link keeps it and nothing is copied
        let mut winner = joined("!b:x", Join, Join);
        winner.dm_room_id = Some("!winner-dm:x".into());
        let mut loser = joined("!a:x", Join, Invite);
        loser.dm_room_id = Some("!dm:x".into());
        let resolved = resolve(THEM, ME, &[loser, winner]);
        assert_eq!(resolved.dm_room_id.as_deref(), Some("!winner-dm:x"));
        assert_eq!(resolved.dm_link_copy, None);
    }

    #[test]
    fn ended_rooms_clean_up_even_while_another_room_is_pending() {
        use Membership::*;
        // the declined room goes (we leave and forget); the pending one stays, so the person
        // never flashes as unfriended
        let snaps = vec![joined("!a:x", Join, Leave), joined("!b:x", Join, Invite)];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.status, Some(FriendStatus::Outgoing));
        assert_eq!(resolved.room_id.as_deref(), Some("!b:x"));
        assert_eq!(resolved.cleanups.len(), 1);
        assert_eq!(resolved.cleanups[0].room_id, "!a:x");
        assert_eq!(resolved.cleanups[0].action, CleanupAction::LeaveAndForget);
    }

    #[test]
    fn one_row_per_person_whatever_else_is_sharing_the_room_list() {
        use Membership::*;
        let mut third = joined("!t:x", Join, Join);
        third.members.push(member(THIRD, Join));
        let snaps = vec![third, joined("!a:x", Join, Invite)];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.status, Some(FriendStatus::Outgoing));
        assert!(!resolved.has_unknown_room);
        let resolved = resolve(THIRD, ME, &snaps);
        assert_eq!(resolved.status, None);
    }

    #[test]
    fn acceptance_consent_rechecks_ignore_and_closed_but_keeps_crossed() {
        // open and not ignored: always allowed, crossed or not
        assert_eq!(accept_consent(false, true, false), AcceptConsent::Allow);
        assert_eq!(accept_consent(false, true, true), AcceptConsent::Allow);
        // closed: only a crossed request (we already asked) may still be accepted
        assert_eq!(accept_consent(false, false, false), AcceptConsent::Closed);
        assert_eq!(accept_consent(false, false, true), AcceptConsent::Allow);
        // ignored always wins, even for a crossed request
        assert_eq!(accept_consent(true, true, false), AcceptConsent::Ignored);
        assert_eq!(accept_consent(true, false, true), AcceptConsent::Ignored);
    }

    #[test]
    fn an_unknown_room_blocks_nothing_but_itself() {
        use Membership::*;
        let mut unknown = joined("!u:x", Join, Invite);
        unknown.members_complete = false;
        let snaps = vec![unknown, joined("!a:x", Join, Join)];
        let resolved = resolve(THEM, ME, &snaps);
        assert_eq!(resolved.status, Some(FriendStatus::Friend));
        assert!(resolved.has_unknown_room);
        assert!(
            resolved.cleanups.is_empty(),
            "the unknown room is untouched"
        );
    }
}
