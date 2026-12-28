import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Friend } from '@mudrix/core';
import {
  friendRequestArrivals,
  friendRequestSwitchOpen,
  incomingUserIds,
  mergePendingInvites,
  requestsDeclinedOnClose,
  valueForClient,
} from '../src/app/features/inbox/friendRequests.ts';
import type { Invite } from '../src/app/features/inbox/useInvites.ts';
import { createActionGuard } from '../src/app/features/inbox/actionGuard.ts';

const friend = (userId: string, fields: Partial<Friend> = {}): Friend =>
  ({
    userId,
    displayName: null,
    avatarUrl: null,
    status: 'incoming',
    crossed: false,
    roomId: `!room-${userId}`,
    dmRoomId: null,
    since: null,
    ...fields,
  }) as Friend;

const invite = (roomId: string, ts: number | null): Invite =>
  ({
    roomId,
    name: roomId,
    avatarMxc: null,
    kind: 'room',
    inviterUserId: '@someone:example.org',
    inviterDisplayName: null,
    ts,
  }) as Invite;

test('the first friends list is a baseline, never a notification replay', () => {
  const waiting = [friend('@a:example.org'), friend('@b:example.org')];
  assert.deepEqual(friendRequestArrivals(null, waiting, true), []);
});

test('only requests that arrive after the baseline notify, once each', () => {
  const baseline = incomingUserIds([friend('@a:example.org')]);
  const list = [
    friend('@a:example.org'),
    friend('@b:example.org'),
    friend('@c:example.org', { status: 'friend' }),
    friend('@d:example.org', { status: 'outgoing' }),
  ];
  assert.deepEqual(
    friendRequestArrivals(baseline, list, true).map((f) => f.userId),
    ['@b:example.org']
  );
  // The same list again: nothing new.
  assert.deepEqual(friendRequestArrivals(incomingUserIds(list), list, true), []);
});

test('a request that disappears and reappears notifies again; duplicates in one list do not', () => {
  const gone = incomingUserIds([]);
  const back = [friend('@a:example.org'), friend('@a:example.org')];
  assert.deepEqual(
    friendRequestArrivals(gone, back, true).map((f) => f.userId),
    ['@a:example.org']
  );
});

test('nothing notifies while friend requests are effectively closed', () => {
  const baseline = incomingUserIds([]);
  const list = [friend('@a:example.org')];
  assert.deepEqual(friendRequestArrivals(baseline, list, false), []);
  // Closed includes "not answered yet" (null at the call site maps to not-true here).
  assert.deepEqual(friendRequestArrivals(null, list, false), []);
});

test('the switch is on unless its account data explicitly says false', () => {
  assert.equal(friendRequestSwitchOpen(null), true);
  assert.equal(friendRequestSwitchOpen(undefined), true);
  assert.equal(friendRequestSwitchOpen({}), true);
  assert.equal(friendRequestSwitchOpen({ open: true }), true);
  assert.equal(friendRequestSwitchOpen({ open: false }), false);
  // A malformed (non-boolean) value is not a no, matching the core's switch rule.
  assert.equal(friendRequestSwitchOpen({ open: 'false' }), true);
});

test('a client snapshot only ever reads back for the client it was taken from', () => {
  const accountA = { userId: '@a:example.org' };
  const accountB = { userId: '@b:example.org' };
  const snapshot = { client: accountA, value: ['@friend:example.org'] };
  // The owning account reads its value...
  assert.deepEqual(valueForClient(snapshot, accountA), ['@friend:example.org']);
  // ...but the first render for another account must not expose it, however similar the
  // objects look; likewise there is nothing to show with no client or no snapshot yet.
  assert.equal(valueForClient(snapshot, accountB), null);
  assert.equal(valueForClient(snapshot, null), null);
  assert.equal(valueForClient(snapshot, undefined), null);
  assert.equal(valueForClient(null, accountA), null);
});

test('closing friend requests declines plain incoming requests, never crossed ones', () => {
  const friends = [
    // Plain incoming: the core declines it unseen when requests close.
    friend('@plain:example.org'),
    // Crossed (both sides asked; incoming room is the representative): their request is
    // their yes to ours, so the core keeps it and it must not inflate the warning.
    friend('@crossed-incoming:example.org', { crossed: true }),
    // Crossed the other way round (our outgoing room is the representative): the incoming
    // side is likewise kept, and nothing incoming is being declined for this person.
    friend('@crossed-outgoing:example.org', { status: 'outgoing', crossed: true }),
    // Already friends (any pending duplicates are clean-up, not a waiting request), and a
    // request we sent: closing declines neither.
    friend('@already-friend:example.org', { status: 'friend', crossed: true }),
    friend('@sent:example.org', { status: 'outgoing' }),
  ];
  assert.equal(requestsDeclinedOnClose(friends), 1);
  assert.equal(requestsDeclinedOnClose([]), 0);
});

test('pending invites merge newest-first by known timestamps, unknown times last, capped together', () => {
  const friends = [
    friend('@old-friend:example.org', { since: 100 }),
    friend('@timeless:example.org', { since: null }),
  ];
  const invites = [
    invite('!new-room', 300),
    invite('!mid-room', 200),
    invite('!timeless-room', null),
  ];
  const merged = mergePendingInvites(friends, invites);
  assert.deepEqual(
    merged.map((row) => row.ts),
    [300, 200, 100, null, null]
  );
  assert.deepEqual(
    merged
      .slice(0, 3)
      .map((row) => (row.kind === 'friend' ? row.friend.userId : row.invite.roomId)),
    ['!new-room', '!mid-room', '@old-friend:example.org']
  );
  // A limit larger than the list, and zero, behave.
  assert.equal(mergePendingInvites(friends, invites, 99).length, 5);
  assert.deepEqual(mergePendingInvites(friends, invites, 0), []);
});

test('three newer room invites do not hide an older friend request under the Home cap', () => {
  const friends = [friend('@older-friend:example.org', { since: 100 })];
  const invites = [invite('!newest', 400), invite('!newer', 300), invite('!new', 200)];
  const merged = mergePendingInvites(friends, invites, 3);
  assert.deepEqual(
    merged.map((row) => (row.kind === 'friend' ? row.friend.userId : row.invite.roomId)),
    ['!newest', '!newer', '@older-friend:example.org']
  );
});

test('unknown-time rows keep their relative order and are never given a fake timestamp', () => {
  const friends = [friend('@first:example.org'), friend('@second:example.org')];
  const merged = mergePendingInvites(friends, [invite('!dated', 10)]);
  assert.deepEqual(
    merged.map((row) => row.kind),
    ['invite', 'friend', 'friend']
  );
  assert.deepEqual(
    merged.map((row) => row.ts),
    [10, null, null]
  );
});

test('the action guard claims synchronously and only its owner releases it', () => {
  const guard = createActionGuard();
  assert.equal(guard.current, null);
  assert.equal(guard.begin('@a:example.org'), true);
  // A second action in the same tick — any user — cannot start.
  assert.equal(guard.begin('@b:example.org'), false);
  assert.equal(guard.begin('@a:example.org'), false);
  // Another action's end does not release it.
  guard.end('@b:example.org');
  assert.equal(guard.current, '@a:example.org');
  guard.end('@a:example.org');
  assert.equal(guard.current, null);
  assert.equal(guard.begin('@b:example.org'), true);
});
