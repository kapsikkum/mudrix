//! Durable retries for friendship clean-ups that failed.
//!
//! A leave, forget, withdraw or decline that errors must not be reported as done nor simply
//! dropped: the room is still there and still classified, so a later round can finish it.
//! The queue below remembers what to redo, and `friends.rs` persists it in the state store
//! (writes serialized there, the store copy loaded exactly once under a lock), so a failed
//! clean-up survives a restart and the next `watch_friends` round (or the next send) retries
//! it. Entries leave the queue only when their retry succeeds or no longer applies; a room
//! that is gone counts as done.
//!
//! Intents whose action cannot be chosen yet because a room's members are incomplete are
//! recorded **per room**, never per person: a queued "end/cancel/decline with this user"
//! must not be able to fire later on a new, unrelated friendship with the same person made
//! after the old intent was recorded. There is one room-scoped exception in the other
//! direction: `VerifyAutoAccept` re-checks one auto-joined room's real state on later
//! rounds (bounded attempts), so an unverified auto-join is never left as-is forever.
//! Pure data plus (de)serialisation, so it is unit tested here.
//!
//! Two rules keep a queued retry from ever replaying a stale destructive
//! action. First, entries for a manual decline/cancel/end are *conditional*
//! room intents, not unconditional clean-ups: on retry they re-read that
//! room under the clean-up guard and act only if its current class still
//! matches the intent (see [`intent_decision`]). A cancel recorded while a
//! request was outgoing must not kick the person if they accepted in the
//! meantime and the room is mutual now. Second, a multi-step action records
//! its [`CleanupPhase`] progress: once the leave step has succeeded the
//! retry is forget-only, however the room's class reads by then.
//!
//! Every recorded entry carries a queue generation. Executors snapshot the
//! generation together with the entry, hold it under the room's clean-up
//! guard, and acknowledge (remove or replace) the entry only if the stored
//! generation still matches: an entry recorded by a newer tap while an older
//! retry was running is never clobbered or cleared by that retry, and the
//! guard is released only after the acknowledgement lands.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use super::state::{CleanupAction, Membership, RoomClass, RoomCleanup, cleanup_for};

/// What a recorded per-room intent should do once the room's state is known enough
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum RoomIntentKind {
    /// End this room by whatever class it turns out to be (remove, block, ignore)
    End,
    /// Cancel this room only if it is still our outgoing pending request
    Cancel,
    /// Decline this room only if it is still their incoming pending request
    Decline,
    /// Re-check this auto-accepted room's real state; hush it if valid, roll it back if
    /// definitely not the friendship, and give up (roll back) after bounded attempts
    VerifyAutoAccept,
}

/// How far a multi-step clean-up (withdraw → leave → forget, or leave →
/// forget) got before it failed or the attempt ended. Once `Left`, the only
/// step a retry may still run is the forget: the membership changes the
/// earlier steps made must never be replayed, and the room may no longer
/// read as the class the action started from.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) enum CleanupPhase {
    /// Nothing has succeeded yet (or the failing step was the first one)
    #[default]
    NotStarted,
    /// The invite was withdrawn (kick landed, or provably no longer pending);
    /// leave (and forget) remain, the kick must not be replayed
    Withdrawn,
    /// We left the room; only the forget remains
    Left,
}

/// The step sequence still to run for `action` starting at `phase`, or `None`
/// when the action is already complete (a decline-only action that has left).
/// Pure, so the phase transitions are unit tested here.
pub(crate) fn remaining_action(
    action: CleanupAction,
    phase: CleanupPhase,
) -> Option<CleanupAction> {
    use CleanupAction::*;
    match phase {
        CleanupPhase::Left => match action {
            // Decline-only is complete once left; everything else still owes a forget
            DeclineOnly => None,
            _ => Some(ForgetOnly),
        },
        CleanupPhase::Withdrawn => Some(match action {
            WithdrawInviteLeaveAndForget | LeaveAndForget => LeaveAndForget,
            DeclineOnly => DeclineOnly,
            ForgetOnly => ForgetOnly,
        }),
        CleanupPhase::NotStarted => Some(action),
    }
}

/// One room-scoped retry intent: this room, with this other person, nothing broader
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PendingRoomIntent {
    pub room_id: String,
    pub other_user_id: String,
    pub intent: RoomIntentKind,
    /// Retries already spent (only `VerifyAutoAccept` counts them, towards its bound);
    /// missing in stored data written before the field existed counts as none
    #[serde(default)]
    pub attempts: u32,
    /// Mutation steps already completed by earlier attempts (see
    /// [`CleanupPhase`]); missing in older stored data counts as none started
    #[serde(default)]
    pub phase: CleanupPhase,
    /// Queue generation stamped by `PendingQueue::record`; an acknowledgement
    /// only lands while the stored generation still equals the snapshotted one
    #[serde(default)]
    pub generation: u64,
}

