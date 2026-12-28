import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RoomSummary } from '@mudrix/core';
import { unreadFeedFingerprint, unreadFeedSnippet } from '../src/app/features/inbox/unreadFeed.ts';

const t = ((key: string, opts?: { count?: number }) =>
  key === 'timeline.undecryptable.group'
    ? `${opts?.count} undecrypted`
    : key) as unknown as Parameters<typeof unreadFeedSnippet>[1];

test('snippet shows the body only for a text preview', () => {
  assert.equal(unreadFeedSnippet({ body: 'hello there', previewKind: 'text' }, t), 'hello there');
  assert.equal(unreadFeedSnippet({ body: '', previewKind: 'text' }, t), '1 undecrypted');
});

test('snippet names media kinds and never shows raw text for other kinds', () => {
  assert.equal(unreadFeedSnippet({ body: '', previewKind: 'image' }, t), 'nav.preview.image');
  assert.equal(
    unreadFeedSnippet({ body: 'secret fallback', previewKind: 'other' }, t),
    '1 undecrypted'
  );
  // A kind the app does not know is treated the same way, body ignored.
  assert.equal(
    unreadFeedSnippet({ body: 'secret fallback', previewKind: 'undecrypted' as never }, t),
    '1 undecrypted'
  );
});

const room = (id: string, fields: Partial<RoomSummary> = {}) =>
  ({
    id,
    isInvite: false,
    isSpace: false,
    isTombstoned: false,
    isArchived: false,
    notificationMode: null,
    unreadMessages: 1,
    unreadMentions: 0,
    unreadThreads: 0,
    unreadNotifications: 0,
    markedUnread: false,
    lastActivity: 10,
    lastMessage: null,
    ...fields,
  }) as RoomSummary;

test('fingerprint is order-independent and ignores read rooms', () => {
  const a = room('!a');
  const b = room('!b');
  assert.equal(unreadFeedFingerprint([a, b]), unreadFeedFingerprint([b, a]));
  const read = room('!read', { unreadMessages: 0 });
  assert.equal(unreadFeedFingerprint([a, read]), unreadFeedFingerprint([a]));
  assert.equal(unreadFeedFingerprint([room('!read', { unreadMessages: 0, lastActivity: 99 })]), '');
});

test('fingerprint changes on a read, on new activity, and when a preview decrypts', () => {
  const base = unreadFeedFingerprint([room('!a')]);
  assert.notEqual(base, unreadFeedFingerprint([room('!a', { unreadMessages: 0 })]));
  assert.notEqual(base, unreadFeedFingerprint([room('!a', { lastActivity: 20 })]));
  assert.notEqual(
    base,
    unreadFeedFingerprint([
      room('!a', {
        lastMessage: {
          body: '',
          senderId: '@x',
          senderName: null,
          isOwn: false,
          timestamp: 10,
          kind: 'text',
        },
      }),
    ])
  );
});
