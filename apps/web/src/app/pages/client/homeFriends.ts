import type { Friend } from '@mudrix/core';
import { formatUserId } from '@/util/matrix';

/**
 * Home's Friends panel renders a bounded first slice, never the whole list: with hundreds of
 * friends an unbounded render would bury Jump back in, mentions and invites under hundreds of
 * rows (and hundreds of avatar loads). The rest of the list stays reachable two ways — the
 * panel's search runs over everyone, and its footer opens Inbox → Friends in one click.
 */
export const HOME_FRIENDS_SHOWN = 8;

/** The name a friend row shows: their display name, or the local part of their Matrix ID. */
export function homeFriendName(friend: Friend): string {
  return friend.displayName ?? formatUserId(friend.userId);
}

/** Accepted (mutual) friendships only — never incoming or outgoing requests — sorted by name. */
export function sortedAcceptedFriends(friends: readonly Friend[], language: string): Friend[] {
  return friends
    .filter((friend) => friend.status === 'friend')
    .sort((a, b) => {
      const byName = homeFriendName(a).localeCompare(homeFriendName(b), language);
      // Codepoint order for the tiebreak, so equal names sort the same on every ICU.
      if (byName !== 0) return byName;
      return a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0;
    });
}

/** Whether the panel's search box is worth showing: only once the bounded slice hides someone. */
export function shouldShowFriendSearch(acceptedCount: number): boolean {
  return acceptedCount > HOME_FRIENDS_SHOWN;
}

export interface HomeFriendsView {
  /** The bounded rows Home renders now (avatars load only for these). */
  shown: Friend[];
  /** How many accepted friends the current query matches, rendered or not. */
  matchCount: number;
  /** True when matches exist beyond the slice; the panel's Inbox shortcut is the way to them. */
  truncated: boolean;
}

/**
 * One panel view: `query` filters every accepted friend by name or Matrix ID (case-insensitive),
 * then the result is sliced to `HOME_FRIENDS_SHOWN`. An empty query is the plain first slice.
 */
export function homeFriendsView(accepted: readonly Friend[], query: string): HomeFriendsView {
  const q = query.trim().toLowerCase();
  const matches =
    q === ''
      ? accepted
      : accepted.filter(
          (friend) =>
            homeFriendName(friend).toLowerCase().includes(q) ||
            friend.userId.toLowerCase().includes(q)
        );
  return {
    shown: matches.slice(0, HOME_FRIENDS_SHOWN),
    matchCount: matches.length,
    truncated: matches.length > HOME_FRIENDS_SHOWN,
  };
}
