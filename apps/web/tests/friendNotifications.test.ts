import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Friend } from '@mudrix/core';
import {
  createFriendNotificationTracker,
  friendNotifications,
  type FriendNotification,
  type FriendNotificationTracker,
} from '../src/app/pages/client/hooks/friendNotifications.ts';

const friend = (userId: string, status: Friend['status'] = 'incoming'): Friend =>
  ({
    userId,
    displayName: null,
    avatarUrl: null,
    status,
    roomId: `!room-${userId}`,
    dmRoomId: null,
    since: null,
  }) as Friend;

const kinds = (events: FriendNotification[]): string[] =>
  events.map((event) => `${event.kind}:${event.friend.userId}`);

/** A tracker whose baseline is `baseline` (fed once, open, as a first list would be). */
const seeded = (baseline: Friend[]): FriendNotificationTracker => {
  const tracker = createFriendNotificationTracker();
  assert.deepEqual(friendNotifications(tracker, baseline, true), []);
  return tracker;
};

test('the first list per tracker is a baseline, never a replay', () => {
  const tracker = createFriendNotificationTracker();
  const waiting = [
    friend('@a:example.org', 'incoming'),
    friend('@b:example.org', 'outgoing'),
    friend('@c:example.org', 'friend'),
  ];
  assert.deepEqual(friendNotifications(tracker, waiting, true), []);
  // A fresh tracker (a new account/client) baselines the same waiting people silently too.
  const other = createFriendNotificationTracker();
  assert.deepEqual(friendNotifications(other, waiting, true), []);
});

test('a new incoming request notifies once; the same list again does not notify twice', () => {
  const tracker = seeded([]);
  const list = [friend('@a:example.org')];
  assert.deepEqual(kinds(friendNotifications(tracker, list, true)), [
    'friendRequest:@a:example.org',
  ]);
  assert.deepEqual(friendNotifications(tracker, list, true), []);
  // Duplicated entries for one person in a single list still notify once.
  const dupes = [friend('@b:example.org'), friend('@b:example.org')];
  assert.deepEqual(kinds(friendNotifications(tracker, dupes, true)), [
    'friendRequest:@b:example.org',
  ]);
});

test('an incoming request that disappears and reappears is a new arrival', () => {
  const tracker = seeded([friend('@a:example.org')]);
  assert.deepEqual(friendNotifications(tracker, [], true), []);
  assert.deepEqual(kinds(friendNotifications(tracker, [friend('@a:example.org')], true)), [
    'friendRequest:@a:example.org',
  ]);
  // Re-friending: friend -> gone (unfriended) -> incoming notifies as a fresh request.
  const refriended = seeded([friend('@b:example.org', 'friend')]);
  assert.deepEqual(friendNotifications(refriended, [], true), []);
  assert.deepEqual(kinds(friendNotifications(refriended, [friend('@b:example.org')], true)), [
    'friendRequest:@b:example.org',
  ]);
});

test('our outgoing request being accepted notifies as one accepted event, once', () => {
  const tracker = seeded([friend('@a:example.org', 'outgoing')]);
  const mutual = [friend('@a:example.org', 'friend')];
  assert.deepEqual(kinds(friendNotifications(tracker, mutual, true)), [
    'friendAccepted:@a:example.org',
  ]);
  assert.deepEqual(friendNotifications(tracker, mutual, true), []);
});

test('accepted fires regardless of the requests-open state', () => {
  for (const open of [true, false, null]) {
    const tracker = seeded([friend('@a:example.org', 'outgoing')]);
    assert.deepEqual(
      kinds(friendNotifications(tracker, [friend('@a:example.org', 'friend')], open)),
      ['friendAccepted:@a:example.org'],
      `open=${String(open)}`
    );
  }
});

