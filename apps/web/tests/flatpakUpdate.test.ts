import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyFlatpakSnapshot,
  canInstallFlatpak,
  flatpakUpdateView,
  reconciledFlatpakSnapshot,
} from '../src/app/features/settings/about/flatpakUpdate.ts';

const managed = { button: null, percent: null, message: 'managed', busy: false };

test('a shell that says nothing keeps the plain software-center line', () => {
  assert.deepEqual(flatpakUpdateView(null), managed);
  assert.deepEqual(flatpakUpdateView({ status: 'unavailable' }), managed);
});

test('an up to date Flatpak offers a check instead of pointing at the software center', () => {
  assert.deepEqual(flatpakUpdateView({ status: 'upToDate' }), {
    button: 'check',
    percent: null,
    message: null,
    busy: false,
  });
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

const at = (revision: number, update: FlatpakUpdateState): FlatpakUpdateSnapshot => ({
  revision,
  update,
});

test('only strictly newer snapshots apply, from events or fetches alike', () => {
  const available = at(2, { status: 'available' });
  // A remount starts from nothing: the first snapshot (even revision 0) applies.
  assert.equal(applyFlatpakSnapshot(null, at(0, { status: 'unavailable' })).revision, 0);
  assert.equal(applyFlatpakSnapshot(null, available), available);
  // Equal and older revisions are dropped whole — identity, not a copy.
  assert.equal(applyFlatpakSnapshot(available, at(2, { status: 'installed' })), available);
  assert.equal(applyFlatpakSnapshot(available, at(1, { status: 'upToDate' })), available);
  assert.equal(
    applyFlatpakSnapshot(available, at(3, { status: 'installed' })).update.status,
    'installed'
  );
});

test('a fetch resolving after a newer event cannot resurrect the old state', () => {
  // The mount race: subscribe, an install finishes (event revision 5), then the
  // replayed/fetch snapshot (revision 4, taken earlier) resolves. Dropped whole.
  const installed = at(5, { status: 'installed' });
  const staleFetch = at(4, { status: 'available' });
  assert.equal(applyFlatpakSnapshot(installed, staleFetch), installed);
  assert.deepEqual(flatpakUpdateView(applyFlatpakSnapshot(installed, staleFetch).update), {
    button: null,
    percent: null,
    message: 'installed',
    busy: false,
  });
});

test('installing at 100 percent stays busy until the shell acknowledges Done', () => {
  // Percent is progress only; `installed` (the shell's Done) is the end of the install.
  const almost = at(7, { status: 'installing', percent: 100 });
  assert.deepEqual(flatpakUpdateView(almost.update), {
    button: 'installing',
    percent: 100,
    message: 'available',
    busy: true,
  });
  const done = at(8, { status: 'installed' });
  assert.equal(applyFlatpakSnapshot(almost, done).update.status, 'installed');
});

test('reconciling replaces the optimistic installing at the same revision only', () => {
  // The click optimistically shows installing at the revision it started from; the
  // shell then refuses (nothing to install): its same-revision word replaces it.
  const optimistic = at(3, { status: 'installing', percent: null });
  const refused = at(3, { status: 'available' });
  assert.equal(reconciledFlatpakSnapshot(optimistic, refused), refused);
  // …but a newer event that landed meanwhile (the install really finished) wins over
  // an older reconcile answer.
  const finished = at(4, { status: 'installed' });
  assert.equal(reconciledFlatpakSnapshot(finished, refused), finished);
  // …and plain event/fetch application still drops the equal revision entirely.
  assert.equal(applyFlatpakSnapshot(optimistic, refused), optimistic);
});

test('only available updates and retryable failures may start an install', () => {
  assert.equal(canInstallFlatpak(null), false);
  assert.equal(canInstallFlatpak({ status: 'unavailable' }), false);
  assert.equal(canInstallFlatpak({ status: 'upToDate' }), false);
  assert.equal(canInstallFlatpak({ status: 'available' }), true);
  assert.equal(canInstallFlatpak({ status: 'installing', percent: null }), false);
  assert.equal(canInstallFlatpak({ status: 'installing', percent: 100 }), false);
  assert.equal(canInstallFlatpak({ status: 'installed' }), false);
  assert.equal(canInstallFlatpak({ status: 'failed', message: 'no space', retryable: true }), true);
  assert.equal(
    canInstallFlatpak({ status: 'failed', message: 'lost portal', retryable: false }),
    false
  );
});

test('no pending update or a failure replaces installing on reopen', () => {
  const empty = at(9, { status: 'upToDate' });
  assert.equal(flatpakUpdateView(empty.update).button, 'check');
  assert.equal(canInstallFlatpak(empty.update), false);
  const failed = at(10, { status: 'failed', message: 'no network', retryable: true });
  assert.equal(flatpakUpdateView(failed.update).button, 'updateNow');
  assert.equal(canInstallFlatpak(failed.update), true);
});

test('a failed install offers a retry and the way to install by hand', () => {
  assert.deepEqual(
    flatpakUpdateView({ status: 'failed', message: 'no network', retryable: true }),
    {
      button: 'updateNow',
      percent: null,
      message: 'failed',
      busy: false,
    }
  );
});

test('a lost portal gives manual update guidance without a dead retry button', () => {
  assert.deepEqual(
    flatpakUpdateView({ status: 'failed', message: 'lost portal', retryable: false }),
    {
      button: null,
      percent: null,
      message: 'failed',
      busy: false,
    }
  );
});
