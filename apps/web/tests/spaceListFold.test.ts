import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  collectSpaceItems,
  MAX_SPACE_INDENT,
  type CollectSpaceItemsOptions,
  type SpaceTreeItem,
} from '../src/app/pages/client/spaceListFold.ts';
import type {
  HierarchyItem,
  HierarchyRoomItem,
  HierarchySpaceItem,
} from '../src/app/features/room/useSpaceHierarchy.ts';

const ROOT = '!space:example.org';

const header = (id: string, depth: number, isRoot = false): HierarchySpaceItem =>
  ({
    kind: 'space',
    roomId: id,
    categoryKey: `key:${id}`,
    name: id,
    avatarMxc: null,
    isRoot,
    depth,
  }) as HierarchySpaceItem;

const room = (id: string, depth: number, parent = ROOT): HierarchyRoomItem =>
  ({
    kind: 'room',
    roomId: id,
    parentSpaceId: parent,
    categoryKey: `key:${parent}`,
    entry: { roomId: id, name: id },
    depth,
  }) as HierarchyRoomItem;

/** Root with one room, a sub-space with one room, and a sub-space inside it with two rooms */
const nested = (): HierarchyItem[] => [
  header(ROOT, 0, true),
  room('general', 1),
  header('outer', 1),
  room('outer-room', 2, 'outer'),
  header('inner', 2),
  room('inner-read', 3, 'inner'),
  room('inner-unread', 3, 'inner'),
];

const options = (
  closed: string[] = [],
  kept: string[] = [],
  rest: Partial<CollectSpaceItemsOptions> = {}
): CollectSpaceItemsOptions => ({
  isCollapsed: (key) => closed.includes(key),
  keepRoom: (item) => kept.includes(item.roomId),
  hideRootHeader: false,
  modernList: false,
  ...rest,
});

const label = (it: SpaceTreeItem): string =>
  `${it.kind === 'header' ? '#' : ''}${it.item.roomId}${it.kind === 'room' && it.compact ? '*' : ''}`;
const labels = (items: SpaceTreeItem[]): string[] => items.map(label);

test('everything open lists the whole tree in order', () => {
  assert.deepEqual(labels(collectSpaceItems(nested(), options())), [
    `#${ROOT}`,
    'general',
    '#outer',
    'outer-room',
    '#inner',
    'inner-read',
    'inner-unread',
  ]);
});

test('a folded sub-space hides the sub-space inside it and its read rooms', () => {
  assert.deepEqual(labels(collectSpaceItems(nested(), options(['key:outer']))), [
    `#${ROOT}`,
    'general',
    '#outer',
  ]);
});

test('a kept room of a nested sub-space stays listed, compact, under the folded parent', () => {
  const items = collectSpaceItems(nested(), options(['key:outer'], ['inner-unread']));
  assert.deepEqual(labels(items), [`#${ROOT}`, 'general', '#outer', 'inner-unread*']);
  // Its own heading is hidden, so it lines up with the folded heading instead of stepping in
  assert.equal(items.at(-1)?.indent, undefined);
});

test('the nested sub-space being open does not bring its rooms back under a folded parent', () => {
  // Before, an open sub-space kept all of its rooms listed while the one around it was folded
  const items = collectSpaceItems(nested(), options(['key:outer'], ['outer-room']));
  assert.deepEqual(labels(items), [`#${ROOT}`, 'general', '#outer', 'outer-room*']);
});

test('an open sub-space keeps a folded one inside it, without its read rooms', () => {
  assert.deepEqual(labels(collectSpaceItems(nested(), options(['key:inner'], ['inner-unread']))), [
    `#${ROOT}`,
    'general',
    '#outer',
    'outer-room',
    '#inner',
    'inner-unread*',
  ]);
});

test('folding the root heading hides only the rooms of the space itself', () => {
  // "Rooms" is listed beside the sub-spaces, not above them
  const items = collectSpaceItems(nested(), options([`key:${ROOT}`], ['inner-unread']));
  assert.deepEqual(labels(items), [
    `#${ROOT}`,
    '#outer',
    'outer-room',
    '#inner',
    'inner-read',
    'inner-unread',
  ]);
  assert.equal(items.find((it) => it.item.roomId === 'inner')?.indent, 1);
});

test('a root without a heading is never folded', () => {
  const closed = [`key:${ROOT}`];
  assert.deepEqual(
    labels(collectSpaceItems([header(ROOT, 0, true), room('general', 1)], options(closed))),
    [`#${ROOT}`]
  );
  assert.deepEqual(
    labels(
      collectSpaceItems(
        [header(ROOT, 0, true), room('general', 1)],
        options(closed, [], { hideRootHeader: true, modernList: true })
      )
    ),
    [`#${ROOT}`, 'general']
  );
});

test('a folded empty category is listed in Modern only', () => {
  const list = [header('empty', 1)];
  assert.deepEqual(labels(collectSpaceItems(list, options(['key:empty']))), []);
  assert.deepEqual(
    labels(collectSpaceItems(list, options(['key:empty'], [], { modernList: true }))),
    ['#empty']
  );
});

test('each level below the first sub-space steps in once, up to the cap', () => {
  const list: HierarchyItem[] = [header(ROOT, 0, true), room('general', 1)];
  for (let depth = 1; depth <= 8; depth += 1) {
    list.push(header(`s${depth}`, depth), room(`r${depth}`, depth + 1, `s${depth}`));
  }
  const indents = new Map(
    collectSpaceItems(list, options()).map((it) => [label(it), it.indent ?? 0])
  );
  assert.equal(indents.get(`#${ROOT}`), 0);
  assert.equal(indents.get('general'), 0);
  assert.equal(indents.get('#s1'), 0);
  assert.equal(indents.get('r1'), 0);
  assert.equal(indents.get('#s2'), 1);
  assert.equal(indents.get('r2'), 1);
  assert.equal(indents.get('#s3'), 2);
  assert.equal(indents.get('r3'), 2);
  assert.equal(indents.get('#s5'), MAX_SPACE_INDENT);
  assert.equal(indents.get('#s8'), MAX_SPACE_INDENT);
  assert.equal(indents.get('r8'), MAX_SPACE_INDENT);
});

test('a kept room under a folded nested sub-space steps in with that sub-space', () => {
  const items = collectSpaceItems(nested(), options(['key:inner'], ['inner-unread']));
  assert.equal(items.find((it) => it.item.roomId === 'inner')?.indent, 1);
  assert.equal(items.find((it) => it.item.roomId === 'inner-unread')?.indent, 1);
});
