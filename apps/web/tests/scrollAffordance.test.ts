import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasMoreBelow } from '../src/app/components/Dialog/scrollAffordance.ts';

test('content taller than the view has more below at the top', () => {
  assert.equal(hasMoreBelow({ scrollTop: 0, clientHeight: 200, scrollHeight: 600 }), true);
});

test('scrolled to the bottom, nothing is below', () => {
  assert.equal(hasMoreBelow({ scrollTop: 400, clientHeight: 200, scrollHeight: 600 }), false);
});

test('content that fits shows no affordance', () => {
  assert.equal(hasMoreBelow({ scrollTop: 0, clientHeight: 200, scrollHeight: 200 }), false);
  assert.equal(hasMoreBelow({ scrollTop: 0, clientHeight: 200, scrollHeight: 150 }), false);
});

test('sub-pixel slack at the bottom counts as the bottom', () => {
  assert.equal(hasMoreBelow({ scrollTop: 398, clientHeight: 200, scrollHeight: 600 }), false);
  assert.equal(hasMoreBelow({ scrollTop: 390, clientHeight: 200, scrollHeight: 600 }), true);
});

test('a wider tolerance hides the affordance sooner', () => {
  const metrics = { scrollTop: 380, clientHeight: 200, scrollHeight: 600 };
  assert.equal(hasMoreBelow(metrics), true);
  assert.equal(hasMoreBelow(metrics, 24), false);
});
