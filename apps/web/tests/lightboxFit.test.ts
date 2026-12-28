import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  lightboxMaxHeight,
  lightboxReserves,
} from '../src/app/components/MediaLightbox/lightboxFit.ts';

test('at 1300x800 the fitted picture clears the close button and the one-row toolbar', () => {
  // Close button ends at y=56; the toolbar (24px from the bottom, ~42px tall) starts at y=734.
  const reserves = lightboxReserves(800, 734, 56);
  assert.deepEqual(reserves, { top: 64, bottom: 74 });
  assert.equal(lightboxMaxHeight(800, reserves), 662);
});

test('at 1024x600 with the thumbnail strip the reserve grows to the toolbar top edge', () => {
  // Strip is 68px; the toolbar sits 12px above it and is ~42px tall, so its top is at y=478.
  const reserves = lightboxReserves(600, 478, 56);
  assert.deepEqual(reserves, { top: 64, bottom: 130 });
  assert.equal(lightboxMaxHeight(600, reserves), 406);
});

test('at 320px wide the wrapped toolbar reserves its real, taller height', () => {
  // A wrapped toolbar ~100px tall starting 12px from the bottom of a 568px viewport.
  const reserves = lightboxReserves(568, 456, 56);
  assert.equal(reserves.bottom, 120);
  assert.equal(lightboxMaxHeight(568, reserves), 384);
});

test('unmeasured chrome falls back to the default reserves', () => {
  assert.deepEqual(lightboxReserves(800, null, null), { top: 64, bottom: 76 });
});

test('a tiny viewport still leaves a usable picture height', () => {
  assert.equal(lightboxMaxHeight(200, { top: 64, bottom: 130 }), 160);
});
