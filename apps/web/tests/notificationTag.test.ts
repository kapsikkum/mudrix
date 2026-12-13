import assert from 'node:assert/strict';
import { test } from 'node:test';
import { roomNotificationTag } from '../src/util/notificationTag.ts';

test('a room tag is the same for the notification and the read that withdraws it', () => {
  assert.equal(
    roomNotificationTag('!a:example.org', '@me:example.org'),
    roomNotificationTag('!a:example.org', '@me:example.org')
  );
});

test('room tags differ per room and per account', () => {
  const tags = new Set([
    roomNotificationTag('!a:example.org', '@me:example.org'),
    roomNotificationTag('!b:example.org', '@me:example.org'),
    roomNotificationTag('!a:example.org', '@other:example.org'),
    roomNotificationTag('!a:example.org'),
  ]);
  assert.equal(tags.size, 4);
});

test('room tags never collide with incoming call tags', () => {
  assert.ok(!roomNotificationTag('!a:example.org', '@me:example.org').startsWith('ring:'));
});
