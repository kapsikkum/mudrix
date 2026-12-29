import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releasedInPlace } from '../src/app/pages/client/dragClick.ts';

const row = { left: 0, right: 200, top: 100, bottom: 140, width: 200, height: 40 };
const drop = (x: number, y: number, activatorEvent: unknown = { clientX: 20, clientY: 120 }) =>
  releasedInPlace({
    activatorEvent,
    active: { rect: { current: { initial: row } } },
    delta: { x, y },
  } as unknown as Parameters<typeof releasedInPlace>[0]);

test('a mouse that slipped within the row clicked it', () => {
  assert.equal(drop(12, 3), true);
  assert.equal(drop(150, -15), true);
});

test('letting go outside the row is a drag', () => {
  assert.equal(drop(0, 25), false);
  assert.equal(drop(-30, 0), false);
});

test('a held finger is not a click', () => {
  assert.equal(drop(0, 0, { touches: [] }), false);
});
