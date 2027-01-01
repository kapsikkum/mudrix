import assert from 'node:assert/strict';
import { test } from 'node:test';
import { versionsBehind } from './chromium-age.mjs';

test('counts major versions between the shipped and the stable Chromium', () => {
  assert.equal(versionsBehind('158.0.8127.108', '159.0.8154.112'), 1);
  assert.equal(versionsBehind('159.0.8154.107', '159.0.8154.112'), 0);
});

test('a build newer than stable is not behind', () => {
  assert.equal(versionsBehind('160.0.8200.1', '159.0.8154.112'), 0);
});

test('an unreadable version is an error, not "up to date"', () => {
  assert.throws(() => versionsBehind('158.0.8127.108', undefined), /Not a Chromium version/);
  assert.throws(() => versionsBehind('', '159.0.8154.112'), /Not a Chromium version/);
});
