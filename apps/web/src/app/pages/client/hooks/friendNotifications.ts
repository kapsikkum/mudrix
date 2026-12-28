import type { Friend, FriendStatus } from '@mudrix/core';

/**
 * A running-app friend notification: a new incoming request, or our sent request being accepted.
 */
export type FriendNotification =
  { kind: 'friendRequest'; friend: Friend } | { kind: 'friendAccepted'; friend: Friend };

/**
 * Per-account diff state for `friendNotifications`: the last *consumed* status per person.
 * `null` means no list has been seen yet, so the first list only sets the baseline and never
 * replays notifications for requests that were already waiting. One tracker per client/account:
 * a new account must start from a fresh baseline, never from the previous account's people.
 */
export interface FriendNotificationTracker {
  baseline: Map<string, FriendStatus> | null;
}

export function createFriendNotificationTracker(): FriendNotificationTracker {
  return { baseline: null };
}

/**
 * Which friend notifications a newly arrived friends list should raise, consuming the
 * transitions it reports so the same list (or an unchanged re-emission) never notifies twice.
 *
 * - Incoming arrival (status becomes `incoming`): notifies only while requests are effectively
 *   open (`requestsOpen === true`). While effectively closed it is consumed silently — those
 *   requests are declined unseen, and consuming stops a later reopening from replaying them.
 *   While the effective state is still unknown (`requestsOpen === null`) the arrival is *not*
 *   consumed: it stays out of the baseline, so the call that learns the real state (the caller
 *   re-runs with the same list) either notifies it then or consumes it silently if closed.
 * - Accepted (our `outgoing` becomes `friend`): notifies regardless of the requests-open
 *   state — a request we already sent stays valid while requests are closed, and its
 *   acceptance is the one friend event only a running app can show (a join matches no push
 *   rule). Direct `incoming -> friend` (accepted by us, here or on another device) and
 *   first-seen `friend` entries stay silent.
 * - Crossed requests (`outgoing -> incoming`: they answered ours by sending theirs, which the
 *   core accepts automatically when their room wins) never notify as a fresh request, and the
 *   baseline keeps `outgoing`, so the automatic acceptance reads as the single
 *   outgoing -> friend event above instead of a request followed by an acceptance.
 * - Ignored people never notify either way; their transitions are still consumed, so
 *   unignoring later cannot replay a friendship that ignoring already ended.
 * - A person who disappears from the list is dropped from the baseline: a later reappearance
 *   (a genuinely new request, e.g. re-friending) notifies again.
 */
export function friendNotifications(
  tracker: FriendNotificationTracker,
  friends: readonly Friend[],
  requestsOpen: boolean | null,
  ignoredUserIds: ReadonlySet<string> = new Set()
): FriendNotification[] {
  // The core resolves one entry per person; first wins defensively so a duplicated entry in
  // a single list cannot notify twice for the same transition.
  const current = new Map<string, Friend>();
  for (const friend of friends) {
    if (!current.has(friend.userId)) current.set(friend.userId, friend);
  }

  if (tracker.baseline === null) {
    tracker.baseline = new Map(
      [...current].map(([userId, friend]): [string, FriendStatus] => [userId, friend.status])
    );
    return [];
  }

  const previous = tracker.baseline;
  const next = new Map<string, FriendStatus>();
  const notifications: FriendNotification[] = [];

  for (const [userId, friend] of current) {
    const before = previous.get(userId);
    const ignored = ignoredUserIds.has(userId);

    if (friend.status === 'incoming' && before === 'outgoing') {
      // Crossed request: keep `outgoing` (see above) so the auto-accept that follows is the
      // one accepted notification, and no request notification fires for their yes.
      next.set(userId, 'outgoing');
      continue;
    }

    if (friend.status === 'incoming' && before !== 'incoming') {
      if (ignored || requestsOpen === false) {
        next.set(userId, 'incoming');
      } else if (requestsOpen === true) {
        next.set(userId, 'incoming');
        notifications.push({ kind: 'friendRequest', friend });
      }
      // Otherwise the effective state is unknown (`null`): leave the arrival unconsumed
      // (out of `next`) until it is known; the caller re-runs this diff with the same list.
      continue;
    }

    next.set(userId, friend.status);
    if (friend.status === 'friend' && before === 'outgoing' && !ignored) {
      notifications.push({ kind: 'friendAccepted', friend });
    }
  }

  tracker.baseline = next;
  return notifications;
}
