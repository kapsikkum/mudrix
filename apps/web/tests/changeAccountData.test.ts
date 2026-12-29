import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changeAccountData } from '../src/app/data/changeAccountData.ts';
import { toggledContent } from '../src/app/hooks/gifFavouritesData.ts';

function fakeClient(initial: Record<string, unknown> = {}) {
  const store = new Map<string, unknown>(Object.entries(initial));
  const log: string[] = [];
  return {
    store,
    log,
    failReads: 0,
    delayReads: false,
    async accountData(type: string) {
      log.push(`read ${type}`);
      if (this.failReads > 0) {
        this.failReads -= 1;
        throw new Error('offline');
      }
      if (this.delayReads) await new Promise((resolve) => setTimeout(resolve, 5));
      return store.get(type) ?? null;
    },
    async setAccountData(type: string, content: Record<string, unknown>) {
      log.push(`write ${type}`);
      store.set(type, content);
    },
  };
}

test('a failed read writes nothing and rejects', async () => {
  const client = fakeClient({ a: { items: [1, 2] } });
  client.failReads = 1;
  await assert.rejects(
    changeAccountData(client, ['a'], () => ({ items: [3] })),
    /offline/
  );
  assert.deepEqual(client.store.get('a'), { items: [1, 2] });
  assert.deepEqual(client.log, ['read a']);
});

test('an older name is read only when the server has nothing under the first', async () => {
  const client = fakeClient({ old: { items: [1] } });
  let seen: unknown;
  await changeAccountData(client, ['new', 'old'], (current) => {
    seen = current;
    return { items: [1, 2] };
  });
  assert.deepEqual(seen, { items: [1] });
  assert.deepEqual(client.store.get('new'), { items: [1, 2] });

  const failing = fakeClient({ old: { items: [1] } });
  failing.failReads = 1;
  await assert.rejects(changeAccountData(failing, ['new', 'old'], () => ({ items: [] })));
  assert.deepEqual(failing.log, ['read new']);
  assert.equal(failing.store.has('new'), false);
});

test('returning nothing writes nothing', async () => {
  const client = fakeClient({ a: { items: [1] } });
  assert.equal(await changeAccountData(client, ['a'], () => null), false);
  assert.deepEqual(client.log, ['read a']);
});

test('quick changes run one after the other and none is lost', async () => {
  const client = fakeClient();
  client.delayReads = true;
  const add = (n: number) =>
    changeAccountData(client, ['a'], (current) => ({
      items: [...((current as { items?: number[] } | null)?.items ?? []), n],
    }));
  await Promise.all([add(1), add(2), add(3)]);
  assert.deepEqual(client.store.get('a'), { items: [1, 2, 3] });
});

test('a failed change does not block the next one', async () => {
  const client = fakeClient({ a: { items: [1] } });
  client.failReads = 1;
  const first = changeAccountData(client, ['a'], () => ({ items: [] }));
  const second = changeAccountData(client, ['a'], (current) => ({
    items: [...(current as { items: number[] }).items, 2],
  }));
  await assert.rejects(first);
  await second;
  assert.deepEqual(client.store.get('a'), { items: [1, 2] });
});

test('a favourite is added to or taken from the list the server has', () => {
  const server = { urls: ['https://a', 'https://b'], files: { 'https://a': { key: 'secret' } } };
  assert.deepEqual(toggledContent(server, 'https://c', true), {
    urls: ['https://c', 'https://a', 'https://b'],
  });
  assert.deepEqual(toggledContent(server, 'https://a', false), { urls: ['https://b'] });
  assert.deepEqual(toggledContent(null, 'https://a', false), { urls: [] });
  assert.deepEqual(toggledContent(server, 'https://b', true).urls, ['https://b', 'https://a']);
});
