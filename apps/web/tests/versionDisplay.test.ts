import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayVersion, parseBuildVersion } from '../src/util/versionDisplay.ts';

test('a stable release gets the stable build digit', () => {
  assert.deepEqual(parseBuildVersion('26.12.8'), { label: '26.12.8', build: 260120089 });
  assert.equal(displayVersion('26.12.8'), '26.12.8 (260120089)');
});

test('a pre-release keeps its -next number as the build digit', () => {
  assert.deepEqual(parseBuildVersion('26.12.8-next.1'), {
    label: '26.12.8',
    build: 260120081,
  });
  assert.equal(displayVersion('26.12.8-next.1'), '26.12.8 (260120081)');
});

test('a -next number above the digit range is clamped like the app stores', () => {
  assert.equal(parseBuildVersion('26.12.8-next.9')?.build, 260120088);
});

test('anything that is not a release number is shown as it is', () => {
  assert.equal(displayVersion('dev'), 'dev');
  assert.equal(displayVersion(''), '');
});