/// What a conditional room intent should do against a room's *current* class,
/// freshly re-read under the clean-up guard. Pure: the caller supplies the
/// class, our membership, and whether the room still holds the recorded peer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum IntentDecision {
    /// Act now, with this action (already phase-adjusted by the caller when
    /// it executes: a completed phase is never replayed)
    Act(CleanupAction),
    /// The intent no longer applies (accepted meanwhile, room repurposed,
    /// different peer): drop the entry without touching the room
    NotApplicable,
    /// The room still cannot be classified: keep the entry for a later round
    StillUnknown,
}

/// Whether a queued DM-link copy may still be applied to its winner room:
/// only a mutual friendship with the recorded peer may lend/find its link.
/// An unknown room is handled by the caller as still-unknown, never here.
pub(crate) fn dm_copy_should_apply(class: RoomClass, peer_matches: bool) -> bool {
    peer_matches && class == RoomClass::Mutual
}

/// The action one conditional intent takes on a room whose current class is
/// known. This is the stale-replay guard: `Cancel` acts only while the
/// request is still outgoing (or already ended by the other side, where
/// finishing the leave/forget is the recorded goal), `Decline` only while
/// still incoming (or already left, where only the forget remains), and
/// `End` acts by whatever class the room has now. Completed phases win over
/// the class: `Left` always retries the forget only, and `Withdrawn` always
/// finishes leave-and-forget without replaying the kick, because those
/// steps already happened under the guard for this room and peer.
#[allow(clippy::too_many_arguments)]
pub(crate) fn intent_decision(
    kind: RoomIntentKind,
    phase: CleanupPhase,
    class: RoomClass,
    own_membership: Membership,
    peer_matches: bool,
    sole_member: bool,
) -> IntentDecision {
    use CleanupAction::*;
    use RoomIntentKind::*;
    if phase == CleanupPhase::Left {
        return IntentDecision::Act(ForgetOnly);
    }
    match class {
        RoomClass::Unknown => {
            return if phase == CleanupPhase::Withdrawn {
                IntentDecision::Act(LeaveAndForget)
            } else {
                IntentDecision::StillUnknown
            };
        }
        RoomClass::NotFriendship => {
            // A sole-member room is the empty room a failed send created and
            // could not invite into: an `End` recorded for its rollback may
            // still drop it. Any other repurposed room is left untouched,
            // unless a withdraw already completed under the guard.
            return if sole_member && kind == End {
                IntentDecision::Act(LeaveAndForget)
            } else if phase == CleanupPhase::Withdrawn {
                IntentDecision::Act(LeaveAndForget)
            } else {
                IntentDecision::NotApplicable
            };
        }
        _ => {}
    }
    if !peer_matches {
        return IntentDecision::NotApplicable;
    }
    if phase == CleanupPhase::Withdrawn {
        return IntentDecision::Act(LeaveAndForget);
    }
    match kind {
        End => IntentDecision::Act(match class {
            // Manual end declines an incoming room including the forget,
            // like a decline; every other class cleans up by its own rule.
            RoomClass::IncomingPending => LeaveAndForget,
            _ => cleanup_for(class, own_membership).unwrap_or(LeaveAndForget),
        }),
        Cancel => match class {
            RoomClass::OutgoingPending => IntentDecision::Act(WithdrawInviteLeaveAndForget),
            // They declined or were withdrawn elsewhere: finishing the
            // leave/forget is still the recorded cancel.
            RoomClass::TheyEnded { .. } => IntentDecision::Act(LeaveAndForget),
            RoomClass::WeEnded => IntentDecision::Act(ForgetOnly),
            RoomClass::Blocked => {
                IntentDecision::Act(cleanup_for(class, own_membership).unwrap_or(ForgetOnly))
            }
            // Accepted meanwhile (or not ours to cancel): never kick a friend.
            RoomClass::Mutual
            | RoomClass::IncomingPending
            | RoomClass::Unknown
            | RoomClass::NotFriendship => IntentDecision::NotApplicable,
        },
        Decline => match class {
            RoomClass::IncomingPending | RoomClass::TheyEnded { .. } => {
                IntentDecision::Act(LeaveAndForget)
            }
            RoomClass::WeEnded => IntentDecision::Act(ForgetOnly),
            RoomClass::Blocked => {
                IntentDecision::Act(cleanup_for(class, own_membership).unwrap_or(ForgetOnly))
            }
            // Accepted meanwhile: a stale decline must never unfriend.
            RoomClass::Mutual
            | RoomClass::OutgoingPending
            | RoomClass::Unknown
            | RoomClass::NotFriendship => IntentDecision::NotApplicable,
        },
        // Handled by the caller before this decision is consulted.
        VerifyAutoAccept => IntentDecision::NotApplicable,
    }
}

