import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RoomRevealCoordinator,
  findRevealIndex,
  roomIdFromRoomPath,
  type RevealRow,
} from '../src/app/pages/client/roomReveal.ts';

const row = (roomId: string | null, compact?: boolean): RevealRow =>
  compact === undefined ? { roomId } : { roomId, compact };

test('findRevealIndex skips headers and reports a missing room', () => {
  const rows = [row(null), row('first'), row(null), row('target')];
  assert.equal(findRevealIndex(rows, 'target'), 3);
  assert.equal(findRevealIndex(rows, 'absent'), -1);
  assert.equal(findRevealIndex([], 'target'), -1);
});

test('findRevealIndex prefers a full duplicate row over a compact one', () => {
  const rows = [row('target', true), row('other'), row('target')];
  assert.equal(findRevealIndex(rows, 'target'), 2);
  // With only compact rows (a collapsed section) the first one is the reveal
  assert.equal(findRevealIndex([row('target', true), row('target', true)], 'target'), 0);
});

test('roomIdFromRoomPath reads room and DM URLs and nothing else', () => {
  assert.equal(roomIdFromRoomPath('/r/%21gallery%3Aexample.org'), '!gallery:example.org');
  assert.equal(roomIdFromRoomPath('/dm/%40juno%3Aexample.org'), '@juno:example.org');
  assert.equal(roomIdFromRoomPath('/'), null);
  assert.equal(roomIdFromRoomPath('/space/%21space%3Aexample.org'), null);
});

test('a cold deep link reveals once the list has loaded, then never again', () => {
  const reveal = new RoomRevealCoordinator();
  reveal.syncNavigation('gallery', 'deep-link');
  // Room list still loading: stays pending, no scroll
  assert.equal(reveal.attemptReveal([], true), -1);
  assert.equal(reveal.pendingRoomId, 'gallery');

  const rows = [row(null), row('first'), row('gallery')];
  assert.equal(reveal.attemptReveal(rows, true), 2);
  assert.equal(reveal.pendingRoomId, null);

  // The same navigation re-rendering, and activity reordering the room,
  // must not reveal it again
  reveal.syncNavigation('gallery', 'deep-link');
  const reordered = [row('gallery'), row('first'), row(null)];
  assert.equal(reveal.attemptReveal(reordered, true), -1);
});

test('a new navigation to the same room reveals it again', () => {
  const reveal = new RoomRevealCoordinator();
  const rows = [row('a'), row('b')];
  reveal.syncNavigation('b', 'first');
  assert.equal(reveal.attemptReveal(rows, true), 1);
  reveal.syncNavigation('b', 'second');
  assert.equal(reveal.attemptReveal(rows, true), 1);
  assert.equal(reveal.attemptReveal(rows, true), -1);
});

test('navigating away clears the pending reveal, and coming back re-arms it', () => {
  const reveal = new RoomRevealCoordinator();
  reveal.syncNavigation('a', 'one');
  reveal.syncNavigation(null, 'home');
  assert.equal(reveal.pendingRoomId, null);
  assert.equal(reveal.attemptReveal([row('a')], true), -1);

  // Back to the room's history entry: a new navigation again
  reveal.syncNavigation('a', 'one');
  assert.equal(reveal.attemptReveal([row('a')], true), 0);
});

test('a newer navigation supersedes a reveal that never became possible', () => {
  const reveal = new RoomRevealCoordinator();
  reveal.syncNavigation('a', 'one');
  reveal.syncNavigation('b', 'two');
  assert.equal(reveal.pendingRoomId, 'b');
  assert.equal(reveal.attemptReveal([row('a')], true), -1);
  assert.equal(reveal.attemptReveal([row('a'), row('b')], true), 1);
});

test('a hidden drawer defers the reveal until the sidebar can be seen', () => {
  const reveal = new RoomRevealCoordinator();
  reveal.syncNavigation('gallery', 'deep-link');
  const rows = [row('first'), row('gallery')];
  assert.equal(reveal.attemptReveal(rows, false), -1);
  assert.equal(reveal.pendingRoomId, 'gallery');
  assert.equal(reveal.attemptReveal(rows, true), 1);
});

test('a room unavailable in the active view reveals when that view arrives', () => {
  const reveal = new RoomRevealCoordinator();
  reveal.syncNavigation('in-space', 'deep-link');
  // Home rows have no such room, and a closed Archived section hides it too:
  // both simply keep waiting instead of scrolling somewhere wrong
  assert.equal(reveal.attemptReveal([row('home-room')], true), -1);
  assert.equal(reveal.pendingRoomId, 'in-space');
  // The space view (or the opened section) shows it: reveal there, once
  assert.equal(reveal.attemptReveal([row(null), row('in-space', true)], true), 1);
  assert.equal(reveal.attemptReveal([row(null), row('in-space', true)], true), -1);
});
