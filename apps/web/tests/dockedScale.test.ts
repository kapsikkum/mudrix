import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DOCKED_BUBBLE,
  DOCKED_VIDEO,
  dockedScale,
} from '../src/app/features/calls/stage/dockedScale.ts';

test('a few people in a docked call keep their full size', () => {
  assert.equal(dockedScale([DOCKED_BUBBLE, DOCKED_BUBBLE], { width: 846, height: 313 }), 1);
  assert.equal(dockedScale([DOCKED_VIDEO], { width: 846, height: 313 }), 1);
});

test('two videos and two people shrink into one row instead of being cut off in two', () => {
  const items = [DOCKED_VIDEO, DOCKED_BUBBLE, DOCKED_BUBBLE, DOCKED_VIDEO];
  const scale = dockedScale(items, { width: 846, height: 313 });
  assert.ok(scale > 0.75 && scale < 0.83, String(scale));
});

test('a lower area shrinks them, down to a size still worth looking at', () => {
  assert.ok(dockedScale([DOCKED_VIDEO], { width: 846, height: 100 }) <= 0.5);
  assert.equal(dockedScale(Array(200).fill(DOCKED_VIDEO), { width: 300, height: 100 }), 0.25);
  assert.equal(dockedScale([DOCKED_VIDEO], { width: 0, height: 0 }), 1);
});
