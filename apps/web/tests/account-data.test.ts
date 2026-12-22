import test from 'node:test';
import assert from 'node:assert/strict';
import { currentAccountData, watchAccountData } from '../src/app/data/accountData.ts';

function fakeClient() {
  const open: { type: string; listener: (content: unknown) => void; cancelled: boolean }[] = [];
  return {
    open,
    watchAccountData(type: string, listener: (content: unknown) => void) {
      const entry = { type, listener, cancelled: false };
      open.push(entry);
      return {
        cancel: () => {
          entry.cancelled = true;
        },
      };
    },
  };
}

test('everyone following a type shares one subscription', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = fakeClient();
  const seen: unknown[] = [];
  const first = watchAccountData(client, 'm.direct', (c) => seen.push(['first', c]));
  client.open[0].listener({ a: 1 });
  const second = watchAccountData(client, 'm.direct', (c) => seen.push(['second', c]));
  await Promise.resolve();
  assert.equal(client.open.length, 1);
  assert.deepEqual(seen, [
    ['first', { a: 1 }],
    ['second', { a: 1 }],
  ]);
  first.cancel();
  client.open[0].listener({ a: 2 });
  assert.deepEqual(seen.slice(2), [['second', { a: 2 }]]);
  assert.deepEqual(currentAccountData(client, 'm.direct'), { a: 2 });
  second.cancel();
});

test('the subscription outlives a quick unmount and closes when nobody returns', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const client = fakeClient();
  watchAccountData(client, 'm.tag', () => {}).cancel();
  t.mock.timers.tick(1_000);
  const back = watchAccountData(client, 'm.tag', () => {});
  t.mock.timers.tick(60_000);
  assert.equal(client.open.length, 1);
  assert.equal(client.open[0].cancelled, false);
  back.cancel();
  back.cancel();
  t.mock.timers.tick(60_000);
  assert.equal(client.open[0].cancelled, true);
  const again = watchAccountData(client, 'm.tag', () => {});
  assert.equal(client.open.length, 2);
  again.cancel();
});

test('clients do not share, and a cancelled listener hears nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const [a, b] = [fakeClient(), fakeClient()];
  watchAccountData(a, 'x', () => {});
  a.open[0].listener({ of: 'a' });
  assert.equal(currentAccountData(b, 'x'), null);
  let heard = false;
  watchAccountData(a, 'x', () => {
    heard = true;
  }).cancel();
  await Promise.resolve();
  assert.equal(heard, false);
});
