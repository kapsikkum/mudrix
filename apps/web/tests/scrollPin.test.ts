import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TimelinePinState } from '../src/app/features/timeline/scrollPin.ts';

test('reply/media growth does not release the bottom pin', () => {
  const pin = new TimelinePinState();
  pin.recordScroll(1000);
  pin.scroll(1000, 200, 1);
  assert.equal(pin.pinned, true);
});

test('upward input wins over a delayed bottom scroll event', () => {
  const pin = new TimelinePinState();
  pin.recordScroll(1000);
  pin.unpin();
  pin.scroll(1000, 0, 1);
  assert.equal(pin.pinned, false);
  pin.scroll(990, 10, 2);
  assert.equal(pin.pinned, false);
  pin.scroll(700, 300, 3);
  assert.equal(pin.pinned, false);
  pin.scroll(995, 5, 4);
  assert.equal(pin.pinned, true);
});

test('a reply jump releases a smooth pin immediately', () => {
  const pin = new TimelinePinState();
  pin.recordScroll(1000);
  pin.pin(true, 10);
  pin.unpin();
  pin.scroll(500, 500, 20);
  assert.equal(pin.pinned, false);
});

test('own height compensation cannot repin a reader near the bottom', () => {
  const pin = new TimelinePinState();
  pin.unpin();
  pin.recordScroll(995);
  pin.scroll(995, 5, 1);
  assert.equal(pin.pinned, false);
});

test('smooth scroll stays pinned until input interrupts it', () => {
  const pin = new TimelinePinState();
  pin.recordScroll(1000);
  pin.pin(true, 10);
  pin.scroll(900, 200, 20);
  assert.equal(pin.pinned, true);
  pin.interrupt();
  pin.scroll(800, 300, 30);
  assert.equal(pin.pinned, false);
  pin.pin(false, 40);
  assert.equal(pin.pinned, true);
});
