import type { Friend } from '@mudrix/core';
import { formatUserId } from '@/util/matrix';

/** How many friends Home shows; everyone is on the Friends page. */
export const HOME_FRIENDS_SHOWN = 6;

/** The name a friend row shows: their display name, or the local part of their Matrix ID. */
export function friendName(friend: Friend): string {
  return friend.displayName ?? formatUserId(friend.userId);
}

export function compareFriends(language: string) {
  return (a: Friend, b: Friend): number => {
    const byName = friendName(a).localeCompare(friendName(b), language);
    // Codepoint order for the tiebreak, so equal names sort the same on every ICU.
    if (byName !== 0) return byName;
    return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
  };
}

/** Accepted (mutual) friendships only, never incoming or outgoing requests, sorted by name. */
export function sortedAcceptedFriends(friends: readonly Friend[], language: string): Friend[] {
  return friends.filter((friend) => friend.status === 'friend').sort(compareFriends(language));
}

/** The friends whose name or Matrix ID contains the query, in the order given. */
export function filterFriends(friends: readonly Friend[], query: string): Friend[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [...friends];
  return friends.filter(
    (friend) =>
      friendName(friend).toLowerCase().includes(q) || friend.userId.toLowerCase().includes(q)
  );
}

/** Around right now: online or idle. Unknown presence counts as not around. */
export function isAround(presence: string | undefined): boolean {
  return presence === 'online' || presence === 'unavailable';
}

/**
 * The few friends worth a place on Home: people who are around first, then whoever we talked to
 * last, then the order given. Without presence data it is simply the most recent chats.
 */
export function pickHomeFriends(
  accepted: readonly Friend[],
  presence: Readonly<Record<string, string | undefined>>,
  lastTalked: ReadonlyMap<string, number>,
  limit = HOME_FRIENDS_SHOWN
): Friend[] {
  return accepted
    .map((friend, index) => ({ friend, index }))
    .sort(
      (a, b) =>
        Number(isAround(presence[b.friend.userId])) - Number(isAround(presence[a.friend.userId])) ||
        (lastTalked.get(b.friend.userId) ?? 0) - (lastTalked.get(a.friend.userId) ?? 0) ||
        a.index - b.index
    )
    .slice(0, limit)
    .map(({ friend }) => friend);
}
