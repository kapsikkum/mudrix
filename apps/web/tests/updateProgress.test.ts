import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  aboutUpdateLabel,
  applyPendingKind,
  barPercent,
  type UpdateProgressState,
} from '../src/app/components/UpdateButton/updateProgress.ts';

const idle: UpdateProgressState = { percent: null, ready: false, linkReady: false };

test('the bar is empty while the size is unknown', () => {
  assert.equal(barPercent(null), 0);
  assert.equal(barPercent(undefined), 0);
  assert.equal(barPercent(Number.NaN), 0);
});

test('the bar follows the download and never leaves 0-100', () => {
  assert.equal(barPercent(0), 0);
  assert.equal(barPercent(42), 42);
  assert.equal(barPercent(100), 100);
  assert.equal(barPercent(120), 100);
  assert.equal(barPercent(-5), 0);
  assert.equal(barPercent(12.6), 13);
});

test('a download in progress labels the button before the spinner', () => {
  assert.equal(
    aboutUpdateLabel({ checking: true, upToDate: false, percent: 37, ready: false }),
    'downloading'
  );
});

test('without a percent the button says it is checking, then offers a check', () => {
  assert.equal(
    aboutUpdateLabel({ checking: true, upToDate: false, percent: null, ready: false }),
    'checking'
  );
  assert.equal(
    aboutUpdateLabel({ checking: false, upToDate: false, percent: null, ready: false }),
    'checkNow'
  );
});

test('reaching 100% of the bytes is not "Update now"', () => {
  // The shell reports the last percent before it finishes downloading and verifying;
  // only the pending kind that follows may offer the install.
  assert.equal(
    aboutUpdateLabel({ checking: true, upToDate: false, percent: 100, ready: false }),
    'downloading'
  );
});

test('a downloaded installer offers "Update now" instead of the progress label', () => {
  assert.equal(
    aboutUpdateLabel({ checking: false, upToDate: false, percent: null, ready: true }),
    'updateNow'
  );
  // Even if a stale 100% is still showing, the finished download wins.
  assert.equal(
    aboutUpdateLabel({ checking: true, upToDate: false, percent: 100, ready: true }),
    'updateNow'
  );
});

test('a release-link-only or Flatpak build never offers "Update now"', () => {
  for (const mode of ['manual', 'flatpak'] as const) {
    assert.equal(
      aboutUpdateLabel({ checking: false, upToDate: false, percent: null, ready: true, mode }),
      'checkNow'
    );
  }
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: null,
      ready: true,
      mode: 'selfManaged',
    }),
    'updateNow'
  );
});

test('an unknown mode still trusts a downloaded installer from the shell', () => {
  // The mode is fetched on mount and may lag (or fail); a shell-reported installer only
  // exists on self-managed builds, so it is authoritative on its own.
  assert.equal(
    aboutUpdateLabel({ checking: false, upToDate: false, percent: null, ready: true, mode: null }),
    'updateNow'
  );
});

test('the web offers "Update now" (a reload) only after its own check completed', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: null,
      ready: false,
      webRefreshReady: true,
    }),
    'updateNow'
  );
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: null,
      ready: false,
      webRefreshReady: false,
    }),
    'checkNow'
  );
});

test('installing wins over "Update now" and the download label, so a second click waits', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: 10,
      ready: true,
      installing: true,
    }),
    'installing'
  );
});

test('being up to date wins over everything else', () => {
  assert.equal(
    aboutUpdateLabel({ checking: true, upToDate: true, percent: 10, ready: false }),
    'upToDate'
  );
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: true,
      percent: null,
      ready: true,
      installing: true,
    }),
    'upToDate'
  );
});

test('only an installable pending kind makes the state ready', () => {
  assert.deepEqual(applyPendingKind({ ...idle, percent: 100 }, 'install'), {
    percent: null,
    ready: true,
    linkReady: false,
  });
  // A release link, however it landed (manual check, Linux background poll, reopened
  // About), is openable but installs nothing.
  assert.deepEqual(applyPendingKind({ ...idle, percent: 42 }, 'download'), {
    percent: null,
    ready: false,
    linkReady: true,
  });
});

test('reconciling with "none" keeps an in-flight background download visible', () => {
  // A check that lost the single-flight race to the background poll gets `ready` from the
  // shell while that poll is still downloading: nothing is pending yet, but the progress
  // must not blank.
  assert.deepEqual(applyPendingKind({ percent: 37, ready: false, linkReady: false }, 'none'), {
    percent: 37,
    ready: false,
    linkReady: false,
  });
  // And when nothing waits any more (the installer was taken), stale readiness clears.
  assert.deepEqual(applyPendingKind({ percent: null, ready: true, linkReady: false }, 'none'), {
    percent: null,
    ready: false,
    linkReady: false,
  });
});

test('each pending kind replaces the previous one', () => {
  const installed = applyPendingKind(idle, 'install');
  assert.deepEqual(applyPendingKind(installed, 'download'), {
    percent: null,
    ready: false,
    linkReady: true,
  });
  const linked = applyPendingKind(idle, 'download');
  assert.equal(linked.ready, false);
  assert.equal(applyPendingKind(linked, 'install').ready, true);
});
