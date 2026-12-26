import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  aboutCheckResult,
  aboutUpdateLabel,
  applySnapshot,
  barPercent,
  isUpdateBusyError,
  toolbarClickAction,
  type UpdateProgressState,
} from '../src/app/components/UpdateButton/updateProgress.ts';

type Snapshot = {
  revision: number;
  pending: 'none' | 'download' | 'install';
  activity: 'checking' | 'downloading' | 'installing' | null;
  progress: { downloaded: number; total: number | null; percent: number | null } | null;
};

const snap = (
  revision: number,
  pending: Snapshot['pending'],
  activity: Snapshot['activity'],
  progress: Snapshot['progress'] = null
): Snapshot => ({ revision, pending, activity, progress });

const idle: UpdateProgressState = {
  revision: -1,
  percent: null,
  ready: false,
  linkReady: false,
  activity: null,
};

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

test('shell activity marks downloading/checking/installing at an unknown size', () => {
  // Unknown-size download: percent null in every snapshot, activity is the signal.
  const downloading = applySnapshot(
    idle,
    snap(1, 'none', 'downloading', {
      downloaded: 4096,
      total: null,
      percent: null,
    })
  );
  assert.equal(downloading.percent, null);
  assert.equal(downloading.activity, 'downloading');
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: downloading.percent,
      ready: downloading.ready,
      activity: downloading.activity,
    }),
    'downloading'
  );
  const checking = applySnapshot(downloading, snap(2, 'none', 'checking'));
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: checking.percent,
      ready: checking.ready,
      activity: checking.activity,
    }),
    'checking'
  );
  const installing = applySnapshot(checking, snap(3, 'none', 'installing'));
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: installing.percent,
      ready: installing.ready,
      activity: installing.activity,
    }),
    'installing'
  );
});

test('reaching 100% of the bytes is not "Update now"', () => {
  // Verified readiness only arrives as a later `install` pending snapshot.
  const at100 = applySnapshot(
    idle,
    snap(1, 'none', 'downloading', {
      downloaded: 100,
      total: 100,
      percent: 100,
    })
  );
  assert.equal(at100.ready, false);
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: at100.percent,
      ready: at100.ready,
      activity: at100.activity,
    }),
    'downloading'
  );
  const verified = applySnapshot(at100, snap(2, 'install', null));
  assert.equal(verified.ready, true);
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: verified.percent,
      ready: verified.ready,
      activity: verified.activity,
    }),
    'updateNow'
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

test('only an installable pending snapshot makes the state ready', () => {
  assert.deepEqual(applySnapshot(idle, snap(1, 'install', null)), {
    revision: 1,
    percent: null,
    ready: true,
    linkReady: false,
    activity: null,
  });
  // A release link, however it landed (manual check, Linux background poll, reopened
  // About), is openable but installs nothing.
  assert.deepEqual(applySnapshot(idle, snap(1, 'download', null)), {
    revision: 1,
    percent: null,
    ready: false,
    linkReady: true,
    activity: null,
  });
});

test('mounting mid-download with a link waiting lands busy, never idle-clickable', () => {
  // The mount replay is one snapshot carrying every field: the pre-existing link must
  // not be presented without the downloading that is upgrading it.
  const mounted = applySnapshot(
    idle,
    snap(9, 'download', 'downloading', { downloaded: 42, total: 100, percent: 42 })
  );
  assert.deepEqual(mounted, {
    revision: 9,
    percent: 42,
    ready: false,
    linkReady: true,
    activity: 'downloading',
  });
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: mounted.percent,
      ready: mounted.ready,
      activity: mounted.activity,
    }),
    'downloading'
  );
  assert.equal(
    toolbarClickAction({
      desktop: true,
      ready: mounted.ready,
      linkReady: mounted.linkReady,
      busy: mounted.activity !== null,
    }),
    'none'
  );
});

test('an install-ready snapshot arriving mid-activity keeps both facts until idle', () => {
  // One snapshot carries pending+activity together: ready now, still finishing the
  // operation — the next revision settles it. No fragment can split the difference.
  const landed = applySnapshot(
    idle,
    snap(4, 'install', 'downloading', { downloaded: 100, total: 100, percent: 100 })
  );
  assert.equal(landed.ready, true);
  assert.equal(landed.activity, 'downloading');
  assert.equal(landed.percent, 100);
  const settled = applySnapshot(landed, snap(5, 'install', null));
  assert.deepEqual(settled, {
    revision: 5,
    percent: null,
    ready: true,
    linkReady: false,
    activity: null,
  });
});

test('out-of-order and duplicate snapshots never overwrite newer state', () => {
  const current = applySnapshot(idle, snap(6, 'install', null));
  assert.equal(current.ready, true);
  // A fetch started before the install landed resolves late with an older revision:
  // dropped whole, by identity.
  const staleFetch = snap(5, 'download', 'downloading', {
    downloaded: 42,
    total: 100,
    percent: 42,
  });
  assert.equal(applySnapshot(current, staleFetch), current);
  // The same revision again (event + mount replay of the same state): also dropped.
  assert.equal(applySnapshot(current, snap(6, 'install', null)), current);
  // A genuinely newer snapshot still applies.
  const idleAgain = applySnapshot(current, snap(7, 'none', 'checking'));
  assert.equal(idleAgain.revision, 7);
  assert.equal(idleAgain.ready, false);
  assert.equal(idleAgain.activity, 'checking');
});

test('a failed install restores readiness at a newer revision (retry)', () => {
  const ready1 = applySnapshot(idle, snap(1, 'install', null));
  const taken = applySnapshot(ready1, snap(2, 'none', 'installing'));
  assert.equal(taken.ready, false);
  assert.equal(taken.activity, 'installing');
  const restored = applySnapshot(taken, snap(3, 'install', null));
  assert.equal(restored.ready, true);
  assert.equal(restored.activity, null);
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: restored.percent,
      ready: restored.ready,
      activity: restored.activity,
    }),
    'updateNow'
  );
  assert.equal(
    toolbarClickAction({
      desktop: true,
      ready: restored.ready,
      linkReady: restored.linkReady,
      busy: restored.activity !== null,
    }),
    'install'
  );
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
