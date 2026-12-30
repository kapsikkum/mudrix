import type { Friend } from '@mudrix/core';

/**
 * How long a direct link to an unlisted room may wait for the core's room→peer lookup. The
 * lookup reads targeted local state (plus at most one deduped member fetch for an unsynced
 * friendship-claiming room) and normally answers at once; the bound exists so an error, a
 * hang, or a slow crossed-request scan can never leave the page blank indefinitely (see
 * `RoomPage`). On expiry the lookup has *failed*, not settled-none: the caller marks it
 * (`peerLookupFailed`) and the decision is `unresolved` — a bounded terminal screen, never
 * the timeline of a room that may yet be a hidden friendship, and never an indefinite wait
 * for ordinary rooms either (their lookup answers none at once, far inside the bound).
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
 *    lookup is still pending or has failed, only once the list has loaded, and only for
 *    `friend`/`outgoing` rows: a fast path for a joined room the lookup reads from
 *    not-yet-synced local state. An `incoming` match is never honored here — it always waits
 *    for the core lookup, which is the sole authority on whether a closed or ignored
 *    request may be revealed (the list that named it may predate the switch closing).
 *
 * A failed lookup (timeout or error, marked via `peerLookupFailed`) is not a settled-none:
 * the room may still be a hidden friendship the core simply did not answer for, so the
 * decision is `unresolved` and the caller shows its preview/not-joined screen instead of
 * the room's timeline. The fast path above may still redirect on failure — the list is
 * core-published with the same ignore/closed suppression as the lookup itself.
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
  | { kind: 'wait' }
  /** The lookup failed (timeout/error): the room may be a hidden friendship, so the caller
   * shows a terminal preview/not-joined screen — never its timeline, never an endless wait. */
  | { kind: 'unresolved' };

export interface FriendshipLinkInput {
  /** The decoded room id from the route, or null when there is none. */
  roomId: string | null;
  /** Whether the room is in the listed rooms (joined or invited) the app navigates to normally. */
  roomListed: boolean;
  /**
   * The core lookup for this exact room: `undefined` while pending, the peer's user id when
   * it resolves one, or `null` when settled with none (ordinary, unknown, or suppressed —
   * the core's definitive answers). A timeout or error is reported via `peerLookupFailed`
   * with `peerUserId: null`, never as a plain settled-none.
   */
  peerUserId?: string | null;
  /**
   * True when the lookup failed (timed out or errored) rather than answering: the room's
   * kind is unknown, so navigation must not fall through to its timeline. Only ever true
   * alongside a settled `peerUserId: null` from the caller.
   */
  peerLookupFailed?: boolean;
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
  const { roomId, roomListed, peerUserId, peerLookupFailed, friendsLoaded, friends, ownUserId } =
    input;
  if (!roomId) return { kind: 'ordinary' };
  // A listed room is an ordinary room, full stop: validated friendship rooms are hidden from
  // the list, so a room the core left listed (unvalidated yet, rejected, a third member, an
  // ordinary invite) keeps its normal navigation and is never hijacked. If a room validates
  // later it drops out of the list and this decision flips on the next render.
  if (roomListed) return { kind: 'ordinary' };
  const peer = revealable(peerUserId, ownUserId);
  if (peer) return { kind: 'friendship', userId: peer };
  // Fast path: the loaded friends list may already name this room as the representative of
  // a mutual friendship or a request we sent. Honored while the lookup is still pending —
  // waiting also keeps the room page from flashing a timeline or a not-joined screen for a
  // room that may yet redirect — and when the lookup has failed, where it is the only
  // remaining signal. Before the list has loaded, its initial empty state means "unknown",
  // not "no friendship" (the same rule `useFriendsState.loaded` exists for), so no match is
  // honored yet. An `incoming` match is never honored: only the core lookup may reveal a
  // requester (see the module doc).
  const lookupPending = peerUserId === undefined;
  if (friendsLoaded && (lookupPending || peerLookupFailed)) {
    const friend = friends.find((entry) => entry.roomId === roomId);
    if (friend && friend.status !== 'incoming') {
      const fastPeer = revealable(friend.userId, ownUserId);
      if (fastPeer) return { kind: 'friendship', userId: fastPeer };
    }
  }
  // Failed lookup: unknown kind. Never fall through to the timeline (the room may be a
  // hidden friendship), and never wait again (the caller already waited out its bound) —
  // the caller renders a terminal preview/not-joined screen for `unresolved`.
  if (peerLookupFailed) return { kind: 'unresolved' };
  // The lookup settled definitively (peer handled above; none = ordinary, unknown or
  // suppressed): it is authoritative for this navigation, so ordinary fallthrough proceeds
  // instead of waiting (or flipping) later.
  if (!lookupPending) return { kind: 'ordinary' };
  return { kind: 'wait' };
}

/** The once-per-navigation key for a friendship redirect: same room and person, one redirect. */
export function friendshipRedirectKey(roomId: string, userId: string): string {
  return `${roomId}\0${userId}`;
}

/**
 * Names the friends-list row that points at this room, or null while the list is still
 * loading or has none. Any status counts: only the core may decide what an `incoming` row
 * reveals, so a match merely tells the caller the core is worth asking again.
 */
export function friendshipListMatchKey(
  roomId: string | null,
  friendsLoaded: boolean,
  friends: readonly Pick<Friend, 'roomId' | 'userId' | 'status'>[]
): string | null {
  if (!roomId || !friendsLoaded) return null;
  const friend = friends.find((entry) => entry.roomId === roomId);
  return friend ? `${friend.userId}\0${friend.status}` : null;
}

/**
 * Whether a settled-none lookup predates the list match now present. A room can reach the
 * core's local state after the first lookup answered none (the room was missing then), so
 * a match that was not there when that lookup started asks for a fresh answer. Each new
 * match key is looked up once, so a lookup that stays none cannot loop. A failed lookup
 * is left to the fast path.
 */
export function friendshipLookupStale(
  lookup: { peerUserId: string | null; failed: boolean; matchKey: string | null },
  currentMatchKey: string | null
): boolean {
  return (
    !lookup.failed &&
    lookup.peerUserId === null &&
    currentMatchKey !== null &&
    currentMatchKey !== lookup.matchKey
  );
}
