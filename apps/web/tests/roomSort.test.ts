import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getRoomSortMode,
  sortByMode,
  sortRunsByMode,
  withRoomSortMode,
} from '../src/app/features/room/roomSort.ts';

interface Row {
  name: string;
  activity?: number | null;
  created?: number | null;
  depth?: number | null;
}

const keys = {
  activityOf: (r: Row) => r.activity,
  createdOf: (r: Row) => r.created,
  nameOf: (r: Row) => r.name,
};
const names = (rows: Row[]) => rows.map((r) => r.name);

test('an account that never picked a sort keeps the custom order', () => {
  assert.equal(getRoomSortMode(null), 'categorised');
  assert.equal(getRoomSortMode({ pinnedUsers: [] }), 'categorised');
  assert.equal(getRoomSortMode({ sort: 'sideways' }), 'categorised');
});

test('the sort picked on a phone is used', () => {
  assert.equal(getRoomSortMode({ sort: 'recent' }), 'recent');
  assert.equal(getRoomSortMode({ sort: 'oldest' }), 'oldest');
});

test('saving a sort keeps the other fields of the shared event', () => {
  assert.deepEqual(
    withRoomSortMode({ sort: 'recent', pinnedUsers: ['@a:x'], favouritesSection: false }, 'newest'),
    { sort: 'newest', pinnedUsers: ['@a:x'], favouritesSection: false }
  );
});

test('recent puts the latest activity first and rooms without any last', () => {
  const rows: Row[] = [
    { name: 'quiet', activity: null },
    { name: 'old', activity: 10 },
    { name: 'new', activity: 30 },
    { name: 'also-quiet' },
  ];
  assert.deepEqual(names(sortByMode(rows, 'recent', keys)), ['new', 'old', 'also-quiet', 'quiet']);
});

test('newest and oldest sort by creation', () => {
  const rows: Row[] = [
    { name: 'b', created: 2 },
    { name: 'a', created: 1 },
    { name: 'unknown', created: null },
    { name: 'c', created: 3 },
  ];
  assert.deepEqual(names(sortByMode(rows, 'newest', keys)), ['c', 'b', 'a', 'unknown']);
  assert.deepEqual(names(sortByMode(rows, 'oldest', keys)), ['a', 'b', 'c', 'unknown']);
});

test('categorised leaves the order alone', () => {
  const rows: Row[] = [
    { name: 'z', activity: 1 },
    { name: 'a', activity: 2 },
  ];
  assert.deepEqual(names(sortByMode(rows, 'categorised', keys)), ['z', 'a']);
});

test('runs are sorted on their own and headers stay put', () => {
  const rows: Row[] = [
    { name: 'r1', depth: 0, activity: 1 },
    { name: 'r2', depth: 0, activity: 5 },
    { name: 'Sub space', depth: null },
    { name: 's1', depth: 1, activity: 2 },
    { name: 's2', depth: 1, activity: 9 },
  ];
  assert.deepEqual(names(sortRunsByMode(rows, 'recent', (r) => r.depth ?? null, keys)), [
    'r2',
    'r1',
    'Sub space',
    's2',
    's1',
  ]);
});
