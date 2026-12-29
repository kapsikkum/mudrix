//! Room → peer resolution for direct `/r/` and `/dm/` links to hidden friendship rooms.
//!
//! The web's friends list names only each person's representative room, so a link naming any
//! other hidden friendship room — a duplicate loser not yet cleaned up, say — cannot be routed
//! from `watchFriends` alone. [`MudrixClient::friendship_peer_for_room`] answers for one room
//! from that room's snapshot only: local state, plus — only for a joined room already claiming
//! the friendship type whose members have not synced yet — one deduped member fetch (the SDK's
//! `sync_members`), so an unsynced friendship resolves instead of masquerading as an ordinary
//! room. An ordinary room (never claiming the type, so never fetched), a room this device
//! doesn't know, or a failed fetch all come back `None` and the app's bounded fallback decides
//! navigation from there.
//!
//! Privacy is the same rule the push path and the friends-list rows apply, and it is checked
//! here, in the core, so no app can reveal what the core suppresses: an ignored peer never
//! resolves, and an incoming request never resolves while requests are closed — unless it is
//! crossed (we already asked that person; theirs is their yes). A suppressed request is
//! indistinguishable from an ordinary room in the answer, by design. Ended, unknown and
//! non-friendship rooms never resolve either; only live friendship classes do.

use matrix_sdk::RoomState;

use super::{accept_consent, claims_friendship_type, classify, AcceptConsent, RoomClass};
use crate::{
    rooms::{parse_room_id, parse_user_id},
    MudrixClient,
};

/// Whether a friendship room's peer may be revealed to the apps for a direct link, from the
/// room's class and the privacy facts. Live classes reveal: mutual friends and our own sent
/// requests stay visible and answerable while requests are closed; an incoming request
/// reveals only with consent (open, or crossed while closed, and never from an ignored peer).
fn reveal_peer(
    class: RoomClass,
    peer: Option<&str>,
    own_user_id: &str,
    ignored: bool,
    requests_open: bool,
    crossed: bool,
) -> Option<String> {
    let peer = peer?;
    if peer.is_empty() || peer == own_user_id {
        return None;
    }
    match class {
        RoomClass::Mutual | RoomClass::OutgoingPending => {
            if ignored {
                None
            } else {
                Some(peer.to_owned())
            }
        }
        RoomClass::IncomingPending => match accept_consent(ignored, requests_open, crossed) {
            AcceptConsent::Allow => Some(peer.to_owned()),
            AcceptConsent::Ignored | AcceptConsent::Closed => None,
        },
        RoomClass::TheyEnded { .. }
        | RoomClass::WeEnded
        | RoomClass::Blocked
        | RoomClass::Unknown
        | RoomClass::NotFriendship => None,
    }
}

/// Whether resolving a link to this joined room may fetch its members: only
/// when they have not synced yet. A synced room is read locally either way
/// (`joined_snapshot_inner` itself no-ops the fetch then), and an ordinary
/// room never reaches the fetch — the type prefilter in
/// `friendship_peer_for_room` has already excluded it.
fn link_needs_member_fetch(members_synced: bool) -> bool {
    !members_synced
}