/// One queued clean-up with its mutation progress. The cleanup fields are
/// flattened so stored queues written before phases/generations existed
/// (plain `RoomCleanup` JSON) still parse, counting as not-started.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PendingCleanup {
    #[serde(flatten)]
    pub cleanup: RoomCleanup,
    #[serde(default)]
    pub phase: CleanupPhase,
    #[serde(default)]
    pub generation: u64,
}

impl PendingCleanup {
    pub(crate) fn new(cleanup: RoomCleanup, phase: CleanupPhase) -> Self {
        PendingCleanup {
            cleanup,
            phase,
            generation: 0,
        }
    }
}

/// One queued DM-link copy: put `dm_room_id` (read from the source room,
/// which must be preserved until this lands) onto the winner room. Keyed by
/// the source room, like every other entry.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PendingDmCopy {
    pub from_room_id: String,
    pub to_room_id: String,
    pub dm_room_id: String,
    pub other_user_id: String,
    #[serde(default)]
    pub generation: u64,
}

/// One thing to redo later
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PendingEntry {
    /// Redo one room's clean-up (leave/forget, withdraw, forget only, ...)
    Cleanup(PendingCleanup),
    /// Redo one room's intent once its membership is known
    RoomIntent(PendingRoomIntent),
    /// Copy a DM link from a preserved loser room onto the winner room
    DmCopy(PendingDmCopy),
}

/// The queue plus whether the stored copy has been loaded yet. The load itself is
/// serialized by a lock in `friends.rs`, held across the store read, so concurrent
/// subscriptions cannot record against a half-loaded queue or persist over the stored
/// copy before it has merged in.
#[derive(Default)]
pub(crate) struct PendingLoad {
    pub queue: PendingQueue,
    pub loaded: bool,
}

/// The queued retries, keyed by room so recording the same thing twice never duplicates it
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct PendingQueue {
    cleanups: BTreeMap<String, PendingCleanup>,
    room_intents: BTreeMap<String, PendingRoomIntent>,
    #[serde(default)]
    dm_copies: BTreeMap<String, PendingDmCopy>,
    /// Last generation handed out by `record`; monotone within the queue, so a
    /// snapshot's generation identifies exactly the entry it was taken from
    #[serde(default)]
    next_generation: u64,
}

impl PendingQueue {
    pub(crate) fn is_empty(&self) -> bool {
        self.cleanups.is_empty() && self.room_intents.is_empty() && self.dm_copies.is_empty()
    }

    fn stamp(&mut self) -> u64 {
        self.next_generation = self.next_generation.saturating_add(1);
        self.next_generation
    }

    /// Stores `entry`, stamping it with the next generation (returned). Any
    /// older entry for the same room and kind is replaced: this record is the
    /// newest word for that room.
    pub(crate) fn record(&mut self, entry: PendingEntry) -> u64 {
        let generation = self.stamp();
        match entry {
            PendingEntry::Cleanup(mut cleanup) => {
                cleanup.generation = generation;
                self.cleanups
                    .insert(cleanup.cleanup.room_id.clone(), cleanup);
            }
            PendingEntry::RoomIntent(mut intent) => {
                intent.generation = generation;
                self.room_intents.insert(intent.room_id.clone(), intent);
            }
            PendingEntry::DmCopy(mut copy) => {
                copy.generation = generation;
                self.dm_copies.insert(copy.from_room_id.clone(), copy);
            }
        }
        generation
    }

    /// The stored generation for one entry kind and room (`None` when absent)
    fn current_generation(&self, entry: &PendingEntry) -> Option<u64> {
        match entry {
            PendingEntry::Cleanup(cleanup) => self
                .cleanups
                .get(&cleanup.cleanup.room_id)
                .map(|stored| stored.generation),
            PendingEntry::RoomIntent(intent) => self
                .room_intents
                .get(&intent.room_id)
                .map(|stored| stored.generation),
            PendingEntry::DmCopy(copy) => self
                .dm_copies
                .get(&copy.from_room_id)
                .map(|stored| stored.generation),
        }
    }

    /// Records `entry` only if the stored entry for its room and kind is
    /// still the one the caller snapshotted (`expected` is that entry's
    /// generation, or `None` when there was none). A newer entry recorded
    /// while the caller was executing wins and is left untouched. Returns
    /// the new entry's generation when recorded.
    pub(crate) fn record_if_current(
        &mut self,
        entry: PendingEntry,
        expected: Option<u64>,
    ) -> Option<u64> {
        if self.current_generation(&entry) != expected {
            return None;
        }
        Some(self.record(entry))
    }

    fn ack<T>(
        map: &mut BTreeMap<String, T>,
        room_id: &str,
        expected: Option<u64>,
        generation_of: impl Fn(&T) -> u64,
    ) -> bool {
        match map.get(room_id) {
            Some(stored) if Some(generation_of(stored)) == expected => {
                map.remove(room_id);
                true
            }
            _ => false,
        }
    }

