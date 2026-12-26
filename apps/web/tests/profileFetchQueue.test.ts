import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_CONCURRENT_PROFILE_FETCHES,
  MAX_SLOW_PROFILE_FETCHES,
  SLOW_PROFILE_MS,
  profileFetchQueueState,
  promoteProfileFetch,
  queueProfileFetch,
} from '../src/app/hooks/profileFetchQueue.ts';

// Lets every pending promise callback run. setImmediate is not one of the mocked timers.
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

type Request = {
  key: string;
  started: boolean;
  result: Promise<string>;
  finish: () => void;
  fail: (error: Error) => void;
};

/** Queues a request that finishes only when the test says so. */
function request(key: string, opts?: { urgent?: boolean; signal?: AbortSignal }): Request {
  let finish = () => {};
  let fail: (error: Error) => void = () => {};
  const work = new Promise<string>((resolve, reject) => {
    finish = () => resolve(key);
    fail = reject;
  });
  const req: Request = {
    key,
    started: false,
    result: Promise.resolve(''),
    finish: () => finish(),
    fail: (error) => fail(error),
  };
  req.result = queueProfileFetch(
    key,
    () => {
      req.started = true;
      return work;
    },
    opts
  );
  // The tests that care about a rejection look at `result` themselves.
  req.result.catch(() => {});
  return req;
}

const batch = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => request(`${prefix}${i}`));
const startedKeys = (reqs: Request[]) => reqs.filter((r) => r.started).map((r) => r.key);

async function finishAll(reqs: Request[]): Promise<void> {
  // Finishing one may start another, so go round until nothing is left.
  for (let round = 0; round < reqs.length + 1; round += 1) {
    reqs.forEach((r) => r.finish());
    await settle();
  }
  assert.deepEqual(profileFetchQueueState(), { holding: 0, slow: 0, waiting: 0 });
}

test('at most four start at once, and the newest waiting one goes next', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reqs = batch('a', 7);
  assert.deepEqual(startedKeys(reqs), ['a0', 'a1', 'a2', 'a3']);
  assert.equal(MAX_CONCURRENT_PROFILE_FETCHES, 4);

  reqs[0].finish();
  await settle();
  assert.deepEqual(startedKeys(reqs), ['a0', 'a1', 'a2', 'a3', 'a6']);
  assert.equal(await reqs[0].result, 'a0');
  await finishAll(reqs);
});

test('a slow request gives its slot away and keeps running', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reqs = batch('b', 9);
  t.mock.timers.tick(SLOW_PROFILE_MS - 1);
  assert.equal(startedKeys(reqs).length, 4);

  t.mock.timers.tick(1);
  assert.deepEqual(startedKeys(reqs), ['b0', 'b1', 'b2', 'b3', 'b5', 'b6', 'b7', 'b8']);
  assert.deepEqual(profileFetchQueueState(), { holding: 4, slow: 4, waiting: 1 });

  // A slow one finishing frees no slot: the four that hold one are still running.
  reqs[0].finish();
  await settle();
  assert.equal(await reqs[0].result, 'b0');
  assert.equal(reqs[4].started, false);
  assert.deepEqual(profileFetchQueueState(), { holding: 4, slow: 3, waiting: 1 });

  reqs[8].finish();
  await settle();
  assert.equal(reqs[4].started, true);
  await finishAll(reqs);
});

test('no more than sixteen are in flight when nothing answers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const limit = MAX_CONCURRENT_PROFILE_FETCHES + MAX_SLOW_PROFILE_FETCHES;
  const reqs = batch('c', limit + 6);
  for (let i = 0; i < 10; i += 1) t.mock.timers.tick(SLOW_PROFILE_MS);
  assert.equal(startedKeys(reqs).length, limit);
  assert.deepEqual(profileFetchQueueState(), {
    holding: MAX_CONCURRENT_PROFILE_FETCHES,
    slow: MAX_SLOW_PROFILE_FETCHES,
    waiting: 6,
  });

  // One slow request ends: an overdue one takes its place, and its slot goes to a waiting one.
  reqs.find((r) => r.started)?.finish();
  await settle();
  assert.equal(startedKeys(reqs).length, limit + 1);
  await finishAll(reqs);
});

test('an urgent request starts at once when every slot is taken', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reqs = batch('d', 6);
  const urgent = request('me', { urgent: true });
  assert.equal(urgent.started, true);
  assert.deepEqual(profileFetchQueueState(), { holding: 4, slow: 0, waiting: 2 });

  // It took no slot, so finishing it starts nobody.
  urgent.finish();
  assert.equal(await urgent.result, 'me');
  assert.equal(startedKeys(reqs).length, 4);
  await finishAll(reqs);
});

test('an aborted waiter never runs and rejects with AbortError', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reqs = batch('e', 4);
  const controller = new AbortController();
  const gone = request('gone', { signal: controller.signal });
  const stays = request('stays');
  controller.abort();
  await assert.rejects(gone.result, { name: 'AbortError' });
  assert.equal(profileFetchQueueState().waiting, 1);

  const already = request('already', { signal: controller.signal });
  await assert.rejects(already.result, { name: 'AbortError' });

  await finishAll([...reqs, stays]);
  assert.equal(gone.started, false);
  assert.equal(already.started, false);
  assert.equal(stays.started, true);
});

test('aborting a request that already started does not disturb it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const controller = new AbortController();
  const running = request('f', { signal: controller.signal });
  controller.abort();
  running.finish();
  assert.equal(await running.result, 'f');
  await finishAll([running]);
});

test('promoteProfileFetch starts a waiting key', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reqs = batch('g', 7);
  promoteProfileFetch('g4');
  assert.deepEqual(startedKeys(reqs), ['g0', 'g1', 'g2', 'g3', 'g4']);
  assert.deepEqual(profileFetchQueueState(), { holding: 4, slow: 0, waiting: 2 });

  // Running or unknown keys are left alone.
  promoteProfileFetch('g0');
  promoteProfileFetch('nobody');
  assert.deepEqual(profileFetchQueueState(), { holding: 4, slow: 0, waiting: 2 });

  reqs[4].finish();
  assert.equal(await reqs[4].result, 'g4');
  assert.equal(startedKeys(reqs).length, 5);
  await finishAll(reqs);
});

test('the counters return to zero, whether a request ends before or after its timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reqs = batch('h', 10);
  reqs[0].finish();
  reqs[1].fail(new Error('no such user'));
  await settle();
  await assert.rejects(reqs[1].result, /no such user/);
  t.mock.timers.tick(SLOW_PROFILE_MS);
  reqs[2].finish();
  await settle();
  t.mock.timers.tick(SLOW_PROFILE_MS);
  await finishAll(reqs);
  assert.equal(startedKeys(reqs).length, 10);

  // Timers left over from finished requests must not move the counters.
  t.mock.timers.tick(SLOW_PROFILE_MS * 2);
  assert.deepEqual(profileFetchQueueState(), { holding: 0, slow: 0, waiting: 0 });

  const later = batch('i', 6);
  assert.deepEqual(startedKeys(later), ['i0', 'i1', 'i2', 'i3']);
  await finishAll(later);
});

test('a request that throws before returning a promise still frees its slot', async () => {
  const thrown = queueProfileFetch('j', () => {
    throw new Error('broken');
  });
  await assert.rejects(thrown, /broken/);
  assert.deepEqual(profileFetchQueueState(), { holding: 0, slow: 0, waiting: 0 });
});
