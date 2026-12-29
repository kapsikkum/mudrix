import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { MudrixClient } from '@mudrix/core';
import { fetchMediaBlobUrl } from '../src/app/components/Avatar/fetchMediaBlobUrl.ts';
import { clearMediaCache } from '../src/app/features/timeline/message/mediaCache.ts';

const MXC = 'mxc://gone.example/avatar';

function clientFailingWith(error: unknown) {
  const calls = { count: 0 };
  const client = {
    thumbnail: () => {
      calls.count++;
      return Promise.reject(error);
    },
  } as unknown as MudrixClient;
  return { client, calls };
}

beforeEach(() => clearMediaCache());

test('media its server does not have is asked for once', async () => {
  const { client, calls } = clientFailingWith({ errcode: 'M_NOT_FOUND' });
  assert.equal(await fetchMediaBlobUrl(MXC, client, 2, 32, 32), null);
  assert.equal(await fetchMediaBlobUrl(MXC, client, 2, 32, 32), null);
  assert.equal(calls.count, 1);

  await clearMediaCache();
  await fetchMediaBlobUrl(MXC, client, 2, 32, 32);
  assert.equal(calls.count, 2);
});

test('any other failure is tried again', async () => {
  const { client, calls } = clientFailingWith(new Error('offline'));
  assert.equal(await fetchMediaBlobUrl(MXC, client, 1, 32, 32), null);
  assert.equal(calls.count, 2);
  await fetchMediaBlobUrl(MXC, client, 0, 32, 32);
  assert.equal(calls.count, 3);
});