    /// Acknowledges a finished clean-up: removes it only while it is still
    /// the entry the executor snapshotted. `expected` is `None` when no entry
    /// existed at snapshot time, in which case an entry recorded since is
    /// preserved, not removed.
    pub(crate) fn ack_cleanup(&mut self, room_id: &str, expected: Option<u64>) -> bool {
        Self::ack(&mut self.cleanups, room_id, expected, |e| e.generation)
    }

    /// Acknowledges a finished room intent (see [`Self::ack_cleanup`])
    pub(crate) fn ack_room_intent(&mut self, room_id: &str, expected: Option<u64>) -> bool {
        Self::ack(&mut self.room_intents, room_id, expected, |e| e.generation)
    }

    /// Acknowledges a finished DM copy, keyed by its source room
    pub(crate) fn ack_dm_copy(&mut self, from_room_id: &str, expected: Option<u64>) -> bool {
        Self::ack(&mut self.dm_copies, from_room_id, expected, |e| {
            e.generation
        })
    }

    /// The generation of the clean-up currently stored for a room, if any:
    /// snapshot this before executing so the acknowledgement can be guarded
    pub(crate) fn cleanup_generation(&self, room_id: &str) -> Option<u64> {
        self.cleanups.get(room_id).map(|e| e.generation)
    }

    /// The generation of the room intent currently stored for a room, if any
    pub(crate) fn room_intent_generation(&self, room_id: &str) -> Option<u64> {
        self.room_intents.get(room_id).map(|e| e.generation)
    }

    /// The generation of the DM copy currently stored for a source room, if any
    pub(crate) fn dm_copy_generation(&self, from_room_id: &str) -> Option<u64> {
        self.dm_copies.get(from_room_id).map(|e| e.generation)
    }

    /// Drops everything queued for one room (it succeeded, by whichever path, or no longer
    /// applies). Returns whether anything was there. For a brand-new room's own
    /// clean-up only: executors of a snapshotted entry use the generation-guarded
    /// acknowledgements above instead, so a newer entry survives them.
    pub(crate) fn clear_room(&mut self, room_id: &str) -> bool {
        let cleanup = self.cleanups.remove(room_id).is_some();
        let intent = self.room_intents.remove(room_id).is_some();
        let mut copy = self.dm_copies.remove(room_id).is_some();
        let orphaned: Vec<String> = self
            .dm_copies
            .iter()
            .filter(|(_, stored)| stored.to_room_id == room_id)
            .map(|(from, _)| from.clone())
            .collect();
        for from in orphaned {
            copy |= self.dm_copies.remove(&from).is_some();
        }
        cleanup || intent || copy
    }

    /// Room clean-ups to retry, smallest room ID first (the map's order)
    pub(crate) fn cleanups(&self) -> Vec<PendingCleanup> {
        self.cleanups.values().cloned().collect()
    }

    /// Room intents to retry, smallest room ID first (the map's order)
    pub(crate) fn room_intents(&self) -> Vec<PendingRoomIntent> {
        self.room_intents.values().cloned().collect()
    }

    /// DM-link copies to retry, smallest source room ID first (the map's order)
    pub(crate) fn dm_copies(&self) -> Vec<PendingDmCopy> {
        self.dm_copies.values().cloned().collect()
    }

