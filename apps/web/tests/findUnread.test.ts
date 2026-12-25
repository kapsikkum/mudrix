import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findUnread } from '../src/app/hooks/findUnread.ts';

const ME = '@me:x';
const text = (eventId: string, sender = '@you:x') => ({
  kind: 'event',
  id: `row-${eventId}`,
  eventId,
  sender,
  content: { type: 'text', body: eventId },
});
const marker = { kind: 'readMarker', id: 'marker' };
const find = (entries: unknown[], eventId: string | null) =>
  findUnread(entries as never, { eventId }, ME);

test('the core decides where the unread messages start, wherever the read marker was left', () => {
  const entries = [text('$a'), marker, text('$b'), text('$c'), text('$d')];
  assert.deepEqual(find(entries, '$d'), { firstUnread: '$d', readUpTo: '$c' });
});

test('the read marker stands in while the core could not load the message', () => {
  const entries = [text('$a'), marker, text('$b', ME), text('$c')];
  assert.deepEqual(find(entries, null), { firstUnread: '$c', readUpTo: '$a' });
  assert.deepEqual(find([text('$a')], null), { firstUnread: null, readUpTo: null });
});

test('a first unread message that is not loaded yet has nothing above it', () => {
  assert.deepEqual(find([text('$x')], '$gone'), { firstUnread: '$gone', readUpTo: null });
});
