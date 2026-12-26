import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  aboutCheckResult,
  aboutUpdateLabel,
  applyActivity,
  applyPendingKind,
  applyProgress,
  applySnapshotIfCurrent,
  barPercent,
  isUpdateBusyError,
  toolbarClickAction,
  type UpdateProgressState,
} from '../src/app/components/UpdateButton/updateProgress.ts';

const idle: UpdateProgressState = { percent: null, ready: false, linkReady: false, activity: null };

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

test('shell activity marks downloading/checking/installing without any percent', () => {
  // Unknown-size download: percent stays null, activity is the only signal.
  const downloading = applyProgress(idle, { downloaded: 4096, total: null, percent: null });
  assert.equal(downloading.percent, null);
  assert.equal(downloading.activity, 'downloading');
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: null,
      ready: false,
      activity: 'downloading',
    }),
    'downloading'
  );
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: null,
      ready: false,
      activity: 'checking',
    }),
    'checking'
  );
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: null,
      ready: true,
      activity: 'installing',
    }),
    'installing'
  );
  assert.equal(applyActivity(downloading, null).activity, null);
});

test('reaching 100% of the bytes is not "Update now"', () => {
  // The shell reports the last percent before it finishes downloading and verifying;
  // only the pending kind that follows may offer the install.
  assert.equal(
    aboutUpdateLabel({ checking: true, upToDate: false, percent: 100, ready: false }),
    'downloading'
  );
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: 100,
      ready: false,
      activity: 'downloading',
    }),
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
    activity: null,
  });
  // A release link, however it landed (manual check, Linux background poll, reopened
  // About), is openable but installs nothing.
  assert.deepEqual(applyPendingKind({ ...idle, percent: 42 }, 'download'), {
    percent: null,
    ready: false,
    linkReady: true,
    activity: null,
  });
});

test('reconciling with "none" keeps an in-flight background download visible', () => {
  // A check that lost the single-flight race to the background poll gets `ready` from the
  // shell while that poll is still downloading: nothing is pending yet, but the progress
  // must not blank.
  assert.deepEqual(
    applyPendingKind(
      { percent: 37, ready: false, linkReady: false, activity: 'downloading' },
      'none'
    ),
    { percent: 37, ready: false, linkReady: false, activity: 'downloading' }
  );
  // And when nothing waits any more (the installer was taken), stale readiness clears —
  // while the install itself stays visible through activity.
  assert.deepEqual(
    applyPendingKind(
      { percent: null, ready: true, linkReady: false, activity: 'installing' },
      'none'
    ),
    { percent: null, ready: false, linkReady: false, activity: 'installing' }
  );
});

test('each pending kind replaces the previous one', () => {
  const installed = applyPendingKind(idle, 'install');
  assert.deepEqual(applyPendingKind(installed, 'download'), {
    percent: null,
    ready: false,
    linkReady: true,
    activity: null,
  });
  const linked = applyPendingKind(idle, 'download');
  assert.equal(linked.ready, false);
  assert.equal(applyPendingKind(linked, 'install').ready, true);
});

test('a snapshot applies pending and activity together', () => {
  assert.deepEqual(
    applySnapshotIfCurrent(
      { percent: 12, ready: false, linkReady: false, activity: 'downloading' },
      { pending: 'install', activity: null },
      3,
      3
    ),
    { percent: null, ready: true, linkReady: false, activity: null }
  );
});

test('a slow snapshot never overwrites a newer event', () => {
  // The snapshot was fetched at seq 3; an event (the install landing) bumped it to 4
  // while the fetch was in flight. Applying the stale snapshot would clear `ready`.
  const afterEvent: UpdateProgressState = {
    percent: null,
    ready: true,
    linkReady: false,
    activity: null,
  };
  const stale = { pending: 'none' as const, activity: 'checking' as const };
  assert.equal(applySnapshotIfCurrent(afterEvent, stale, 3, 4), afterEvent);
  // Same fetch, no event in between: it applies.
  assert.deepEqual(applySnapshotIfCurrent(afterEvent, stale, 4, 4), {
    percent: null,
    ready: false,
    linkReady: false,
    activity: 'checking',
  });
});

test('losing the shell operation lock is busy, never available', () => {
  assert.equal(aboutCheckResult('busy'), 'busy');
  assert.equal(aboutCheckResult('ready'), 'available');
  assert.equal(aboutCheckResult('available'), 'available');
  assert.equal(aboutCheckResult('upToDate'), 'upToDate');
});

test('the toolbar never reloads on desktop and never acts while busy', () => {
  const click = (over: Partial<Parameters<typeof toolbarClickAction>[0]>) =>
    toolbarClickAction({ desktop: true, ready: false, linkReady: false, busy: false, ...over });
  // Desktop with only a stale web signal: reconcile with the shell, never reload.
  assert.equal(click({}), 'reconcile');
  // Manual release link on desktop still opens via the shell install command.
  assert.equal(click({ linkReady: true }), 'install');
  assert.equal(click({ ready: true }), 'install');
  // Busy (background download, or an install started from About) blocks every action.
  assert.equal(click({ ready: true, busy: true }), 'none');
  assert.equal(click({ linkReady: true, busy: true }), 'none');
  // Web keeps its reload path, and busy blocks it there too.
  assert.equal(click({ desktop: false }), 'reload');
  assert.equal(click({ desktop: false, busy: true }), 'none');
});

test('only the exact shell busy error counts as busy, not a failed install', () => {
  assert.equal(isUpdateBusyError('update operation in progress'), true);
  assert.equal(isUpdateBusyError(new Error('update operation in progress')), true);
  assert.equal(isUpdateBusyError(new Error('no update')), false);
  assert.equal(isUpdateBusyError(undefined), false);
});
