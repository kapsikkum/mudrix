import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Friend } from '@mudrix/core';
import {
  HOME_FRIENDS_SHOWN,
  filterFriends,
  pickHomeFriends,
  sortedAcceptedFriends,
} from '../src/app/features/friends/friendsList.ts';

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

const ids = (friends: Friend[]) => friends.map((f) => f.userId);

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
  assert.deepEqual(ids(sortedAcceptedFriends(friends, 'en')), [
    '@amy:example.org',
    '@bob2:example.org',
    '@bob:example.org',
    '@zoe:example.org',
  ]);
});

test('the search runs over everyone, by name or Matrix ID', () => {
  const accepted = sortedAcceptedFriends(manyFriends(300), 'en');
  assert.deepEqual(ids(filterFriends(accepted, ' USER 299 ')), ['@user299:example.org']);
  assert.deepEqual(ids(filterFriends(accepted, '@user123:')), ['@user123:example.org']);
  assert.equal(filterFriends(accepted, '').length, 300);
  assert.equal(filterFriends(accepted, 'nobody').length, 0);
});

test('Home keeps to a few friends however many there are', () => {
  const accepted = sortedAcceptedFriends(manyFriends(300), 'en');
  const shown = pickHomeFriends(accepted, {}, new Map());
  assert.equal(shown.length, HOME_FRIENDS_SHOWN);
  assert.deepEqual(ids(shown), ids(accepted.slice(0, HOME_FRIENDS_SHOWN)));
});

test('friends who are around lead on Home, then the most recent chats', () => {
  const accepted = ['a', 'b', 'c', 'd', 'e'].map((n) => friend(`@${n}:x.org`));
  const presence = { '@e:x.org': 'online', '@d:x.org': 'unavailable', '@a:x.org': 'offline' };
  const lastTalked = new Map([
    ['@d:x.org', 50],
    ['@c:x.org', 90],
    ['@b:x.org', 10],
  ]);
  assert.deepEqual(ids(pickHomeFriends(accepted, presence, lastTalked, 5)), [
    '@d:x.org',
    '@e:x.org',
    '@c:x.org',
    '@b:x.org',
    '@a:x.org',
  ]);
});
