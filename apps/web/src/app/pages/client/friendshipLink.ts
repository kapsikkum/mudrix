import type { Friend } from '@mudrix/core';

/**
 * How long a direct link to an unlisted room may wait for the core's room→peer lookup before
 * it is treated as an ordinary room. The lookup reads targeted local state and normally
 * answers at once; the bound exists so an error, a hang, or a slow crossed-request scan can
 * never leave the page blank indefinitely (see `RoomPage`). On expiry the lookup counts as
 * settled-none and ordinary navigation proceeds.
 */
export const FRIENDSHIP_LINK_LOOKUP_TIMEOUT_MS = 5000;

/**
 * What a direct `/r/<id>` or `/dm/<id>` navigation should do about a friendship room. Both
 * prefixes render the same room page, so the decision is the same for `/r/` and `/dm/`.
 *
 * Two positive signals, in order:
 *
 * 1. The core's per-room lookup (`peerUserId`, below): `friendshipPeerForRoom` resolves any
 *    hidden friendship room — duplicates included, not just the friends-list representative —
 *    and applies the privacy rules in the core (a request suppressed while requests are
 *    closed, or from an ignored user, resolves to null here, indistinguishable from an
 *    ordinary room).
 * 2. The friends list (`watchFriends`) representative match, honored only while the per-room
 *    lookup is still pending, only once the list has loaded, and only for `friend`/`outgoing`
 *    rows: a fast path for a joined room the lookup reads from not-yet-synced local state.
 *    An `incoming` match is never honored here — it always waits for the core lookup, which
 *    is the sole authority on whether a closed or ignored request may be revealed (the list
 *    that named it may predate the switch closing).
 *
 * An actual DM id never matches either signal: the lookup compares the friendship room and
 * the list match compares `roomId`, never `friend`'s `dmRoomId` hint.
 */
export type FriendshipLinkDecision =
  /** A hidden friendship room: the caller replaces the navigation and opens this profile. */
  | { kind: 'friendship'; userId: string }
  /** An ordinary room (listed, settled-none, or no room): navigate as today. */
  | { kind: 'ordinary' }
  /** The per-room lookup is still pending (bounded by the caller): render nothing yet. */
  | { kind: 'wait' };

export interface FriendshipLinkInput {
  /** The decoded room id from the route, or null when there is none. */
  roomId: string | null;
  /** Whether the room is in the listed rooms (joined or invited) the app navigates to normally. */
  roomListed: boolean;
  /**
   * The core lookup for this exact room: `undefined` while pending, the peer's user id when
   * it resolves one, or `null` when settled with none (ordinary, unknown, suppressed, error,
   * or timed out — the caller settles null in those cases, so waiting is always bounded).
   */
  peerUserId?: string | null;
  /** True once the core's first full friends list has arrived for this client. */
  friendsLoaded: boolean;
  friends: readonly Pick<Friend, 'roomId' | 'userId' | 'status'>[];
  /** Our own user id, so our own id can never be mistaken for the counterparty. */
  ownUserId?: string | null;
}

function revealable(userId: string | null | undefined, ownUserId: string | null | undefined) {
  return userId && userId !== ownUserId ? userId : null;
}

export function friendshipLinkDecision(input: FriendshipLinkInput): FriendshipLinkDecision {
  const { roomId, roomListed, peerUserId, friendsLoaded, friends, ownUserId } = input;
  if (!roomId) return { kind: 'ordinary' };
  // A listed room is an ordinary room, full stop: validated friendship rooms are hidden from
  // the list, so a room the core left listed (unvalidated yet, rejected, a third member, an
  // ordinary invite) keeps its normal navigation and is never hijacked. If a room validates
  // later it drops out of the list and this decision flips on the next render.
  if (roomListed) return { kind: 'ordinary' };
  const peer = revealable(peerUserId, ownUserId);
  if (peer) return { kind: 'friendship', userId: peer };
  // The lookup settled — peer, none, error or timeout: it is authoritative for this
  // navigation, so ordinary fallthrough proceeds instead of waiting (or flipping) later.
  if (peerUserId !== undefined) return { kind: 'ordinary' };
  // Lookup pending: the loaded friends list may already name this room as the representative
  // of a mutual friendship or a request we sent. Before it has loaded, its initial empty list
  // means "unknown", not "no friendship" (the same rule `useFriendsState.loaded` exists for),
  // and waiting here also keeps the room page from flashing a timeline or a not-joined screen
  // for a room that may yet redirect. The caller bounds this wait with the lookup timeout.
  if (friendsLoaded) {
    const friend = friends.find((entry) => entry.roomId === roomId);
    if (friend && friend.status !== 'incoming') {
      const fastPeer = revealable(friend.userId, ownUserId);
      if (fastPeer) return { kind: 'friendship', userId: fastPeer };
    }
  }
  return { kind: 'wait' };
}

/** The once-per-navigation key for a friendship redirect: same room and person, one redirect. */
export function friendshipRedirectKey(roomId: string, userId: string): string {
  return `${roomId}\0${userId}`;
}
