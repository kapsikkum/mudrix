import { useEffect, useState } from 'react';
import type { Friend, MudrixClient } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { valueForClient, type ClientSnapshot } from './friendRequests';

export type { Friend };

/**
 * Everyone in a friendship with us — friends, incoming and outgoing requests — live from the
 * core. Friendship room ids in these entries are never timeline targets: actions go by user,
 * and a DM opens through `startDm` (or the entry's `dmRoomId` hint).
 */
export function useFriends(client?: MudrixClient | null): Friend[] {
  return useFriendsState(client).friends;
}

export interface FriendsState {
  friends: Friend[];
  /**
   * True once the core's first full list for the current client has arrived. Until then
   * `friends` is empty because nothing is known yet, not because there are no friendships:
   * actions that would read differently for a friend, an incoming request or a stranger
   * (profile Add Friend, the privacy warning count) must wait for this instead of treating
   * the initial empty list as the truth.
   */
  loaded: boolean;
}

/** Shared unloaded state: identity-stable, so an empty list never looks like a fresh one. */
const EMPTY_FRIENDS_STATE: FriendsState = { friends: [], loaded: false };

export function useFriendsState(client?: MudrixClient | null): FriendsState {
  const mx = client !== undefined ? client : getMatrixClientOrNull();
  // Tagged with the client it came from and read back through `valueForClient`: on the first
  // render after an account switch the tag no longer matches, so the previous account's
  // friends are never shown as this one's — no effect-time clearing needed. A completion
  // from a subscription already cancelled by a switch is dropped by `active` as well.
  const [snapshot, setSnapshot] = useState<ClientSnapshot<FriendsState> | null>(null);

  useEffect(() => {
    if (!mx) return;
    let active = true;
    const subscription = mx.watchFriends((friends) => {
      if (active) setSnapshot({ client: mx, value: { friends, loaded: true } });
    });
    return () => {
      active = false;
      subscription.cancel();
    };
  }, [mx]);

  return valueForClient(snapshot, mx) ?? EMPTY_FRIENDS_STATE;
}

/**
 * Whether this account currently takes friend requests (its switch and "Block all invites"
 * combined), live from the core. Null until the core has answered.
 */
export function useFriendRequestsOpen(client?: MudrixClient | null): boolean | null {
  const mx = client !== undefined ? client : getMatrixClientOrNull();
  const [snapshot, setSnapshot] = useState<ClientSnapshot<boolean> | null>(null);

  useEffect(() => {
    if (!mx) return;
    let active = true;
    const subscription = mx.watchFriendRequestsOpen((open) => {
      if (active) setSnapshot({ client: mx, value: open });
    });
    return () => {
      active = false;
      subscription.cancel();
    };
  }, [mx]);

  return valueForClient(snapshot, mx);
}

export function incomingFriendRequests(friends: readonly Friend[]): Friend[] {
  return friends.filter((friend) => friend.status === 'incoming');
}

export function friendList(friends: readonly Friend[]): Friend[] {
  return friends.filter((friend) => friend.status === 'friend');
}

export function outgoingFriendRequests(friends: readonly Friend[]): Friend[] {
  return friends.filter((friend) => friend.status === 'outgoing');
}

export function friendForUser(
  friends: readonly Friend[],
  userId: string | null | undefined
): Friend | undefined {
  if (!userId) return undefined;
  return friends.find((friend) => friend.userId === userId);
}
