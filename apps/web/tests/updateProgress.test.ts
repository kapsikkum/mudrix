import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aboutUpdateLabel, barPercent } from '../src/app/components/UpdateButton/updateProgress.ts';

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
    aboutUpdateLabel({
      checking: true,
      upToDate: false,
      percent: 37,
      ready: false,
      installable: false,
      installing: false,
    }),
    'downloading'
  );
});

test('without a percent the button says it is checking, then offers a check', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: true,
      upToDate: false,
      percent: null,
      ready: false,
      installable: false,
      installing: false,
    }),
    'checking'
  );
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: null,
      ready: false,
      installable: false,
      installing: false,
    }),
    'checkNow'
  );
});

test('a finished download stops the progress label', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: true,
      upToDate: false,
      percent: 100,
      ready: true,
      installable: false,
      installing: false,
    }),
    'checking'
  );
});

test('being up to date wins over everything else', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: true,
      upToDate: true,
      percent: 10,
      ready: false,
      installable: false,
      installing: false,
    }),
    'upToDate'
  );
});

test('a downloaded installer turns the button into Update now, even mid-check', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: true,
      upToDate: false,
      percent: null,
      ready: true,
      installable: true,
      installing: false,
    }),
    'updateNow'
  );
});

test('installing wins over everything else', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: true,
      percent: null,
      ready: true,
      installable: true,
      installing: true,
    }),
    'installing'
  );
});

test('a release link is ready but not installable, so the button still checks', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: false,
      percent: null,
      ready: true,
      installable: false,
      installing: false,
    }),
    'checkNow'
  );
});

test('being up to date still shows when nothing is installable', () => {
  assert.equal(
    aboutUpdateLabel({
      checking: false,
      upToDate: true,
      percent: null,
      ready: false,
      installable: false,
      installing: false,
    }),
    'upToDate'
  );
});
