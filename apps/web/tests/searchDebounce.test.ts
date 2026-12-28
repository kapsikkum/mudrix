import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createLatestDebouncer } from '../src/app/hooks/searchDebounce.ts';

function fakeTimers() {
  const pending = new Map<number, () => void>();
  let nextId = 1;
  return {
    setTimeoutFn: (fn: () => void) => {
      const id = nextId++;
      pending.set(id, fn);
      return id;
    },
    clearTimeoutFn: (handle: unknown) => {
      pending.delete(handle as number);
    },
    runAll() {
      const fns = [...pending.values()];
      pending.clear();
      for (const fn of fns) fn();
    },
    // Runs callbacks even ones clearTimeout was asked to drop: the generation guard must hold.
    runAllIncludingCleared(cleared: Array<() => void>) {
      for (const fn of cleared) fn();
    },
    pending,
  };
}

test('only the latest scheduled value fires, after the delay', () => {
  const timers = fakeTimers();
  const seen: string[] = [];
  const debouncer = createLatestDebouncer<string>(150, (v) => seen.push(v), timers);
  debouncer.schedule('a');
  debouncer.schedule('ab');
  assert.equal(debouncer.pending, true);
  timers.runAll();
  assert.deepEqual(seen, ['ab']);
  assert.equal(debouncer.pending, false);
});

test('cancel (clear / unmount within the debounce window) drops the pending search', () => {
  const timers = fakeTimers();
  const seen: string[] = [];
  const debouncer = createLatestDebouncer<string>(150, (v) => seen.push(v), timers);
  debouncer.schedule('needle');
  debouncer.cancel();
  assert.equal(debouncer.pending, false);
  timers.runAll();
  assert.deepEqual(seen, []);
});

test('a stale timer callback that fires despite cancel is ignored by the generation guard', () => {
  const callbacks: Array<() => void> = [];
  const seen: string[] = [];
  const debouncer = createLatestDebouncer<string>(150, (v) => seen.push(v), {
    setTimeoutFn: (fn) => {
      callbacks.push(fn);
      return callbacks.length;
    },
    // Simulates clear racing the timer: the callback is still delivered.
    clearTimeoutFn: () => {},
  });
  debouncer.schedule('needle');
  debouncer.cancel();
  for (const fn of callbacks) fn();
  assert.deepEqual(seen, []);
  // A fresh schedule after cancel still works.
  debouncer.schedule('fresh');
  callbacks[callbacks.length - 1]();
  assert.deepEqual(seen, ['fresh']);
});

test('useSearch cancels the debouncer in clear() and on unmount', () => {
  const source = readFileSync(new URL('../src/app/hooks/useSearch.ts', import.meta.url), 'utf8');
  assert.match(source, /const clear = useCallback\(\(\) => \{\s*debouncer\.cancel\(\)/);
  assert.match(source, /\(\) => debouncer\.cancel\(\)/);
  assert.match(source, /createLatestDebouncer<string>\(DEBOUNCE_MS/);
});
