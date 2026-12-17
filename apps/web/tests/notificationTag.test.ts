import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createNotificationVersions, roomNotificationTag } from '../src/util/notificationTag.ts';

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

test('a read receipt only withdraws notifications that existed before it started', () => {
  const versions = createNotificationVersions();
  const tag = roomNotificationTag('!a:example.org', '@me:example.org');
  assert.equal(versions.current(tag), 0);

  versions.begin(tag);
  const beforeRead = versions.current(tag);
  assert.equal(versions.unchanged(tag, beforeRead), true);

  // A new banner for a newer message arrives while the read receipt is in flight.
  versions.begin(tag);
  assert.equal(versions.unchanged(tag, beforeRead), false);
});

test('notification versions are tracked per tag', () => {
  const versions = createNotificationVersions();
  const roomA = roomNotificationTag('!a:example.org', '@me:example.org');
  const roomB = roomNotificationTag('!b:example.org', '@me:example.org');
  versions.begin(roomA);
  const aVersion = versions.current(roomA);
  assert.equal(versions.current(roomB), 0);
  versions.begin(roomB);
  const bVersion = versions.current(roomB);
  versions.begin(roomA);
  assert.equal(versions.unchanged(roomA, aVersion), false);
  assert.equal(versions.unchanged(roomB, bVersion), true);
});
