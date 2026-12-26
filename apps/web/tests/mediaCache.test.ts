import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  clearMediaCache,
  getCachedBlobUrl,
  mediaMemoryBytes,
  retainCachedBlobUrl,
  setCachedBlobUrl,
} from '../src/app/features/timeline/message/mediaCache.ts';

const MB = 1024 * 1024;
const CAP = 384 * MB;

// The sizes are made up, so no test holds real megabytes; only the revoke calls are recorded.
const revoked: string[] = [];
URL.revokeObjectURL = (url: string) => {
  revoked.push(url);
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  await clearMediaCache();
  revoked.length = 0;
});

test('stays under the memory limit, dropping the least recently used first', () => {
  for (let i = 0; i < 5; i++) setCachedBlobUrl(`k${i}`, `blob:k${i}`, 'image/png', 100 * MB);

  assert.ok(mediaMemoryBytes() <= CAP);
  assert.equal(mediaMemoryBytes(), 300 * MB);
  assert.deepEqual(revoked, ['blob:k0', 'blob:k1']);
  assert.equal(getCachedBlobUrl('k0'), null);
  assert.equal(getCachedBlobUrl('k2'), 'blob:k2');
});

test('reading an entry makes it the last to go', () => {
  for (let i = 0; i < 3; i++) setCachedBlobUrl(`k${i}`, `blob:k${i}`, 'image/png', 100 * MB);
  getCachedBlobUrl('k0');
  setCachedBlobUrl('k3', 'blob:k3', 'image/png', 100 * MB);

  assert.deepEqual(revoked, ['blob:k1']);
  assert.equal(getCachedBlobUrl('k0'), 'blob:k0');
});

test('a retained URL survives, and goes once it is released', async () => {
  setCachedBlobUrl('shown', 'blob:shown', 'image/png', 200 * MB);
  const release = retainCachedBlobUrl('blob:shown');
  setCachedBlobUrl('a', 'blob:a', 'image/png', 200 * MB);
  setCachedBlobUrl('b', 'blob:b', 'image/png', 200 * MB);

  // `a` went instead of the older, retained one; the newest stays although the total is over
  assert.deepEqual(revoked, ['blob:a']);
  assert.equal(mediaMemoryBytes(), 400 * MB);

  release();
  release();
  await tick();
  assert.deepEqual(revoked, ['blob:a', 'blob:shown']);
  assert.equal(mediaMemoryBytes(), 200 * MB);
});

test('a URL retained twice stays until both are released', async () => {
  setCachedBlobUrl('shown', 'blob:shown', 'image/png', 200 * MB);
  const first = retainCachedBlobUrl('blob:shown');
  const second = retainCachedBlobUrl('blob:shown');
  setCachedBlobUrl('a', 'blob:a', 'image/png', 300 * MB);

  first();
  await tick();
  assert.deepEqual(revoked, []);
  second();
  await tick();
  assert.deepEqual(revoked, ['blob:shown']);
});

test('the newest entry is kept even when it alone is over the limit', () => {
  setCachedBlobUrl('small', 'blob:small', 'image/png', MB);
  setCachedBlobUrl('huge', 'blob:huge', 'video/mp4', CAP + MB);

  assert.deepEqual(revoked, ['blob:small']);
  assert.equal(getCachedBlobUrl('huge'), 'blob:huge');
  assert.equal(mediaMemoryBytes(), CAP + MB);

  setCachedBlobUrl('next', 'blob:next', 'image/png', MB);
  assert.deepEqual(revoked, ['blob:small', 'blob:huge']);
  assert.equal(mediaMemoryBytes(), MB);
});

test('replacing a key counts only the new size', () => {
  setCachedBlobUrl('k', 'blob:old', 'image/png', 10 * MB);
  setCachedBlobUrl('k', 'blob:new', 'image/png', 3 * MB);
  assert.equal(mediaMemoryBytes(), 3 * MB);
  assert.deepEqual(revoked, ['blob:old']);

  // The same URL again is not revoked
  setCachedBlobUrl('k', 'blob:new', 'image/png', 4 * MB);
  assert.equal(mediaMemoryBytes(), 4 * MB);
  assert.deepEqual(revoked, ['blob:old']);
});

test('an entry without a size counts for nothing', () => {
  setCachedBlobUrl('k', 'blob:k', 'image/png');
  assert.equal(mediaMemoryBytes(), 0);
});

test('clearing the cache revokes everything and resets the total', async () => {
  setCachedBlobUrl('a', 'blob:a', 'image/png', 10 * MB);
  setCachedBlobUrl('b', 'blob:b', 'image/png', 20 * MB);
  await clearMediaCache();

  assert.equal(mediaMemoryBytes(), 0);
  assert.deepEqual(revoked, ['blob:a', 'blob:b']);
  assert.equal(getCachedBlobUrl('a'), null);
});
