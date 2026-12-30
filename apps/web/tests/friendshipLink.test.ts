import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Friend } from '@mudrix/core';
import {
  FRIENDSHIP_LINK_LOOKUP_TIMEOUT_MS,
  friendshipLinkDecision,
  friendshipListMatchKey,
  friendshipLookupStale,
  friendshipRedirectKey,
} from '../src/app/pages/client/friendshipLink.ts';

const FRIENDSHIP_ROOM = '!friendship:example.org';
const LOSER_ROOM = '!loser-duplicate:example.org';
const DM_ROOM = '!dm:example.org';
const OTHER = '@other:example.org';

const friend = (fields: Partial<Friend> = {}): Friend =>
  ({
    userId: OTHER,
    displayName: null,
    avatarUrl: null,
    status: 'friend',
    roomId: FRIENDSHIP_ROOM,
    dmRoomId: DM_ROOM,
    since: null,
    ...fields,
  }) as Friend;

// Defaults to the settled-none lookup (ordinary); pass peerUserId: undefined for "pending".
const decide = (overrides: Parameters<typeof friendshipLinkDecision>[0]) =>
  friendshipLinkDecision({
    friendsLoaded: true,
    friends: [],
    roomListed: false,
    peerUserId: null,
    ...overrides,
  });

test('the core per-room lookup resolves any hidden friendship room, duplicates included', () => {
  // A non-representative duplicate room is not named by the friends list at all; the lookup
  // resolves it to the same counterparty on its own.
  assert.deepEqual(decide({ roomId: LOSER_ROOM, peerUserId: OTHER, friends: [friend()] }), {
    kind: 'friendship',
    userId: OTHER,
  });
  assert.deepEqual(decide({ roomId: FRIENDSHIP_ROOM, peerUserId: OTHER }), {
    kind: 'friendship',
    userId: OTHER,
  });
});

test('while the lookup is pending, only a friend/outgoing list match is a fast path', () => {
  // The same RoomPage serves /r/ and /dm/, so the decision is prefix-independent; what
  // matters is the room id. Mutual and sent representatives redirect at once; an incoming
  // match waits for the core lookup, the sole authority on revealing a requester.
  for (const status of ['friend', 'outgoing'] as const) {
    assert.deepEqual(
      decide({ roomId: FRIENDSHIP_ROOM, peerUserId: undefined, friends: [friend({ status })] }),
      { kind: 'friendship', userId: OTHER }
    );
  }
  assert.deepEqual(
    decide({
      roomId: FRIENDSHIP_ROOM,
      peerUserId: undefined,
      friends: [friend({ status: 'incoming' })],
    }),
    { kind: 'wait' }
  );
  // ...and the lookup resolving that incoming room (open, or crossed) still redirects.
  assert.deepEqual(
    decide({
      roomId: FRIENDSHIP_ROOM,
      peerUserId: OTHER,
      friends: [friend({ status: 'incoming' })],
    }),
    { kind: 'friendship', userId: OTHER }
  );
});

test('a failed lookup is unresolved, not ordinary — never a timeline', () => {
  // Timeout/error settle as failed (peerUserId null + peerLookupFailed): the room may be a
  // hidden friendship the core never answered for, so the caller must not fall through.
  assert.deepEqual(decide({ roomId: FRIENDSHIP_ROOM, peerUserId: null, peerLookupFailed: true }), {
    kind: 'unresolved',
  });
  assert.deepEqual(
    decide({ roomId: '!unknown:example.org', peerUserId: null, peerLookupFailed: true }),
    { kind: 'unresolved' }
  );
  // Bounded: the failure only exists because the caller's timeout already fired; there is
  // no second wait.
  assert.equal(FRIENDSHIP_LINK_LOOKUP_TIMEOUT_MS, 5000);
});

test('on lookup failure the loaded friend/outgoing list may still redirect, incoming may not', () => {
  for (const status of ['friend', 'outgoing'] as const) {
    assert.deepEqual(
      decide({
        roomId: FRIENDSHIP_ROOM,
        peerUserId: null,
        peerLookupFailed: true,
        friends: [friend({ status })],
      }),
      { kind: 'friendship', userId: OTHER }
    );
  }
  // An incoming match on a failed lookup reveals nothing: only a core answer may do that.
  assert.deepEqual(
    decide({
      roomId: FRIENDSHIP_ROOM,
      peerUserId: null,
      peerLookupFailed: true,
      friends: [friend({ status: 'incoming' })],
    }),
    { kind: 'unresolved' }
  );
  // Before the list has loaded there is no fast path to fall back on either.
  assert.deepEqual(
    decide({
      roomId: FRIENDSHIP_ROOM,
      peerUserId: null,
      peerLookupFailed: true,
      friends: [friend()],
      friendsLoaded: false,
    }),
    { kind: 'unresolved' }
  );
  // A listed room stays ordinary even when the lookup failed (listed wins, as ever).
  assert.deepEqual(
    decide({
      roomId: FRIENDSHIP_ROOM,
      peerUserId: null,
      peerLookupFailed: true,
      roomListed: true,
    }),
    { kind: 'ordinary' }
  );
  // A peer that did arrive wins over a stale failure flag.
  assert.deepEqual(decide({ roomId: FRIENDSHIP_ROOM, peerUserId: OTHER, peerLookupFailed: true }), {
    kind: 'friendship',
    userId: OTHER,
  });
});

