import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RoomSummary, ServerNotification } from '@mudrix/core';
import {
  mentionCountsSignature,
  mentionLimitForRoom,
  mergeMentionCounts,
  roomsWithUnreadThreads,
  threadCandidates,
  unreadCountsByRoom,
} from '../src/app/features/inbox/inboxNotifications.ts';
import { getRoomUnreadCount, roomUnreadState, sumUnread } from '../src/util/mentions.ts';

const note = (
  roomId: string,
  extra: { read?: boolean; threadRootId?: string | null } = {}
): ServerNotification => ({
  roomId,
  eventId: `$event-${roomId}`,
  sender: '@alice:example.org',
  senderName: null,
  isCall: false,
  timestamp: 1,
  read: extra.read ?? false,
  threadRootId: extra.threadRootId ?? null,
});

test('unread notifications are counted per room, read ones and thread replies are not', () => {
  const counts = unreadCountsByRoom([
    note('!a'),
    note('!a'),
    note('!a', { read: true }),
    note('!a', { threadRootId: '$root' }),
    note('!b'),
  ]);
  assert.deepEqual(Object.fromEntries(counts), { '!a': 2, '!b': 1 });
});

test('a room mention count is the higher of its own and the server count', () => {
  const merged = mergeMentionCounts(
    [
      { id: '!a', unreadMentions: 1 },
      { id: '!b', unreadMentions: 0 },
      { id: '!c', unreadMentions: 2 },
    ],
    new Map([
      ['!a', 3],
      ['!b', 2],
      ['!d', 5],
    ])
  );
  assert.deepEqual(Object.fromEntries(merged), { '!a': 3, '!b': 2, '!c': 2 });
});

test('the per-room inbox limit covers the whole badge count, beyond the usual floor', () => {
  assert.equal(mentionLimitForRoom(0), 15);
  assert.equal(mentionLimitForRoom(3), 15);
  assert.equal(mentionLimitForRoom(15), 15);
  // A room with more than 15 unread mentions: the inbox asks for all of them
  assert.equal(mentionLimitForRoom(20), 20);
  assert.equal(mentionLimitForRoom(150), 150);
  assert.equal(mentionLimitForRoom(-1), 15);
});

test('the mention signature moves when a count is marked read or appears', () => {
  const before = [
    { id: '!a', unreadMentions: 3 },
    { id: '!b', unreadMentions: 0 },
  ];
  assert.equal(mentionCountsSignature(before), '!a:3');
  assert.notEqual(
    mentionCountsSignature([
      { id: '!a', unreadMentions: 0 },
      { id: '!b', unreadMentions: 0 },
    ]),
    mentionCountsSignature(before)
  );
  assert.notEqual(
    mentionCountsSignature([
      { id: '!a', unreadMentions: 4 },
      { id: '!b', unreadMentions: 0 },
    ]),
    mentionCountsSignature(before)
  );
  assert.equal(mentionCountsSignature([{ id: '!a', unreadMentions: 0 }]), '');
});

test('without server counts the room counts stand, and rooms with none are left out', () => {
  const merged = mergeMentionCounts(
    [
      { id: '!a', unreadMentions: 1 },
      { id: '!b', unreadMentions: 0 },
    ],
    new Map()
  );
  assert.deepEqual(Object.fromEntries(merged), { '!a': 1 });
});

test('rooms with unread thread replies are the unread notifications in a thread', () => {
  const rooms = roomsWithUnreadThreads([
    note('!a', { threadRootId: '$root' }),
    note('!b', { threadRootId: '$root', read: true }),
    note('!c', { threadRootId: null }),
  ]);
  assert.deepEqual([...rooms], ['!a']);
});

test('thread candidates are the busiest rooms plus rooms with unread threads beyond them', () => {
  const rooms = [
    { id: '!1', lastActivity: 5 },
    { id: '!2', lastActivity: 4 },
    { id: '!3', lastActivity: 3 },
    { id: '!4', lastActivity: null },
  ];
  const picked = threadCandidates(rooms, new Set(['!4']), 2);
  assert.deepEqual(
    picked.map((room) => room.id),
    ['!1', '!2', '!4']
  );
});

test('a busy room with unread threads is listed once', () => {
  const rooms = [
    { id: '!1', lastActivity: 5 },
    { id: '!2', lastActivity: 4 },
  ];
  const picked = threadCandidates(rooms, new Set(['!1']), 2);
  assert.deepEqual(
    picked.map((room) => room.id),
    ['!1', '!2']
  );
});

test('room notification count uses the higher of notifications and mentions, none when muted', () => {
  const summary = (
    unreadNotifications: number,
    unreadMentions: number,
    markedUnread = false,
    notificationMode: RoomSummary['notificationMode'] = null
  ): RoomSummary =>
    ({ unreadNotifications, unreadMentions, markedUnread, notificationMode }) as RoomSummary;

  assert.equal(getRoomUnreadCount(summary(0, 3)), 3);
  assert.equal(getRoomUnreadCount(summary(5, 2)), 5);
  assert.equal(getRoomUnreadCount(summary(0, 0, true)), 1);
  assert.equal(getRoomUnreadCount(summary(0, 0, false)), 0);
  assert.equal(getRoomUnreadCount(summary(4, 2, false, 'mute')), 0);
  assert.equal(getRoomUnreadCount(summary(4, 2, true, 'mute')), 1);
});

test('room unread state: a dot for new messages, a mention count on top', () => {
  const summary = (unreadMessages: number, unreadMentions: number, markedUnread = false) =>
    ({ unreadMessages, unreadMentions, markedUnread }) as RoomSummary;

  assert.deepEqual(roomUnreadState(summary(0, 0)), { mentions: 0, unread: false });
  assert.deepEqual(roomUnreadState(summary(3, 0)), { mentions: 0, unread: true });
  assert.deepEqual(roomUnreadState(summary(0, 2)), { mentions: 2, unread: true });
  assert.deepEqual(roomUnreadState(summary(0, 0, true)), { mentions: 0, unread: true });
  assert.deepEqual(sumUnread([roomUnreadState(summary(1, 0)), roomUnreadState(summary(0, 2))]), {
    mentions: 2,
    unread: true,
  });
  assert.deepEqual(sumUnread([]), { mentions: 0, unread: false });
});
