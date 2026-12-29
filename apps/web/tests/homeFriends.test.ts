import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Friend } from '@mudrix/core';
import {
  HOME_FRIENDS_SHOWN,
  homeFriendsView,
  shouldShowFriendSearch,
  sortedAcceptedFriends,
} from '../src/app/pages/client/homeFriends.ts';

const friend = (userId: string, fields: Partial<Friend> = {}): Friend =>
  ({
    userId,
    displayName: null,
    avatarUrl: null,
    status: 'friend',
    crossed: false,
    roomId: `!room-${userId}`,
    dmRoomId: null,
    since: null,
    ...fields,
  }) as Friend;

const manyFriends = (count: number): Friend[] =>
  Array.from({ length: count }, (_, i) =>
    friend(`@user${String(i).padStart(3, '0')}:example.org`, {
      displayName: `User ${String(i).padStart(3, '0')}`,
    })
  );

test('only accepted mutuals are listed, sorted by name with the ID as tiebreak', () => {
  const friends = [
    friend('@zoe:example.org', { displayName: 'Zoe' }),
    friend('@amy:example.org', { displayName: 'Amy' }),
    friend('@sent:example.org', { displayName: 'Sent', status: 'outgoing' }),
    friend('@incoming:example.org', { displayName: 'Incoming', status: 'incoming' }),
    // No display name: falls back to the ID local part, sorting beside the named entries.
    friend('@bob:example.org'),
    friend('@bob2:example.org', { displayName: 'bob' }),
  ];
  assert.deepEqual(
    sortedAcceptedFriends(friends, 'en').map((f) => f.userId),
    ['@amy:example.org', '@bob2:example.org', '@bob:example.org', '@zoe:example.org']
  );
});

test('300 friends render only the bounded first slice, with the full count still known', () => {
  const accepted = sortedAcceptedFriends(manyFriends(300), 'en');
  const view = homeFriendsView(accepted, '');
  assert.equal(view.shown.length, HOME_FRIENDS_SHOWN);
  assert.equal(view.matchCount, 300);
  assert.equal(view.truncated, true);
  assert.equal(shouldShowFriendSearch(accepted.length), true);
});

test('search runs over everyone, not just the rendered slice', () => {
  const accepted = sortedAcceptedFriends(manyFriends(300), 'en');
  // User 299 is far beyond the first slice, by name and by ID fragment alike.
  const byName = homeFriendsView(accepted, 'user 299');
  assert.deepEqual(
    byName.shown.map((f) => f.userId),
    ['@user299:example.org']
  );
  assert.equal(byName.truncated, false);
  const byId = homeFriendsView(accepted, '@USER250:EXAMPLE');
  assert.deepEqual(
    byId.shown.map((f) => f.userId),
    ['@user250:example.org']
  );
});

test('a broad search still bounds the render and reports the overflow', () => {
  const accepted = sortedAcceptedFriends(manyFriends(300), 'en');
  const view = homeFriendsView(accepted, 'user');
  assert.equal(view.matchCount, 300);
  assert.equal(view.shown.length, HOME_FRIENDS_SHOWN);
  assert.equal(view.truncated, true);
});

test('short lists show everyone and no search box', () => {
  const accepted = sortedAcceptedFriends(manyFriends(3), 'en');
  const view = homeFriendsView(accepted, '');
  assert.equal(view.shown.length, 3);
  assert.equal(view.matchCount, 3);
  assert.equal(view.truncated, false);
  assert.equal(shouldShowFriendSearch(accepted.length), false);
  // Exactly at the bound: everyone fits, still no search.
  assert.equal(shouldShowFriendSearch(HOME_FRIENDS_SHOWN), false);
  assert.equal(shouldShowFriendSearch(HOME_FRIENDS_SHOWN + 1), true);
});

test('a query with no matches matches nobody, and an empty list stays empty', () => {
  const accepted = sortedAcceptedFriends(manyFriends(3), 'en');
  const none = homeFriendsView(accepted, 'nobody-here');
  assert.equal(none.shown.length, 0);
  assert.equal(none.matchCount, 0);
  assert.equal(none.truncated, false);
  const empty = homeFriendsView([], '');
  assert.equal(empty.shown.length, 0);
  assert.equal(empty.matchCount, 0);
  assert.equal(empty.truncated, false);
});

test('surrounding whitespace and case do not affect the search', () => {
  const accepted = sortedAcceptedFriends(manyFriends(20), 'en');
  const view = homeFriendsView(accepted, '  USER 007  ');
  assert.deepEqual(
    view.shown.map((f) => f.userId),
    ['@user007:example.org']
  );
});
