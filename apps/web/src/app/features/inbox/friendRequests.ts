import type { Friend } from '@mudrix/core';
import type { Invite } from './useInvites';

/** The private account-data event holding the friend-requests switch (`content.open`). */
export const FRIEND_REQUESTS_ACCOUNT_DATA_TYPE = 'io.github.kapsikkum.mudrix.friend_requests';

/**
 * The switch itself, from its account data: on unless it explicitly says `{"open": false}`.
 * Missing content, a missing key, or a non-boolean value all count as on — the same rule the
 * core applies (`switch_open`), so the settings toggle shows the underlying switch even while
 * "Block all invites" makes the *effective* state closed.
 */
export function friendRequestSwitchOpen(content: { open?: unknown } | null | undefined): boolean {
  return content?.open !== false;
}

/**
 * A value read from one client, tagged with that client. Account switches replace the client
 * object, so a snapshot from the previous account can be recognized — and dropped — in the
 * very render that first sees the new client, instead of after an effect gets round to
 * clearing it. Hooks that subscribe per client store their latest value in this shape and
 * read it back through `valueForClient`.
 */
export interface ClientSnapshot<T> {
  client: object;
  value: T;
}

/** The snapshot's value when it was read from `client`; null for any other client (or none). */
export function valueForClient<T>(
  snapshot: ClientSnapshot<T> | null,
  client: object | null | undefined
): T | null {
  return snapshot !== null && client != null && snapshot.client === client ? snapshot.value : null;
}

/**
 * How many waiting incoming requests closing friend requests — the switch off, or "Block all
 * invites" on — would decline unseen, one per person (the core emits one row per person).
 * The core declines every incoming request except a crossed one (`crossed` in the core:
 * both sides have asked, so theirs is their yes and stays valid, auto-accept included);
 * counting every incoming row would warn about requests that survive the toggle. Requests
 * shown for a person already a friend, or only outgoing from us, are never declined here.
 */
export function requestsDeclinedOnClose(friends: readonly Friend[]): number {
  let count = 0;
  for (const friend of friends) {
    if (friend.status === 'incoming' && !friend.crossed) count += 1;
  }
  return count;
}

/** The user ids with a live incoming friend request, one entry per person, in list order. */
export function incomingUserIds(friends: readonly Friend[]): Set<string> {
  const ids = new Set<string>();
  for (const friend of friends) {
    if (friend.status === 'incoming') ids.add(friend.userId);
  }
  return ids;
}

/**
 * Which incoming requests in `friends` are new since `previous` — the ones a running app
 * should banner/sound for. The first list after subscribing (`previous === null`) is the
 * baseline and never replays: requests that were already waiting stay silent, exactly like
 * the room-invite diff in `useClientNotifications`. A request that disappears and later
 * reappears is new again.
 *
 * Nothing is reported while requests are effectively closed (`requestsOpen` not `true`):
 * incoming requests are then declined unseen, and a notification would contradict that —
 * the caller still advances its baseline, so nothing replays when requests reopen.
 */
export function friendRequestArrivals(
  previous: ReadonlySet<string> | null,
  friends: readonly Friend[],
  requestsOpen: boolean
): Friend[] {
  if (!previous || !requestsOpen) return [];
  const arrivals: Friend[] = [];
  const seen = new Set<string>();
  for (const friend of friends) {
    if (friend.status !== 'incoming' || previous.has(friend.userId) || seen.has(friend.userId)) {
      continue;
    }
    seen.add(friend.userId);
    arrivals.push(friend);
  }
  return arrivals;
}

export type PendingInviteRow =
  | { kind: 'friend'; friend: Friend; ts: number | null }
  | { kind: 'invite'; invite: Invite; ts: number | null };

/**
 * Friend requests and room/space/DM invites as one newest-first list for Home, capped at
 * `limit` when given. Timestamps are only used when known: an incoming friend request's
 * `since` is null until its create event is readable (the core says so), and inventing one
 * would misorder the list — unknown-time rows keep their relative order after every
 * timestamped row instead of crowding dated invites out of the capped list.
 *
 * When a cap leaves room for both kinds, one slot is reserved for each non-empty kind (its
 * first row in the ordered list) before the remaining slots are filled by time, so newer
 * rows of one kind cannot hide every row of the other. The result stays in the ordered
 * (newest-first, unknown times last) order.
 */
export function mergePendingInvites(
  friends: readonly Friend[],
  invites: readonly Invite[],
  limit?: number
): PendingInviteRow[] {
  const rows: PendingInviteRow[] = [
    ...friends.map((friend): PendingInviteRow => ({
      kind: 'friend',
      friend,
      ts: friend.since ?? null,
    })),
    ...invites.map((invite): PendingInviteRow => ({
      kind: 'invite',
      invite,
      ts: invite.ts ?? null,
    })),
  ];
  const ordered = rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const aTs = a.row.ts ?? Number.NEGATIVE_INFINITY;
      const bTs = b.row.ts ?? Number.NEGATIVE_INFINITY;
      return bTs - aTs || a.index - b.index;
    })
    .map(({ row }) => row);
  if (limit === undefined) return ordered;
  const cap = Math.max(0, limit);
  if (cap === 0 || cap >= ordered.length) return ordered.slice(0, cap);
  const kinds = new Set(ordered.map((row) => row.kind));
  // A cap too small to hold one row per kind cannot reserve a slot for each; keep newest.
  if (kinds.size < 2 || cap < kinds.size) return ordered.slice(0, cap);
  const selected = new Set<PendingInviteRow>();
  for (const kind of kinds) {
    const head = ordered.find((row) => row.kind === kind);
    if (head) selected.add(head);
  }
  for (const row of ordered) {
    if (selected.size >= cap) break;
    selected.add(row);
  }
  return ordered.filter((row) => selected.has(row));
}
