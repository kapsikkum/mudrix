import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ReceiptUser } from '../src/app/hooks/useRoomReceipts.ts';
import { placeReceipts, type ReceiptRow } from '../src/app/features/timeline/placeReceipts.ts';

const row = (eventId: string, senderId: string, extra: Partial<ReceiptRow> = {}): ReceiptRow => ({
  eventId,
  senderId,
  isSystemMessage: false,
  ...extra,
});
const reader = (userId: string): ReceiptUser => ({
  userId,
  displayName: userId,
  avatarUrl: null,
  ts: 0,
});
const where = (placed: Map<string, ReceiptUser[]>, userId: string) =>
  [...placed].find(([, users]) => users.some((u) => u.userId === userId))?.[0] ?? null;

test('a reader who has read the latest message sits on it, even after replying earlier', () => {
  const rows = [row('$1', '@me'), row('$2', '@bob'), row('$3', '@me')];
  const placed = placeReceipts(rows, new Map([['$3', [reader('@bob')]]]));
  assert.equal(where(placed, '@bob'), '$3');
});

test('a reader sits where their receipt points, not on a later row', () => {
  const rows = [row('$1', '@me'), row('$2', '@me'), row('$3', '@me')];
  const placed = placeReceipts(rows, new Map([['$2', [reader('@bob')]]]));
  assert.equal(where(placed, '@bob'), '$2');
});

test('a reader never sits on their own message: the marker moves to the last message of someone else', () => {
  const rows = [row('$1', '@me'), row('$2', '@bob')];
  const placed = placeReceipts(rows, new Map([['$2', [reader('@bob')]]]));
  assert.equal(where(placed, '@bob'), '$1');
});

test("the furthest of a reader's receipts wins", () => {
  const rows = [row('$1', '@me'), row('$2', '@me'), row('$3', '@me')];
  const placed = placeReceipts(
    rows,
    new Map([
      ['$1', [reader('@bob')]],
      ['$3', [reader('@bob')]],
    ])
  );
  assert.equal(where(placed, '@bob'), '$3');
  assert.equal(placed.size, 1);
});

test('a receipt on an event inside a gallery row places on that row', () => {
  const rows = [row('$1', '@me'), row('$2', '@me', { coveredEventIds: ['$2b', '$2c'] })];
  const placed = placeReceipts(rows, new Map([['$2c', [reader('@bob')]]]));
  assert.equal(where(placed, '@bob'), '$2');
});

test('a receipt for an event that is not shown places nowhere', () => {
  const placed = placeReceipts([row('$1', '@me')], new Map([['$gone', [reader('@bob')]]]));
  assert.equal(placed.size, 0);
});
