import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RoomSummary } from '@mudrix/core';
import { countLabel, inboxTotal, unreadRooms } from '../src/app/features/inbox/inboxCounts.ts';

const room = (id: string, fields: Partial<RoomSummary> = {}) =>
  ({
    id,
    isInvite: false,
    isSpace: false,
    isTombstoned: false,
    isArchived: false,
    notificationMode: null,
    unreadNotifications: 0,
    unreadMentions: 0,
    markedUnread: false,
    lastActivity: 0,
    ...fields,
  }) as RoomSummary;

test('unread rooms are listed newest first', () => {
  const rooms = [
    room('!old', { unreadNotifications: 1, lastActivity: 10 }),
    room('!new', { unreadNotifications: 3, lastActivity: 20 }),
    room('!read'),
  ];
  assert.deepEqual(
    unreadRooms(rooms).map((r) => r.id),
    ['!new', '!old']
  );
});

test('a mention or a room marked unread counts as unread', () => {
  const rooms = [room('!mention', { unreadMentions: 1 }), room('!marked', { markedUnread: true })];
  assert.deepEqual(
    unreadRooms(rooms)
      .map((r) => r.id)
      .sort(),
    ['!marked', '!mention']
  );
});

test('muted, archived, upgraded rooms, spaces and invites stay out', () => {
  const unread = { unreadNotifications: 2 };
  const rooms = [
    room('!muted', { ...unread, notificationMode: 'mute' }),
    room('!archived', { ...unread, isArchived: true }),
    room('!old', { ...unread, isTombstoned: true }),
    room('!space', { ...unread, isSpace: true }),
    room('!invite', { ...unread, isInvite: true }),
    room('!ok', unread),
  ];
  assert.deepEqual(
    unreadRooms(rooms).map((r) => r.id),
    ['!ok']
  );
});

test('the total adds up everything in the inbox', () => {
  assert.equal(inboxTotal({ invites: 1, mentions: 4, unreads: 2, threads: 3 }), 10);
  assert.equal(inboxTotal({ invites: 0, mentions: 0, unreads: 0, threads: 0 }), 0);
});

test('large counts are capped for the badge', () => {
  assert.equal(countLabel(7), '7');
  assert.equal(countLabel(99), '99');
  assert.equal(countLabel(100), '99+');
});