    /// Unions another queue into this one (the stored copy loaded at start, merged with
    /// anything recorded before the load finished). Ours wins per room: it was recorded
    /// after the load lock was taken, so it is the newer intent for that room.
    /// Stored generations keep their meaning after the merge, and the next
    /// stamped generation passes every stored one.
    pub(crate) fn merge(&mut self, other: PendingQueue) {
        let stored_max = other
            .cleanups
            .values()
            .map(|e| e.generation)
            .chain(other.room_intents.values().map(|e| e.generation))
            .chain(other.dm_copies.values().map(|e| e.generation))
            .max()
            .unwrap_or(0);
        self.next_generation = self.next_generation.max(stored_max);
        for (room_id, cleanup) in other.cleanups {
            self.cleanups.entry(room_id).or_insert(cleanup);
        }
        for (room_id, intent) in other.room_intents {
            self.room_intents.entry(room_id).or_insert(intent);
        }
        for (from_room_id, copy) in other.dm_copies {
            self.dm_copies.entry(from_room_id).or_insert(copy);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::friends::state::CleanupAction;

    fn cleanup(room_id: &str) -> PendingCleanup {
        PendingCleanup::new(
            RoomCleanup {
                room_id: room_id.into(),
                action: CleanupAction::LeaveAndForget,
                other_user_id: "@them:x".into(),
            },
            CleanupPhase::NotStarted,
        )
    }

    fn intent(room_id: &str, kind: RoomIntentKind) -> PendingRoomIntent {
        PendingRoomIntent {
            room_id: room_id.into(),
            other_user_id: "@them:x".into(),
            intent: kind,
            attempts: 0,
            phase: CleanupPhase::NotStarted,
            generation: 0,
        }
    }

    fn dm_copy(from: &str, to: &str) -> PendingDmCopy {
        PendingDmCopy {
            from_room_id: from.into(),
            to_room_id: to.into(),
            dm_room_id: "!dm:x".into(),
            other_user_id: "@them:x".into(),
            generation: 0,
        }
    }

    #[test]
    fn recording_the_same_room_twice_keeps_one_entry() {
        let mut queue = PendingQueue::default();
        assert!(queue.is_empty());
        queue.record(PendingEntry::Cleanup(cleanup("!a:x")));
        let mut updated = cleanup("!a:x");
        updated.cleanup.action = CleanupAction::ForgetOnly;
        queue.record(PendingEntry::Cleanup(updated));
        assert_eq!(queue.cleanups().len(), 1);
        assert_eq!(
            queue.cleanups()[0].cleanup.action,
            CleanupAction::ForgetOnly,
            "the newest action for the room wins"
        );
        // a room intent replaces, never duplicates alongside
        queue.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::End,
        )));
        queue.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::Cancel,
        )));
        assert_eq!(queue.room_intents().len(), 1);
        assert_eq!(queue.room_intents()[0].intent, RoomIntentKind::Cancel);
        assert!(!queue.is_empty());
    }

    #[test]
    fn intents_stay_scoped_to_their_room() {
        // The old per-person intent shape would have matched any later room with this
        // user; the queue only ever keys by room, so a new room is never covered by an
        // intent recorded for an older one, and clearing a room drops both kinds.
        let mut queue = PendingQueue::default();
        queue.record(PendingEntry::RoomIntent(intent(
            "!old:x",
            RoomIntentKind::End,
        )));
        queue.record(PendingEntry::Cleanup(cleanup("!old:x")));
        assert!(!queue.clear_room("!new:x"), "a different room is untouched");
        assert_eq!(queue.room_intents().len(), 1);
        assert!(queue.clear_room("!old:x"), "both entries for the room go");
        assert!(!queue.clear_room("!old:x"), "already gone");
        assert!(queue.is_empty());
    }

    #[test]
    fn entries_come_out_in_a_stable_order() {
        let mut queue = PendingQueue::default();
        queue.record(PendingEntry::Cleanup(cleanup("!b:x")));
        queue.record(PendingEntry::Cleanup(cleanup("!a:x")));
        queue.record(PendingEntry::RoomIntent(intent(
            "!b:x",
            RoomIntentKind::Decline,
        )));
        queue.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::VerifyAutoAccept,
        )));
        assert_eq!(
            queue
                .cleanups()
                .iter()
                .map(|c| c.cleanup.room_id.as_str())
                .collect::<Vec<_>>(),
            ["!a:x", "!b:x"]
        );
        assert_eq!(
            queue
                .room_intents()
                .iter()
                .map(|i| i.room_id.as_str())
                .collect::<Vec<_>>(),
            ["!a:x", "!b:x"]
        );
    }

    #[test]
    fn merging_keeps_both_sides_without_duplicates() {
        let mut ours = PendingQueue::default();
        ours.record(PendingEntry::Cleanup(cleanup("!a:x")));
        ours.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::End,
        )));
        let mut stored = PendingQueue::default();
        stored.record(PendingEntry::Cleanup(cleanup("!b:x")));
        stored.record(PendingEntry::Cleanup(cleanup("!a:x")));
        stored.record(PendingEntry::RoomIntent(intent(
            "!c:x",
            RoomIntentKind::Cancel,
        )));
        ours.merge(stored);
        assert_eq!(ours.cleanups().len(), 2);
        assert_eq!(ours.room_intents().len(), 2);
        assert_eq!(
            ours.room_intents()[0].intent,
            RoomIntentKind::End,
            "ours wins per room"
        );
    }

    #[test]
    fn the_queue_round_trips_through_json() {
        let mut queue = PendingQueue::default();
        queue.record(PendingEntry::Cleanup(PendingCleanup::new(
            RoomCleanup {
                room_id: "!a:x".into(),
                action: CleanupAction::WithdrawInviteLeaveAndForget,
                other_user_id: "@them:x".into(),
            },
            CleanupPhase::Withdrawn,
        )));
        let mut verify = intent("!b:x", RoomIntentKind::VerifyAutoAccept);
        verify.attempts = 3;
        queue.record(PendingEntry::RoomIntent(verify));
        queue.record(PendingEntry::DmCopy(dm_copy("!c:x", "!d:x")));
        let bytes = serde_json::to_vec(&queue).unwrap();
        let back: PendingQueue = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(back, queue);
        assert_eq!(back.cleanups()[0].phase, CleanupPhase::Withdrawn);
        assert_eq!(back.dm_copies()[0].to_room_id, "!d:x");
        // an intent stored before `attempts` existed still parses, counting from zero
        let stored = r#"{"cleanups":{},"room_intents":{"!b:x":{"room_id":"!b:x","other_user_id":"@them:x","intent":"End"}}}"#;
        let parsed: PendingQueue = serde_json::from_str(stored).unwrap();
        assert_eq!(parsed.room_intents()[0].attempts, 0);
        assert_eq!(parsed.room_intents()[0].phase, CleanupPhase::NotStarted);
        assert_eq!(parsed.room_intents()[0].generation, 0);
        // a clean-up stored before phases existed (plain RoomCleanup JSON)
        // still parses through the flattened wrapper
        let stored = r#"{"cleanups":{"!a:x":{"room_id":"!a:x","action":"LeaveAndForget","other_user_id":"@them:x"}},"room_intents":{}}"#;
        let parsed: PendingQueue = serde_json::from_str(stored).unwrap();
        assert_eq!(
            parsed.cleanups()[0].cleanup.action,
            CleanupAction::LeaveAndForget
        );
        assert_eq!(parsed.cleanups()[0].phase, CleanupPhase::NotStarted);
        assert_eq!(parsed.cleanups()[0].generation, 0);
        // corrupt stored data is not a queue: the caller starts fresh and logs it
        assert!(serde_json::from_slice::<PendingQueue>(b"not json").is_err());
    }

    #[test]
    fn acknowledgements_only_land_for_the_snapshotted_generation() {
        // The race: a retry snapshots an entry, runs (slowly), while a newer
        // tap records a newer entry for the same room. The retry's ack must
        // not remove the newer entry, and its failure record must not
        // overwrite it either.
        let mut queue = PendingQueue::default();
        queue.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::Decline,
        )));
        let snapshotted = queue.room_intent_generation("!a:x");
        assert_eq!(snapshotted, Some(1));
        // a newer tap lands while the snapshotted retry is still running
        queue.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::End,
        )));
        assert_eq!(queue.room_intent_generation("!a:x"), Some(2));
        assert!(
            !queue.ack_room_intent("!a:x", snapshotted),
            "a stale ack must not clear the newer entry"
        );
        assert_eq!(queue.room_intents().len(), 1);
        assert_eq!(queue.room_intents()[0].intent, RoomIntentKind::End);
        let mut stale_phase = intent("!a:x", RoomIntentKind::Decline);
        stale_phase.phase = CleanupPhase::Left;
        assert_eq!(
            queue.record_if_current(PendingEntry::RoomIntent(stale_phase), snapshotted),
            None,
            "a stale failure record must not overwrite the newer entry"
        );
        assert_eq!(queue.room_intents()[0].intent, RoomIntentKind::End);
        assert_eq!(queue.room_intents()[0].phase, CleanupPhase::NotStarted);
        // acking with the current generation lands, exactly once
        assert!(queue.ack_room_intent("!a:x", Some(2)));
        assert!(!queue.ack_room_intent("!a:x", Some(2)));
        assert!(queue.is_empty());
    }

    #[test]
    fn an_acknowledgement_captured_before_any_entry_preserves_a_later_one() {
        // A manual first attempt snapshots "no entry" (`None`), runs under
        // the guard, and a busy caller records a conditional intent in the
        // meantime. The manual attempt's success ack (`None`) must preserve
        // that newer intent; its retry then revalidates and drops it.
        let mut queue = PendingQueue::default();
        assert_eq!(queue.room_intent_generation("!a:x"), None);
        queue.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::Decline,
        )));
        assert!(!queue.ack_room_intent("!a:x", None));
        assert_eq!(queue.room_intents().len(), 1);
        // and recording against a `None` snapshot must not clobber it either
        assert_eq!(
            queue.record_if_current(
                PendingEntry::RoomIntent(intent("!a:x", RoomIntentKind::End)),
                None
            ),
            None
        );
        assert_eq!(queue.room_intents()[0].intent, RoomIntentKind::Decline);
        // against an absent snapshot with nothing recorded since, it lands
        let mut empty = PendingQueue::default();
        assert!(
            empty
                .record_if_current(
                    PendingEntry::RoomIntent(intent("!a:x", RoomIntentKind::End)),
                    None
                )
                .is_some()
        );
        assert_eq!(empty.room_intents()[0].intent, RoomIntentKind::End);
    }

    #[test]
    fn ack_kinds_are_scoped_so_finishing_one_entry_keeps_the_others() {
        // Finishing a clean-up must not clear a room intent recorded for the
        // same room (the old clear-by-room did exactly that), and vice versa.
        let mut queue = PendingQueue::default();
        queue.record(PendingEntry::Cleanup(cleanup("!a:x")));
        queue.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::End,
        )));
        queue.record(PendingEntry::DmCopy(dm_copy("!a:x", "!b:x")));
        assert!(queue.ack_cleanup("!a:x", queue.cleanup_generation("!a:x")));
        assert_eq!(queue.room_intents().len(), 1);
        assert_eq!(queue.dm_copies().len(), 1);
        assert!(queue.ack_dm_copy("!a:x", queue.dm_copy_generation("!a:x")));
        assert_eq!(queue.room_intents().len(), 1);
        assert!(!queue.is_empty());
        assert!(queue.ack_room_intent("!a:x", queue.room_intent_generation("!a:x")));
        assert!(queue.is_empty());
    }

    #[test]
    fn generations_survive_a_merge_and_stay_ahead_of_stored_ones() {
        let mut stored = PendingQueue::default();
        stored.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::End,
        )));
        stored.record(PendingEntry::DmCopy(dm_copy("!b:x", "!c:x")));
        let mut ours = PendingQueue::default();
        ours.merge(stored);
        assert_eq!(ours.room_intent_generation("!a:x"), Some(1));
        assert_eq!(ours.dm_copy_generation("!b:x"), Some(2));
        // the next record must not reuse a stored generation: a stale ack
        // against either stored entry stays stale after the merge
        let next = ours.record(PendingEntry::RoomIntent(intent(
            "!a:x",
            RoomIntentKind::Cancel,
        )));
        assert_eq!(next, 3);
        assert!(!ours.ack_room_intent("!a:x", Some(1)));
        assert!(ours.ack_room_intent("!a:x", Some(3)));
    }

    #[test]
    fn clearing_a_room_also_drops_its_dm_copies() {
        let mut queue = PendingQueue::default();
        queue.record(PendingEntry::DmCopy(dm_copy("!src:x", "!win:x")));
        assert!(!queue.is_empty());
        assert!(!queue.clear_room("!other:x"));
        assert_eq!(queue.dm_copies().len(), 1);
        assert!(
            queue.clear_room("!win:x"),
            "a copy onto a gone winner is moot"
        );
        assert!(queue.is_empty());
        queue.record(PendingEntry::DmCopy(dm_copy("!src:x", "!win:x")));
        assert!(
            queue.clear_room("!src:x"),
            "a gone source takes its copy with it"
        );
        assert!(queue.is_empty());
    }

    #[test]
    fn remaining_action_never_replays_a_completed_phase() {
        use CleanupAction::*;
        use CleanupPhase::*;
        // once left, only the forget remains — whatever the action was
        assert_eq!(
            remaining_action(WithdrawInviteLeaveAndForget, Left),
            Some(ForgetOnly)
        );
        assert_eq!(remaining_action(LeaveAndForget, Left), Some(ForgetOnly));
        assert_eq!(remaining_action(ForgetOnly, Left), Some(ForgetOnly));
        // a decline-only action is complete once left
        assert_eq!(remaining_action(DeclineOnly, Left), None);
        // once withdrawn, the kick is never replayed; leave+forget remains
        assert_eq!(
            remaining_action(WithdrawInviteLeaveAndForget, Withdrawn),
            Some(LeaveAndForget)
        );
        assert_eq!(
            remaining_action(LeaveAndForget, Withdrawn),
            Some(LeaveAndForget)
        );
        assert_eq!(remaining_action(DeclineOnly, Withdrawn), Some(DeclineOnly));
        assert_eq!(remaining_action(ForgetOnly, Withdrawn), Some(ForgetOnly));
        // nothing completed yet: the full action remains
        assert_eq!(
            remaining_action(WithdrawInviteLeaveAndForget, NotStarted),
            Some(WithdrawInviteLeaveAndForget)
        );
        assert_eq!(remaining_action(DeclineOnly, NotStarted), Some(DeclineOnly));
    }

    #[test]
    fn conditional_intents_never_replay_destructively_after_membership_changes() {
        use CleanupAction::*;
        use Membership::*;
        use RoomIntentKind::*;
        // A cancel recorded while outgoing, retried after they accepted:
        // mutual now, so the cancel is dropped — never a kick.
        assert_eq!(
            intent_decision(
                Cancel,
                CleanupPhase::NotStarted,
                RoomClass::Mutual,
                Join,
                true,
                false
            ),
            IntentDecision::NotApplicable
        );
        // A decline recorded while incoming, retried after we accepted
        // elsewhere: mutual now, dropped — never an unfriend.
        assert_eq!(
            intent_decision(
                Decline,
                CleanupPhase::NotStarted,
                RoomClass::Mutual,
                Join,
                true,
                false
            ),
            IntentDecision::NotApplicable
        );
        // Still-outgoing cancel / still-incoming decline act as before.
        assert_eq!(
            intent_decision(
                Cancel,
                CleanupPhase::NotStarted,
                RoomClass::OutgoingPending,
                Join,
                true,
                false
            ),
            IntentDecision::Act(WithdrawInviteLeaveAndForget)
        );
        assert_eq!(
            intent_decision(
                Decline,
                CleanupPhase::NotStarted,
                RoomClass::IncomingPending,
                Invite,
                true,
                false
            ),
            IntentDecision::Act(LeaveAndForget)
        );
        // They declined our outgoing request meanwhile: finishing the
        // recorded cancel is leave+forget, no kick needed or wanted.
        assert_eq!(
            intent_decision(
                Cancel,
                CleanupPhase::NotStarted,
                RoomClass::TheyEnded {
                    they_left_from_join: Some(false)
                },
                Join,
                true,
                false
            ),
            IntentDecision::Act(LeaveAndForget)
        );
        // We left meanwhile (any intent): only the forget remains.
        for kind in [End, Cancel, Decline] {
            assert_eq!(
                intent_decision(
                    kind,
                    CleanupPhase::NotStarted,
                    RoomClass::WeEnded,
                    Leave,
                    true,
                    false
                ),
                IntentDecision::Act(ForgetOnly),
                "{kind:?}"
            );
        }
        // End acts by the room's current class, remove/block semantics:
        assert_eq!(
            intent_decision(
                End,
                CleanupPhase::NotStarted,
                RoomClass::Mutual,
                Join,
                true,
                false
            ),
            IntentDecision::Act(LeaveAndForget)
        );
        assert_eq!(
            intent_decision(
                End,
                CleanupPhase::NotStarted,
                RoomClass::OutgoingPending,
                Join,
                true,
                false
            ),
            IntentDecision::Act(WithdrawInviteLeaveAndForget)
        );
        assert_eq!(
            intent_decision(
                End,
                CleanupPhase::NotStarted,
                RoomClass::IncomingPending,
                Invite,
                true,
                false
            ),
            IntentDecision::Act(LeaveAndForget)
        );
        // A different peer in the room: the intent was for another room.
        assert_eq!(
            intent_decision(
                End,
                CleanupPhase::NotStarted,
                RoomClass::Mutual,
                Join,
                false,
                false
            ),
            IntentDecision::NotApplicable
        );
        // Unknown waits, unless a phase already completed under the guard:
        // withdrawn always finishes leave+forget, never re-kicks.
        assert_eq!(
            intent_decision(
                Cancel,
                CleanupPhase::NotStarted,
                RoomClass::Unknown,
                Join,
                true,
                false
            ),
            IntentDecision::StillUnknown
        );
        assert_eq!(
            intent_decision(
                Cancel,
                CleanupPhase::Withdrawn,
                RoomClass::Unknown,
                Join,
                false,
                false
            ),
            IntentDecision::Act(LeaveAndForget)
        );
        assert_eq!(
            intent_decision(
                Cancel,
                CleanupPhase::Withdrawn,
                RoomClass::Mutual,
                Join,
                true,
                false
            ),
            IntentDecision::Act(LeaveAndForget),
            "the kick already landed under the guard; finishing cannot re-kick"
        );
        // Once left, retrying the forget needs no class or peer at all: the
        // room may be unreadable by now, and forgetting our own copy of that
        // specific room is exactly the recorded intent completing.
        for class in [
            RoomClass::Unknown,
            RoomClass::NotFriendship,
            RoomClass::WeEnded,
            RoomClass::Mutual,
        ] {
            assert_eq!(
                intent_decision(Decline, CleanupPhase::Left, class, Leave, false, false),
                IntentDecision::Act(ForgetOnly),
                "{class:?}"
            );
        }
        // The empty sole-member room from a failed send: only End drops it.
        assert_eq!(
            intent_decision(
                End,
                CleanupPhase::NotStarted,
                RoomClass::NotFriendship,
                Join,
                false,
                true
            ),
            IntentDecision::Act(LeaveAndForget)
        );
        assert_eq!(
            intent_decision(
                Cancel,
                CleanupPhase::NotStarted,
                RoomClass::NotFriendship,
                Join,
                false,
                true
            ),
            IntentDecision::NotApplicable
        );
        // A repurposed room (not a friendship any more): untouched.
        assert_eq!(
            intent_decision(
                End,
                CleanupPhase::NotStarted,
                RoomClass::NotFriendship,
                Join,
                true,
                false
            ),
            IntentDecision::NotApplicable
        );
    }

    #[test]
    fn dm_copies_apply_only_to_a_mutual_room_with_the_recorded_peer() {
        assert!(dm_copy_should_apply(RoomClass::Mutual, true));
        assert!(!dm_copy_should_apply(RoomClass::Mutual, false));
        assert!(!dm_copy_should_apply(RoomClass::OutgoingPending, true));
        assert!(!dm_copy_should_apply(RoomClass::IncomingPending, true));
        assert!(!dm_copy_should_apply(RoomClass::Unknown, true));
        assert!(!dm_copy_should_apply(RoomClass::NotFriendship, true));
    }
}
