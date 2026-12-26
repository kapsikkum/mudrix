import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RoomRevealCoordinator,
  findRevealIndex,
  intendedSidebarContext,
  isRowFullyVisible,
  isRowRevealVisible,
  revealAlignFor,
  roomIdFromRoomPath,
  type RevealRow,
  type RevealSidebarContext,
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

test('peek does not consume, and a superseded peek cannot commit', () => {
  const reveal = new RoomRevealCoordinator();
  reveal.syncNavigation('b', 'first');
  const peeked = reveal.peekReveal([row('a'), row('b')], true);
  assert.deepEqual(peeked, { roomId: 'b', navigationKey: 'first', contextKey: '', index: 1 });
  // Not consumed by peeking: a reorder before commit is simply re-peeked
  assert.equal(reveal.pendingRoomId, 'b');
  assert.equal(reveal.peekReveal([row('b'), row('a')], true)?.index, 0);

  // A newer navigation to the same room supersedes the peeked token
  reveal.syncNavigation('b', 'second');
  assert.equal(peeked && reveal.commitReveal(peeked), false);
  assert.equal(reveal.pendingRoomId, 'b');
  const current = reveal.peekReveal([row('b')], true);
  assert.equal(current && reveal.commitReveal(current), true);
  assert.equal(reveal.pendingRoomId, null);
});

test('a route-resolved context transition re-arms the reveal once per context', () => {
  const reveal = new RoomRevealCoordinator();
  const rows = [row('in-space')];
  // Provisional Home (room list published, space graph still out): the
  // reveal can be consumed there, but that must not use up the navigation
  reveal.syncNavigation('in-space', 'deep-link', 'home:');
  const provisional = reveal.peekReveal(rows, true);
  assert.equal(provisional && reveal.commitReveal(provisional), true);
  assert.equal(reveal.attemptReveal(rows, true), -1);

  // The graph arrives and ClientLayout remaps to the room's space under the
  // same navigation: reveal there, once
  reveal.syncNavigation('in-space', 'deep-link', 'space:space-a');
  assert.equal(reveal.pendingRoomId, 'in-space');
  assert.equal(reveal.attemptReveal(rows, true), 0);
  assert.equal(reveal.attemptReveal(rows, true), -1);

  // Oscillating back to an already-revealed context does not re-arm, and
  // activity reordering under the same triple never does either
  reveal.syncNavigation('in-space', 'deep-link', 'home:');
  assert.equal(reveal.pendingRoomId, null);
  reveal.syncNavigation('in-space', 'deep-link', 'space:space-a');
  assert.equal(reveal.pendingRoomId, null);

  // A new navigation (new history entry) starts fresh in any context
  reveal.syncNavigation('in-space', 'again', 'home:');
  assert.equal(reveal.attemptReveal(rows, true), 0);
});

test('tall rows are satisfied by their top being visible and align start', () => {
  const tall = { start: 1000, end: 1800 };
  // Top at the viewport top: satisfied although the bottom is far below
  assert.equal(isRowFullyVisible(tall, 1000, 521), false);
  assert.equal(isRowRevealVisible(tall, 1000, 521), true);
  // Top inside the viewport counts; top scrolled above it does not
  assert.equal(isRowRevealVisible(tall, 900, 521), true);
  assert.equal(isRowRevealVisible(tall, 1100, 521), false);
  assert.equal(isRowRevealVisible(tall, 400, 521), false);
  assert.equal(revealAlignFor(tall, 521), 'start');

  // Normal rows keep the full-visibility rule and `auto` alignment
  const normal = { start: 100, end: 160 };
  assert.equal(isRowRevealVisible(normal, 100, 521), true);
  assert.equal(isRowRevealVisible(normal, 110, 521), false);
  assert.equal(revealAlignFor(normal, 521), 'auto');
  assert.equal(revealAlignFor(normal, 0), 'auto');
});

test('isRowFullyVisible uses the actual scroll offset and viewport', () => {
  const item = { start: 100, end: 160 };
  assert.equal(isRowFullyVisible(item, 100, 60), true);
  assert.equal(isRowFullyVisible(item, 90, 70), true);
  assert.equal(isRowFullyVisible(item, 101, 500), false);
  assert.equal(isRowFullyVisible(item, 0, 159), false);
  assert.equal(isRowFullyVisible(item, 0, 0), false);
});

const graph = [
  { spaceId: 'space-a', children: [{ roomId: 'shared' }, { roomId: 'only-a' }] },
  { spaceId: 'space-b', children: [{ roomId: 'shared' }, { roomId: 'only-b' }] },
];

test('intended context follows route state between two spaces sharing a room', () => {
  const committedB: RevealSidebarContext = { view: 'space', spaceId: 'space-b' };
  const intended = intendedSidebarContext({
    pathname: '/r/shared',
    stateSidebar: 'space',
    stateSpaceId: 'space-a',
    committed: committedB,
    graph,
    mergeHomeAndDms: false,
  });
  // The history entry means space-a even though space-b is still committed
  assert.deepEqual(intended, { view: 'space', spaceId: 'space-a' });
  assert.notDeepEqual(intended, committedB);
});

test('intended context for a stateless room route waits for the space graph', () => {
  const home: RevealSidebarContext = { view: 'home', spaceId: null };
  // Graph still loading: ClientLayout would keep Home for now
  assert.deepEqual(
    intendedSidebarContext({
      pathname: '/r/only-a',
      committed: home,
      graph: [],
      mergeHomeAndDms: false,
    }),
    home
  );
  // Graph arrived: the room's space is intended, not the committed Home
  assert.deepEqual(
    intendedSidebarContext({
      pathname: '/r/only-a',
      committed: home,
      graph,
      mergeHomeAndDms: false,
    }),
    { view: 'space', spaceId: 'space-a' }
  );
  // Once committed there, ClientLayout keeps that space for a shared room
  assert.deepEqual(
    intendedSidebarContext({
      pathname: '/r/shared',
      committed: { view: 'space', spaceId: 'space-b' },
      graph,
      mergeHomeAndDms: false,
    }),
    { view: 'space', spaceId: 'space-b' }
  );
});

test('intended context for DM routes follows the merged-into-Home setting', () => {
  const dms: RevealSidebarContext = { view: 'dms', spaceId: null };
  assert.deepEqual(
    intendedSidebarContext({
      pathname: '/dm/%40juno%3Aexample.org',
      committed: dms,
      graph,
      mergeHomeAndDms: false,
    }),
    dms
  );
  assert.deepEqual(
    intendedSidebarContext({
      pathname: '/dm/%40juno%3Aexample.org',
      committed: dms,
      graph,
      mergeHomeAndDms: true,
    }),
    { view: 'home', spaceId: null }
  );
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
