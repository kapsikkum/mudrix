import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildHierarchyItems,
  type HierarchyBuildDeps,
  type HierarchyItem,
  type HierarchyRoomItem,
  type HierarchySpaceItem,
} from '../src/app/features/room/spaceHierarchyTree.ts';
import {
  collectSpaceItems,
  type CollectSpaceItemsOptions,
} from '../src/app/pages/client/spaceListFold.ts';

const ROOT = '!root:example.org';
const A = '!a:example.org';
const B = '!b:example.org';
const L = '!l:example.org';
const R = '!r:example.org';
const D = '!d:example.org';

interface FakeOptions {
  spaces?: string[];
  joined?: string[];
  rooms?: string[];
  includeEmpty?: boolean;
}

const build = (
  children: Record<string, string[]>,
  opts: FakeOptions = {},
  onChildIds: (id: string) => void = () => {}
): HierarchyItem[] => {
  const spaces = new Set(opts.spaces ?? []);
  const joined = new Set(opts.joined ?? opts.spaces ?? []);
  const rooms = new Set(opts.rooms ?? []);
  const deps: HierarchyBuildDeps = {
    childIds: (id) => {
      onChildIds(id);
      return children[id] ?? [];
    },
    isSpace: (id) => spaces.has(id),
    isJoinedSpace: (id) => joined.has(id),
    includeEmpty: opts.includeEmpty ?? false,
    roomItem: (roomId, parentSpaceId, categoryKey, depth) =>
      rooms.has(roomId)
        ? ({
            kind: 'room',
            roomId,
            parentSpaceId,
            categoryKey,
            entry: { roomId, name: roomId },
            depth,
          } as HierarchyRoomItem)
        : null,
    spaceHeader: (spaceId, categoryKey, depth, isRoot) => ({
      kind: 'space',
      roomId: spaceId,
      categoryKey,
      name: spaceId,
      avatarMxc: null,
      unread: { mentions: 0, unread: false },
      isRoot,
      depth,
    }),
  };
  return buildHierarchyItems(ROOT, deps);
};

const labels = (items: readonly HierarchyItem[]): string[] =>
  items.map((it) => `${it.kind === 'space' ? '#' : ''}${it.roomId}`);

const count = (items: readonly HierarchyItem[], id: string): number =>
  items.filter((it) => it.roomId === id).length;

test('normal nesting keeps the existing order, depths and category keys', () => {
  // Space children listed before rooms still emit the parent's rooms first.
  const items = build(
    { [ROOT]: [A, 'general'], [A]: [B, 'a-room'], [B]: ['b-room'] },
    { spaces: [ROOT, A, B], rooms: ['general', 'a-room', 'b-room'] }
  );
  assert.deepEqual(labels(items), [`#${ROOT}`, 'general', `#${A}`, 'a-room', `#${B}`, 'b-room']);
  assert.deepEqual(
    items.map((it) => it.depth),
    [0, 1, 1, 2, 2, 3]
  );
  const bRoom = items.find((it) => it.roomId === 'b-room');
  assert.equal(bRoom?.kind, 'room');
  if (bRoom?.kind === 'room') {
    assert.equal(bRoom.parentSpaceId, B);
    assert.equal(bRoom.categoryKey, `${ROOT}::${ROOT}::${A}::${B}`);
  }
});

test('self-child spaces are dropped, not recursed into', () => {
  const items = build(
    { [ROOT]: [ROOT, A, 'general'], [A]: [A, 'a-room'] },
    { spaces: [ROOT, A], rooms: ['general', 'a-room'] }
  );
  assert.deepEqual(labels(items), [`#${ROOT}`, 'general', `#${A}`, 'a-room']);
  assert.equal(count(items, ROOT), 1);
  assert.equal(count(items, A), 1);
});

test('direct cycle back to the root terminates and does not repeat the root', () => {
  const items = build(
    { [ROOT]: [A, 'general'], [A]: [ROOT, 'a-room'] },
    { spaces: [ROOT, A], rooms: ['general', 'a-room'] }
  );
  assert.deepEqual(labels(items), [`#${ROOT}`, 'general', `#${A}`, 'a-room']);
  assert.equal(count(items, ROOT), 1);
});

test('indirect cycle A->B->A terminates, drops the back-edge, keeps both spaces and their rooms', () => {
  const items = build(
    { [ROOT]: [A, 'general'], [A]: [B, 'a-room'], [B]: [A, 'b-room'] },
    { spaces: [ROOT, A, B], rooms: ['general', 'a-room', 'b-room'] }
  );
  assert.deepEqual(labels(items), [`#${ROOT}`, 'general', `#${A}`, 'a-room', `#${B}`, 'b-room']);
  assert.equal(count(items, A), 1);
  assert.equal(count(items, B), 1);
});

