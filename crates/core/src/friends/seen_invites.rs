//! Invited friendship rooms this client has already identified.
//!
//! A cancelled invite can land as a partial left room: the friendship type and
//! our own `leave` member event survive, but the join rules are unknown, the
//! create event (and with it its sender) may be absent, and the inviter's
//! member event is gone. That shape alone does not prove the pair, so it is
//! never forgotten on its own. What does prove it is remembering this exact
//! room ID from when it was seen as an invite — an invite snapshot names the
//! inviter, and room IDs are never reused for a different room. The set lives
//! on the client (`FriendsState` in `friends.rs`), not in a watch loop, so an
//! invite identified by one subscription still recognises its room in a later
//! subscription even when no watcher ran in between. Pure data, unit tested.

use std::collections::HashSet;

/// Room IDs identified as invited friendships, kept only while the room is
/// still known locally (see `retain_known`)
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct SeenInvitedFriendships {
    room_ids: HashSet<String>,
}

impl SeenInvitedFriendships {
    /// Records one invited friendship room. Returns whether it was new;
    /// an empty ID is never a room and is ignored.
    pub(crate) fn remember(&mut self, room_id: &str) -> bool {
        !room_id.is_empty() && self.room_ids.insert(room_id.to_owned())
    }

    /// Whether this exact room was identified as an invited friendship
    pub(crate) fn contains(&self, room_id: &str) -> bool {
        self.room_ids.contains(room_id)
    }

    /// Drops one room (it was forgotten, so the ID is no longer needed).
    /// Returns whether it was present.
    pub(crate) fn forget(&mut self, room_id: &str) -> bool {
        self.room_ids.remove(room_id)
    }

    /// Drops every ID whose room is no longer known locally, so the set stays
    /// bounded by the rooms on this device instead of growing with every
    /// request ever received. A forgotten room needs no ID any more; a room
    /// that is still known (joined, invited, or the left candidate itself)
    /// keeps its own.
    pub(crate) fn retain_known(&mut self, known_room_ids: &HashSet<String>) {
        self.room_ids
            .retain(|room_id| known_room_ids.contains(room_id));
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    fn known(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|id| (*id).to_owned()).collect()
    }

    #[test]
    fn remembering_is_exact_and_idempotent() {
        let mut seen = SeenInvitedFriendships::default();
        assert!(!seen.contains("!a:x"));
        assert!(seen.remember("!a:x"));
        assert!(!seen.remember("!a:x"), "recording twice changes nothing");
        assert!(seen.contains("!a:x"));
        assert!(!seen.contains("!b:x"), "only the exact room ID matches");
        assert!(!seen.remember(""), "an empty ID is not a room");
        assert!(!seen.contains(""));
    }

    #[test]
    fn forgetting_drops_only_that_room() {
        let mut seen = SeenInvitedFriendships::default();
        seen.remember("!a:x");
        seen.remember("!b:x");
        assert!(seen.forget("!a:x"));
        assert!(!seen.forget("!a:x"), "already gone");
        assert!(!seen.contains("!a:x"));
        assert!(seen.contains("!b:x"), "the other room is untouched");
    }

    #[test]
    fn retaining_known_keeps_only_rooms_still_known() {
        let mut seen = SeenInvitedFriendships::default();
        seen.remember("!gone:x");
        seen.remember("!left:x");
        seen.remember("!joined:x");
        seen.retain_known(&known(&["!left:x", "!joined:x"]));
        assert!(
            !seen.contains("!gone:x"),
            "a room no longer known needs no ID"
        );
        assert!(seen.contains("!left:x"), "the left candidate keeps its ID");
        assert!(seen.contains("!joined:x"));
        seen.retain_known(&HashSet::new());
        assert!(!seen.contains("!left:x"));
        assert!(!seen.contains("!joined:x"));
    }
}