test('accepting an incoming request (ours or by first sight) stays silent', () => {
  // incoming -> friend: we accepted, nobody new to tell us about.
  const accepted = seeded([friend('@a:example.org', 'incoming')]);
  assert.deepEqual(friendNotifications(accepted, [friend('@a:example.org', 'friend')], true), []);
  // No baseline entry -> friend directly: not an outgoing acceptance we observed.
  const firstSeen = seeded([]);
  assert.deepEqual(friendNotifications(firstSeen, [friend('@b:example.org', 'friend')], true), []);
});

test('arrivals while the effective open state is unknown are not consumed', () => {
  const tracker = seeded([]);
  const list = [friend('@a:example.org')];
  assert.deepEqual(friendNotifications(tracker, list, null), []);
  // Still unknown on the next emission: still nothing, and still unconsumed.
  assert.deepEqual(friendNotifications(tracker, list, null), []);
  // The state resolves open (the caller re-runs with the same list): the deferred
  // arrival notifies now, exactly once.
  assert.deepEqual(kinds(friendNotifications(tracker, list, true)), [
    'friendRequest:@a:example.org',
  ]);
  assert.deepEqual(friendNotifications(tracker, list, true), []);
});

test('a deferred arrival resolves silently when closed, and never replays on reopen', () => {
  const tracker = seeded([]);
  const list = [friend('@a:example.org')];
  assert.deepEqual(friendNotifications(tracker, list, null), []);
  assert.deepEqual(friendNotifications(tracker, list, false), []);
  // Reopening afterwards does not replay the consumed arrival.
  assert.deepEqual(friendNotifications(tracker, list, true), []);
});

test('nothing notifies while closed, and reopening does not replay consumed arrivals', () => {
  const tracker = seeded([]);
  const list = [friend('@a:example.org')];
  assert.deepEqual(friendNotifications(tracker, list, false), []);
  assert.deepEqual(friendNotifications(tracker, list, true), []);
});

test('a crossed request never notifies as a request, and its acceptance notifies once', () => {
  for (const open of [true, false, null]) {
    const tracker = seeded([friend('@a:example.org', 'outgoing')]);
    // They answered ours by sending theirs: not a fresh incoming request to announce.
    assert.deepEqual(
      friendNotifications(tracker, [friend('@a:example.org', 'incoming')], open),
      [],
      `open=${String(open)}`
    );
    // The automatic accept that follows is the single outgoing -> friend event.
    assert.deepEqual(
      kinds(friendNotifications(tracker, [friend('@a:example.org', 'friend')], open)),
      ['friendAccepted:@a:example.org'],
      `open=${String(open)}`
    );
  }
});

test('ignored people never notify, and their transitions are still consumed', () => {
  const ignored = new Set(['@a:example.org']);
  // Incoming from an ignored sender: silent, and unignoring later does not replay it.
  const incoming = seeded([]);
  assert.deepEqual(friendNotifications(incoming, [friend('@a:example.org')], true, ignored), []);
  assert.deepEqual(friendNotifications(incoming, [friend('@a:example.org')], true), []);
  // Acceptance by an ignored person: silent, consumed once.
  const accepted = seeded([friend('@a:example.org', 'outgoing')]);
  assert.deepEqual(
    friendNotifications(accepted, [friend('@a:example.org', 'friend')], true, ignored),
    []
  );
  assert.deepEqual(friendNotifications(accepted, [friend('@a:example.org', 'friend')], true), []);
});

test('mixed lists report each person transition once, in list order', () => {
  const tracker = seeded([
    friend('@a:example.org', 'outgoing'),
    friend('@b:example.org', 'incoming'),
  ]);
  const list = [
    friend('@c:example.org', 'incoming'),
    friend('@a:example.org', 'friend'),
    friend('@b:example.org', 'incoming'),
    friend('@d:example.org', 'outgoing'),
  ];
  assert.deepEqual(kinds(friendNotifications(tracker, list, true)), [
    'friendRequest:@c:example.org',
    'friendAccepted:@a:example.org',
  ]);
});