test('diamond: the shared space is visited under each parent, its room claimed once', () => {
  const children = {
    [ROOT]: [L, R],
    [L]: [D, 'l-room'],
    [R]: [D, 'r-room'],
    [D]: ['shared-room'],
  };
  const opts = { spaces: [ROOT, L, R, D], rooms: ['l-room', 'r-room', 'shared-room'] };
  // Per-path guard: R's branch still runs, so r-room appears; D's room is
  // claimed under L, leaving the second D empty and therefore unlisted.
  const items = build(children, opts);
  assert.deepEqual(labels(items), [`#${L}`, 'l-room', `#${D}`, 'shared-room', `#${R}`, 'r-room']);
  assert.equal(count(items, 'shared-room'), 1);

  // With empty categories kept, the diamond shows D under both parents,
  // under distinct (path-based) category keys.
  const withEmpty = build(children, { ...opts, includeEmpty: true });
  assert.deepEqual(labels(withEmpty), [
    `#${ROOT}`,
    `#${L}`,
    'l-room',
    `#${D}`,
    'shared-room',
    `#${R}`,
    'r-room',
    `#${D}`,
  ]);
  const dKeys = withEmpty
    .filter((it) => it.kind === 'space' && it.roomId === D)
    .map((it) => it.categoryKey);
  assert.deepEqual(dKeys, [`${ROOT}::${ROOT}::${L}::${D}`, `${ROOT}::${ROOT}::${R}::${D}`]);
  assert.equal(count(withEmpty, 'shared-room'), 1);
});

test('layers of shared spaces expand each space once, not once per path', () => {
  const layers = 16;
  const spaces = [ROOT];
  const children: Record<string, string[]> = {};
  let parents = [ROOT];
  for (let layer = 0; layer < layers; layer++) {
    const next = [`!l${layer}a:example.org`, `!l${layer}b:example.org`];
    for (const parent of parents) children[parent] = next;
    spaces.push(...next);
    parents = next;
  }
  let lookups = 0;
  const items = build(children, { spaces }, () => lookups++);
  assert.deepEqual(items, []);
  assert.equal(lookups, spaces.length);

  // The shared space still shows under each parent, without its sub-spaces repeated.
  lookups = 0;
  const withEmpty = build(children, { spaces, includeEmpty: true }, () => lookups++);
  assert.equal(lookups, spaces.length);
  assert.equal(count(withEmpty, '!l15a:example.org'), 2);
  assert.equal(count(withEmpty, '!l0a:example.org'), 1);
});

test('a shared space under an unjoined parent still lists its rooms under a joined one', () => {
  const items = build(
    { [ROOT]: [L, R], [L]: [D], [R]: [D], [D]: ['shared-room'] },
    { spaces: [ROOT, L, R, D], joined: [ROOT, R, D], rooms: ['shared-room'] }
  );
  assert.deepEqual(labels(items), [`#${R}`, `#${D}`, 'shared-room']);
});

const foldOptions = (closed: string[] = []): CollectSpaceItemsOptions => ({
  isCollapsed: (key) => closed.includes(key),
  keepRoom: () => false,
  hideRootHeader: false,
  modernList: false,
});

test('fold path over a cycle-guarded hierarchy terminates with the same rows', () => {
  const items = build(
    { [ROOT]: [A, 'general'], [A]: [B, 'a-room'], [B]: [A, 'b-room'] },
    { spaces: [ROOT, A, B], rooms: ['general', 'a-room', 'b-room'] }
  );
  assert.deepEqual(
    collectSpaceItems(items, foldOptions()).map((it) => it.item.roomId),
    labels(items).map((label) => label.replace(/^#/, ''))
  );
  // Folding B hides its room only; the cycle back-edge is already gone.
  const folded = collectSpaceItems(items, foldOptions([`${ROOT}::${ROOT}::${A}::${B}`]));
  assert.deepEqual(
    folded.map((it) => `${it.kind === 'header' ? '#' : ''}${it.item.roomId}`),
    [`#${ROOT}`, 'general', `#${A}`, 'a-room', `#${B}`]
  );
});

test('fold path terminates on a legacy cycle-shaped flat list with repeated headings', () => {
  // collectSpaceItems walks a finite flat list; repeated space ids at
  // increasing depth are listed as given and never loop.
  const header = (id: string, depth: number): HierarchySpaceItem =>
    ({
      kind: 'space',
      roomId: id,
      categoryKey: `key:${id}:${depth}`,
      name: id,
      avatarMxc: null,
      unread: { mentions: 0, unread: false },
      isRoot: id === ROOT,
      depth,
    }) as HierarchySpaceItem;
  const room = (id: string, depth: number, parent: string): HierarchyRoomItem =>
    ({
      kind: 'room',
      roomId: id,
      parentSpaceId: parent,
      categoryKey: `key:${parent}`,
      entry: { roomId: id, name: id },
      depth,
    }) as HierarchyRoomItem;
  const list: HierarchyItem[] = [
    header(ROOT, 0),
    room('general', 1, ROOT),
    header(A, 1),
    room('a-room', 2, A),
    header(B, 2),
    room('b-room', 3, B),
    header(A, 3),
    room('a-room-again', 4, A),
  ];
  const folded = collectSpaceItems(list, foldOptions());
  assert.deepEqual(
    folded.map((it) => `${it.kind === 'header' ? '#' : ''}${it.item.roomId}`),
    [`#${ROOT}`, 'general', `#${A}`, 'a-room', `#${B}`, 'b-room', `#${A}`, 'a-room-again']
  );
});