impl MudrixClient {
    /// The other person in a hidden friendship room, for routing a direct link to it: `Some`
    /// only when the room is a live, validated friendship (joined, claiming the type, complete
    /// members — the same bar as list hiding) or a friendship-typed invite, and revealing them
    /// passes the privacy rules above. Any duplicate room for the same person resolves on its
    /// own, without reference to which room represents the friendship in the friends list.
    /// Local state, except that one claimed joined room with unsynced members gets a single
    /// deduped `sync_members` fetch first (see `link_needs_member_fetch`): without it an
    /// unsynced friendship classified `Unknown`, answered `None`, and the app fell through to
    /// opening the hidden room as an ordinary timeline. A failed fetch leaves the snapshot
    /// incomplete, hence `Unknown`, hence still `None` — the reveal side stays fail-closed.
    pub async fn friendship_peer_for_room(&self, room_id: &str) -> Option<String> {
        let own = self.own_user_id().ok()?;
        let room = self.sdk().get_room(parse_room_id(room_id).ok()?)?;
        let snap = match room.state() {
            RoomState::Joined => {
                if !claims_friendship_type(&room) {
                    return None;
                }
                let fetch_members = link_needs_member_fetch(room.are_members_synced());
                self.joined_snapshot_inner(&room, fetch_members).await
            }
            RoomState::Invited => self.invited_snapshot(&room).await?,
            _ => return None,
        };
        let class = classify(&snap, &own);
        if !matches!(
            class,
            RoomClass::Mutual | RoomClass::OutgoingPending | RoomClass::IncomingPending
        ) {
            return None;
        }
        let peer = snap.other_member(&own)?.user_id.clone();
        let peer_id = parse_user_id(&peer).ok()?;
        let ignored = self.sdk().is_user_ignored(peer_id).await;
        let requests_open = self.friend_requests_open_cached().await;
        // The crossed exception is judged from local state only, and only when it decides:
        // an incoming request while closed, from someone not ignored.
        let crossed = class == RoomClass::IncomingPending
            && !requests_open
            && !ignored
            && self.has_outgoing_friendship_to_local(&peer).await;
        reveal_peer(class, Some(&peer), &own, ignored, requests_open, crossed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWN: &str = "@me:example.org";
    const PEER: &str = "@peer:example.org";

    fn reveal(
        class: RoomClass,
        ignored: bool,
        requests_open: bool,
        crossed: bool,
    ) -> Option<String> {
        reveal_peer(class, Some(PEER), OWN, ignored, requests_open, crossed)
    }

    #[test]
    fn only_an_unsynced_claimed_room_fetches_its_members() {
        // Unsynced: fetch, or the room classified Unknown and the caller fell
        // through to opening the hidden room as an ordinary timeline.
        assert!(link_needs_member_fetch(false));
        // Synced: local state only, no server round trip on a direct link.
        assert!(!link_needs_member_fetch(true));
    }

    #[test]
    fn live_friendships_reveal_their_peer() {
        // Mutual friends and our sent requests reveal even while requests are closed.
        assert_eq!(
            reveal(RoomClass::Mutual, false, true, false).as_deref(),
            Some(PEER)
        );
        assert_eq!(
            reveal(RoomClass::Mutual, false, false, false).as_deref(),
            Some(PEER)
        );
        assert_eq!(
            reveal(RoomClass::OutgoingPending, false, false, false).as_deref(),
            Some(PEER)
        );
        // An incoming request reveals while open.
        assert_eq!(
            reveal(RoomClass::IncomingPending, false, true, false).as_deref(),
            Some(PEER)
        );
    }

    #[test]
    fn a_closed_request_stays_hidden_unless_it_is_crossed() {
        // Closed and not crossed: the request is declined unseen, so its sender must not be
        // revealed by a link either.
        assert_eq!(
            reveal(RoomClass::IncomingPending, false, false, false),
            None
        );
        // Crossed (we already asked them): their request is their yes, and it reveals.
        assert_eq!(
            reveal(RoomClass::IncomingPending, false, false, true).as_deref(),
            Some(PEER)
        );
    }

    #[test]
    fn an_ignored_peer_never_reveals() {
        for class in [
            RoomClass::Mutual,
            RoomClass::OutgoingPending,
            RoomClass::IncomingPending,
        ] {
            assert_eq!(reveal(class, true, true, true), None, "{class:?}");
            assert_eq!(reveal(class, true, false, true), None, "{class:?}");
        }
    }

    #[test]
    fn ended_and_unknown_rooms_never_reveal() {
        for class in [
            RoomClass::TheyEnded {
                they_left_from_join: Some(true),
            },
            RoomClass::TheyEnded {
                they_left_from_join: None,
            },
            RoomClass::WeEnded,
            RoomClass::Blocked,
            RoomClass::Unknown,
            RoomClass::NotFriendship,
        ] {
            assert_eq!(reveal(class, false, true, true), None, "{class:?}");
        }
        // Ourselves, or nobody, is never a peer.
        assert_eq!(
            reveal_peer(RoomClass::Mutual, Some(OWN), OWN, false, true, false),
            None
        );
        assert_eq!(
            reveal_peer(RoomClass::Mutual, Some(""), OWN, false, true, false),
            None
        );
        assert_eq!(
            reveal_peer(RoomClass::Mutual, None, OWN, false, true, false),
            None
        );
    }
}
