import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_CONCURRENT_MEDIA_LOADS,
  clearMediaQueue,
  isMediaLoadAborted,
  queueMediaLoad,
} from '../src/app/features/timeline/message/mediaQueue.ts';

/** A load that finishes when the test says so (even before it started), recording its start. */
function deferredLoad(started: string[], name: string) {
  let finish: (value: string) => void = () => {};
  const done = new Promise<string>((resolve) => {
    finish = resolve;
  });
  const run = () => {
    started.push(name);
    return done;
  };
  return { run, finish: (value = name) => finish(value) };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test('runs at most the concurrency cap at once, then the next ones', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const loads = Array.from({ length: MAX_CONCURRENT_MEDIA_LOADS + 2 }, (_, i) =>
    deferredLoad(started, `m${i}`)
  );
  const results = loads.map((load, i) => queueMediaLoad(`cap-${i}`, load.run));
  assert.equal(started.length, MAX_CONCURRENT_MEDIA_LOADS);

  loads[0].finish();
  assert.equal(await results[0], 'm0');
  await tick();
  assert.equal(started.length, MAX_CONCURRENT_MEDIA_LOADS + 1);

  for (const load of loads) load.finish();
  await Promise.all(results);
});

test('a high-priority request jumps the queued low ones', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const busy = Array.from({ length: MAX_CONCURRENT_MEDIA_LOADS }, (_, i) =>
    deferredLoad(started, `busy${i}`)
  );
  const busyResults = busy.map((load, i) => queueMediaLoad(`prio-busy-${i}`, load.run));
  const low = deferredLoad(started, 'low');
  const high = deferredLoad(started, 'high');
  const lowResult = queueMediaLoad('prio-low', low.run);
  const highResult = queueMediaLoad('prio-high', high.run, { priority: 'high' });

  busy[0].finish();
  await tick();
  assert.equal(started.at(-1), 'high');

  for (const load of [...busy, low, high]) load.finish();
  await Promise.all([...busyResults, lowResult, highResult]);
});

test('requests for the same key share one run', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const load = deferredLoad(started, 'shared');
  const first = queueMediaLoad('shared', load.run);
  const second = queueMediaLoad('shared', () => Promise.resolve('other'));
  load.finish('done');
  assert.deepEqual(await Promise.all([first, second]), ['done', 'done']);
  assert.deepEqual(started, ['shared']);
});

test('a queued request whose callers all aborted is dropped without running', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const busy = Array.from({ length: MAX_CONCURRENT_MEDIA_LOADS }, (_, i) =>
    deferredLoad(started, `drop-busy${i}`)
  );
  const busyResults = busy.map((load, i) => queueMediaLoad(`drop-busy-${i}`, load.run));
  const a = new AbortController();
  const b = new AbortController();
  const dropped = deferredLoad(started, 'dropped');
  const first = queueMediaLoad('dropped', dropped.run, { signal: a.signal });
  const second = queueMediaLoad('dropped', dropped.run, { signal: b.signal });

  a.abort();
  b.abort();
  await assert.rejects(first, (error) => isMediaLoadAborted(error));
  await assert.rejects(second, (error) => isMediaLoadAborted(error));

  for (const load of busy) load.finish();
  await Promise.all(busyResults);
  await tick();
  assert.ok(!started.includes('dropped'));
});

test('a request that already started keeps running after its caller aborts', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const controller = new AbortController();
  const load = deferredLoad(started, 'running');
  const result = queueMediaLoad('running', load.run, { signal: controller.signal });
  controller.abort();
  load.finish('kept');
  assert.equal(await result, 'kept');
});

test('a run that throws rejects its callers and frees its slot', async () => {
  clearMediaQueue();
  const failed = queueMediaLoad('throws', () => {
    throw new Error('boom');
  });
  await assert.rejects(failed, /boom/);
  assert.equal(await queueMediaLoad('after-throw', () => Promise.resolve('ok')), 'ok');
});
