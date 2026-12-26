import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  LOW_PRIORITY_SLOTS,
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
  const results = loads.map((load, i) =>
    queueMediaLoad(`cap-${i}`, load.run, { priority: 'high' })
  );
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
  const busyResults = busy.map((load, i) =>
    queueMediaLoad(`prio-busy-${i}`, load.run, { priority: 'high' })
  );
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
  const busyResults = busy.map((load, i) =>
    queueMediaLoad(`drop-busy-${i}`, load.run, { priority: 'high' })
  );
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

/** Fills every slot with high-priority loads, so what is queued after them has to wait. */
function fillSlots(started: string[], prefix: string) {
  const busy = Array.from({ length: MAX_CONCURRENT_MEDIA_LOADS }, (_, i) =>
    deferredLoad(started, `${prefix}-busy${i}`)
  );
  const results = busy.map((load, i) =>
    queueMediaLoad(`${prefix}-busy-${i}`, load.run, { priority: 'high' })
  );
  return { busy, results };
}

test('a queued load that came on screen starts before the other queued ones', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const { busy, results } = fillSlots(started, 'shown');
  let shown = false;
  const first = deferredLoad(started, 'first');
  const second = deferredLoad(started, 'second');
  const third = deferredLoad(started, 'third');
  const queued = [
    queueMediaLoad('shown-first', first.run, { priority: () => (shown ? 'high' : 'low') }),
    queueMediaLoad('shown-second', second.run),
    queueMediaLoad('shown-third', third.run),
  ];

  shown = true;
  busy[0].finish();
  await tick();
  assert.equal(started.at(-1), 'first');

  for (const load of [...busy, first, second, third]) load.finish();
  await Promise.all([...results, ...queued]);
});

test('among loads of the same priority the newest request starts first', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const { busy, results } = fillSlots(started, 'newest');
  const before = started.length;
  const loads = ['a', 'b', 'c'].map((name) => deferredLoad(started, name));
  const queued = loads.map((load, i) => queueMediaLoad(`newest-${i}`, load.run));

  for (const load of busy.slice(0, 3)) {
    load.finish();
    await tick();
  }
  assert.deepEqual(started.slice(before), ['c', 'b', 'a']);

  for (const load of [...busy, ...loads]) load.finish();
  await Promise.all([...results, ...queued]);
});

test('low-priority loads leave slots free for a high-priority one', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const lows = Array.from({ length: LOW_PRIORITY_SLOTS + 1 }, (_, i) =>
    deferredLoad(started, `low${i}`)
  );
  const lowResults = lows.map((load, i) => queueMediaLoad(`slots-low-${i}`, load.run));
  assert.equal(started.length, LOW_PRIORITY_SLOTS);

  const high = deferredLoad(started, 'high');
  const highResult = queueMediaLoad('slots-high', high.run, { priority: 'high' });
  assert.equal(started.at(-1), 'high');
  assert.equal(started.length, LOW_PRIORITY_SLOTS + 1);

  // The low one that waited starts once a low one is done.
  lows[0].finish();
  await tick();
  assert.equal(started.length, LOW_PRIORITY_SLOTS + 2);

  for (const load of [...lows, high]) load.finish();
  await Promise.all([...lowResults, highResult]);
});

test('a caller that asks again with the same signal counts once and is dropped on abort', async () => {
  clearMediaQueue();
  const started: string[] = [];
  const { busy, results } = fillSlots(started, 'again');
  const controller = new AbortController();
  const load = deferredLoad(started, 'again');
  // The way a plain picture is asked for on every render
  const first = queueMediaLoad('again', load.run, { signal: controller.signal });
  const second = queueMediaLoad('again', load.run, { signal: controller.signal });

  controller.abort();
  await assert.rejects(first, (error) => isMediaLoadAborted(error));
  await assert.rejects(second, (error) => isMediaLoadAborted(error));

  for (const item of busy) item.finish();
  await Promise.all(results);
  await tick();
  assert.ok(!started.includes('again'));
});
