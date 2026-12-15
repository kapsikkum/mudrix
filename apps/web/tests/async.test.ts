import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mapWithConcurrency, trailingThrottle } from '../src/util/async.ts';

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

test('mapWithConcurrency keeps at most `limit` calls in flight and keeps the order', async () => {
  let inFlight = 0;
  let peak = 0;
  const items = Array.from({ length: 12 }, (_, i) => i);
  const results = await mapWithConcurrency(items, 4, async (item) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    // Finish out of order so the result order has to come from the index.
    await new Promise((resolve) => setTimeout(resolve, (12 - item) % 3));
    inFlight--;
    return item * 2;
  });
  assert.equal(peak, 4);
  assert.deepEqual(
    results,
    items.map((i) => i * 2)
  );
});

test('mapWithConcurrency handles empty input and limits above the item count', async () => {
  assert.deepEqual(await mapWithConcurrency([], 5, async () => 1), []);
  let calls = 0;
  const results = await mapWithConcurrency(['a', 'b'], 10, async (item) => {
    calls++;
    return item.toUpperCase();
  });
  assert.equal(calls, 2);
  assert.deepEqual(results, ['A', 'B']);
});

test('mapWithConcurrency still runs everything with a limit below one', async () => {
  const results = await mapWithConcurrency([1, 2, 3], 0, async (item) => item);
  assert.deepEqual(results, [1, 2, 3]);
});

test('mapWithConcurrency rejects with a worker error', async () => {
  await assert.rejects(
    mapWithConcurrency([1, 2], 2, async (item) => {
      if (item === 2) throw new Error('boom');
      return item;
    }),
    /boom/
  );
});

function fakeTimers() {
  const pending = new Map<number, () => void>();
  let nextId = 1;
  const delays: number[] = [];
  return {
    delays,
    pending,
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        pending.set(id, fn);
        delays.push(ms);
        return id;
      },
      clearTimeout: (handle: unknown) => {
        pending.delete(handle as number);
      },
    },
    runAll() {
      const fns = [...pending.values()];
      pending.clear();
      for (const fn of fns) fn();
    },
  };
}

test('trailingThrottle folds calls made before the run into one', () => {
  const clock = fakeTimers();
  let runs = 0;
  const throttled = trailingThrottle(() => runs++, 1000, clock.timers);
  throttled();
  throttled();
  throttled();
  assert.equal(runs, 0);
  assert.equal(clock.pending.size, 1);
  assert.deepEqual(clock.delays, [1000]);
  clock.runAll();
  assert.equal(runs, 1);
  // A call after the run schedules a new one.
  throttled();
  clock.runAll();
  assert.equal(runs, 2);
});

test('trailingThrottle cancel drops the scheduled run and flush runs it now', () => {
  const clock = fakeTimers();
  let runs = 0;
  const throttled = trailingThrottle(() => runs++, 1000, clock.timers);
  throttled();
  throttled.cancel();
  assert.equal(clock.pending.size, 0);
  clock.runAll();
  assert.equal(runs, 0);

  throttled();
  throttled.flush();
  assert.equal(runs, 1);
  assert.equal(clock.pending.size, 0);
  // Nothing scheduled: flush is a no-op.
  throttled.flush();
  assert.equal(runs, 1);
});

test('trailingThrottle works with the real timers', async () => {
  let runs = 0;
  const throttled = trailingThrottle(() => runs++, 0);
  throttled();
  throttled();
  await tick();
  await tick();
  assert.equal(runs, 1);
});