test('a pending lookup waits — bounded by the caller, never indefinitely', () => {
  assert.deepEqual(decide({ roomId: FRIENDSHIP_ROOM, peerUserId: undefined }), { kind: 'wait' });
  // A match for a different (representative) room does not settle this room's lookup.
  assert.deepEqual(decide({ roomId: LOSER_ROOM, peerUserId: undefined, friends: [friend()] }), {
    kind: 'wait',
  });
  // Before the friends list has loaded, even a present match must not redirect yet: the list
  // may only be partial, and its initial empty state means "unknown", not "no friendship".
  assert.deepEqual(
    decide({
      roomId: FRIENDSHIP_ROOM,
      peerUserId: undefined,
      friends: [friend()],
      friendsLoaded: false,
    }),
    { kind: 'wait' }
  );
  // The caller settles pending as failed on error or timeout (the `unresolved` outcome
  // above); the bound itself always exists.
  assert.equal(FRIENDSHIP_LINK_LOOKUP_TIMEOUT_MS, 5000);
});

test('a settled-none lookup is ordinary, whatever the friends list says', () => {
  // Ordinary, unknown and suppressed (closed/ignored, core-side) settle here as a definitive
  // null and fall through to the existing room page — suppressed request identities are
  // indistinguishable from ordinary rooms, by design. (Timeout/error are `failed`, above,
  // and never reach this outcome.)
  assert.deepEqual(decide({ roomId: '!unknown:example.org', friends: [friend()] }), {
    kind: 'ordinary',
  });
  assert.deepEqual(decide({ roomId: FRIENDSHIP_ROOM, friends: [friend()] }), { kind: 'ordinary' });
  assert.deepEqual(decide({ roomId: null }), { kind: 'ordinary' });
  assert.deepEqual(decide({ roomId: '' }), { kind: 'ordinary' });
});

test('the linked DM is never mistaken for the friendship room', () => {
  // /dm/<actual DM id> is ordinary DM navigation: the lookup resolves null for it and the
  // friendship entry's dmRoomId hint is never compared.
  assert.deepEqual(decide({ roomId: DM_ROOM, friends: [friend()] }), { kind: 'ordinary' });
  assert.deepEqual(decide({ roomId: DM_ROOM, peerUserId: undefined, friends: [friend()] }), {
    kind: 'wait',
  });
  // ...while the friendship room id itself still matches on roomId alone.
  assert.deepEqual(decide({ roomId: FRIENDSHIP_ROOM, peerUserId: OTHER }), {
    kind: 'friendship',
    userId: OTHER,
  });
});

test('a listed room is never hijacked, whatever either signal says', () => {
  const friends = [friend()];
  assert.deepEqual(
    decide({ roomId: FRIENDSHIP_ROOM, friends, roomListed: true, peerUserId: OTHER }),
    { kind: 'ordinary' }
  );
  // An ordinary invite (listed) keeps InviteScreen, and a listed room does not wait.
  assert.deepEqual(
    decide({ roomId: '!invite:example.org', friends, roomListed: true, peerUserId: undefined }),
    { kind: 'ordinary' }
  );
});

test('our own id is never the counterparty of a friendship redirect', () => {
  // A settled lookup naming ourselves is not revealable.
  assert.deepEqual(
    decide({
      roomId: '!self:example.org',
      peerUserId: '@me:example.org',
      ownUserId: '@me:example.org',
    }),
    { kind: 'ordinary' }
  );
  // Neither is a blank peer, from either signal.
  assert.deepEqual(decide({ roomId: FRIENDSHIP_ROOM, peerUserId: '' }), { kind: 'ordinary' });
  const blank = friend({ userId: '', roomId: '!blank:example.org' });
  assert.deepEqual(
    decide({ roomId: '!blank:example.org', peerUserId: undefined, friends: [blank] }),
    { kind: 'wait' }
  );
});

test('the redirect guard key is stable per room and person, and re-arms for a new one', () => {
  const key = friendshipRedirectKey(FRIENDSHIP_ROOM, OTHER);
  assert.equal(friendshipRedirectKey(FRIENDSHIP_ROOM, OTHER), key);
  assert.notEqual(friendshipRedirectKey(DM_ROOM, OTHER), key);
  assert.notEqual(friendshipRedirectKey(FRIENDSHIP_ROOM, '@someone-else:example.org'), key);
});

test('a settled-none lookup is asked again once a matching friendship arrives, then settles', () => {
  const none = { peerUserId: null, failed: false, matchKey: null };
  const key = friendshipListMatchKey(FRIENDSHIP_ROOM, true, [friend({ status: 'incoming' })]);
  assert.ok(key);
  // Nothing matched when the lookup started: ask again, for an incoming row too (the core
  // decides what it reveals).
  assert.equal(friendshipLookupStale(none, key), true);
  // The fresh lookup records the key it started with, so a second none does not loop.
  assert.equal(friendshipLookupStale({ ...none, matchKey: key }, key), false);
  // A changed row (request accepted) is a new match worth one more look.
  const accepted = friendshipListMatchKey(FRIENDSHIP_ROOM, true, [friend()]);
  assert.equal(friendshipLookupStale({ ...none, matchKey: key }, accepted), true);
});

test('only an unmatched, unloaded or non-none lookup is left alone', () => {
  assert.equal(friendshipListMatchKey(FRIENDSHIP_ROOM, false, [friend()]), null);
  assert.equal(friendshipListMatchKey(FRIENDSHIP_ROOM, true, [friend({ roomId: DM_ROOM })]), null);
  assert.equal(friendshipListMatchKey(null, true, [friend()]), null);
  const key = friendshipListMatchKey(FRIENDSHIP_ROOM, true, [friend()]);
  assert.equal(
    friendshipLookupStale({ peerUserId: null, failed: false, matchKey: null }, null),
    false
  );
  assert.equal(
    friendshipLookupStale({ peerUserId: OTHER, failed: false, matchKey: null }, key),
    false
  );
  assert.equal(
    friendshipLookupStale({ peerUserId: null, failed: true, matchKey: null }, key),
    false
  );
});
