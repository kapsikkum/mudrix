import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flatpakUpdateView } from '../src/app/features/settings/about/flatpakUpdate.ts';

const managed = { button: null, percent: null, message: 'managed', busy: false };

test('a shell that says nothing keeps the plain software-center line', () => {
  assert.deepEqual(flatpakUpdateView(null), managed);
  assert.deepEqual(flatpakUpdateView({ status: 'unavailable' }), managed);
});

test('an up to date Flatpak offers nothing to install', () => {
  assert.deepEqual(flatpakUpdateView({ status: 'upToDate' }), managed);
});

test('a waiting update offers Update now', () => {
  assert.deepEqual(flatpakUpdateView({ status: 'available' }), {
    button: 'updateNow',
    percent: null,
    message: 'available',
    busy: false,
  });
});

test('an install in progress shows its percent on a busy button', () => {
  assert.deepEqual(flatpakUpdateView({ status: 'installing', percent: 37 }), {
    button: 'installing',
    percent: 37,
    message: 'available',
    busy: true,
  });
});

test('an install of unknown size has no percent', () => {
  const view = flatpakUpdateView({ status: 'installing', percent: null });
  assert.equal(view.button, 'installing');
  assert.equal(view.percent, null);
  assert.equal(view.busy, true);
  assert.equal(flatpakUpdateView({ status: 'installing', percent: Number.NaN }).percent, null);
});

test('at 100 percent it is still installing until the shell says installed', () => {
  const view = flatpakUpdateView({ status: 'installing', percent: 100 });
  assert.equal(view.button, 'installing');
  assert.equal(view.percent, 100);
  assert.equal(view.busy, true);
});

test('the percent is whole and never leaves 0-100', () => {
  assert.equal(flatpakUpdateView({ status: 'installing', percent: 12.6 }).percent, 13);
  assert.equal(flatpakUpdateView({ status: 'installing', percent: 120 }).percent, 100);
  assert.equal(flatpakUpdateView({ status: 'installing', percent: -5 }).percent, 0);
});

test('an installed update asks for a quit in text, with no button', () => {
  assert.deepEqual(flatpakUpdateView({ status: 'installed' }), {
    button: null,
    percent: null,
    message: 'installed',
    busy: false,
  });
});

test('a failed install offers a retry and the way to install by hand', () => {
  assert.deepEqual(flatpakUpdateView({ status: 'failed', message: 'no network' }), {
    button: 'updateNow',
    percent: null,
    message: 'failed',
    busy: false,
  });
});
