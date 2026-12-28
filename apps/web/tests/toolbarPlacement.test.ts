import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shouldPlaceActionsBelowRow } from '../src/app/features/timeline/message/toolbarPlacement.ts';

test('a row well below the top of the timeline keeps its toolbar above it', () => {
  assert.equal(shouldPlaceActionsBelowRow(400, 100), false);
});

test('a row at the very top of the timeline flips its toolbar below the row', () => {
  // The toolbar sits 30px above the row; with less than the clearance to the container top it
  // would be clipped under the header.
  assert.equal(shouldPlaceActionsBelowRow(100, 100), true);
  assert.equal(shouldPlaceActionsBelowRow(120, 100), true);
});

test('exactly the clearance is enough room above the row', () => {
  assert.equal(shouldPlaceActionsBelowRow(136, 100), false);
});
