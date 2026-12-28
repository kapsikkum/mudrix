import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createDebouncedSaver } from '../src/util/debouncedSaver.ts';

function fakeTimers() {
  const pending = new Map<number, () => void>();
  let nextId = 1;
  return {
    pending,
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
  };
}

test('rapid saves coalesce into one write and every caller resolves after it', async () => {
  const timers = fakeTimers();
  let writes = 0;
  const saver = createDebouncedSaver({
    delayMs: 600,
    write: async () => {
      writes++;
    },
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  const first = saver.schedule();
  const second = saver.schedule();
  assert.equal(writes, 0);
  assert.equal(saver.pending, true);
  timers.runAll();
  await Promise.all([first, second]);
  assert.equal(writes, 1);
  assert.equal(saver.pending, false);
});

test('flush writes immediately instead of dropping the pending save (blur/unmount before 600ms)', async () => {
  const timers = fakeTimers();
  const written: string[] = [];
  let latest = '';
  const saver = createDebouncedSaver({
    delayMs: 600,
    write: async () => {
      written.push(latest);
    },
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  latest = 'note about @bob:example.org';
  const saved = saver.schedule();
  // The popup closes before the debounce fires: flush, don't cancel the timer.
  await saver.flush();
  await saved;
  assert.deepEqual(written, ['note about @bob:example.org']);
  timers.runAll();
  assert.equal(written.length, 1);
});

test('schedule then flush synchronously (the blur pattern) writes before the 600ms delay', async () => {
  const timers = fakeTimers();
  const written: string[] = [];
  const saver = createDebouncedSaver({
    delayMs: 600,
    write: async () => {
      written.push('note');
    },
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  // Blur: start the save and flush in the same tick, then await both. Awaiting the
  // debounced save before flushing would not write until the timer fires.
  const saving = saver.schedule();
  const flushing = saver.flush();
  assert.deepEqual(written, ['note']);
  assert.equal(timers.pending.size, 0);
  await Promise.all([saving, flushing]);
  timers.runAll();
  assert.deepEqual(written, ['note']);
});

test('flush with nothing pending is a no-op', async () => {
  let writes = 0;
  const saver = createDebouncedSaver({
    delayMs: 600,
    write: async () => {
      writes++;
    },
  });
  await saver.flush();
  assert.equal(writes, 0);
});

test('a save made during a write is written again by flush, with the latest data', async () => {
  const timers = fakeTimers();
  const written: string[] = [];
  let latest = 'one';
  let release: (() => void) | null = null;
  const saver = createDebouncedSaver({
    delayMs: 600,
    write: async () => {
      const value = latest;
      written.push(value);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    setTimeoutFn: timers.setTimeoutFn,
    clearTimeoutFn: timers.clearTimeoutFn,
  });
  const first = saver.schedule();
  const flushed = saver.flush();
  assert.deepEqual(written, ['one']);
  latest = 'two';
  const second = saver.schedule();
  const flushedAgain = saver.flush();
  release?.();
  await first;
  // Let the chained second write start.
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(written, ['one', 'two']);
  release?.();
  await Promise.all([flushed, flushedAgain, second]);
  assert.equal(written.length, 2);
});

test('a failed write rejects its callers and stays pending so a later flush retries', async () => {
  let attempts = 0;
  const saver = createDebouncedSaver({
    delayMs: 600,
    write: async () => {
      attempts++;
      if (attempts === 1) throw new Error('offline');
    },
  });
  const saved = saver.schedule();
  const flushing = saver.flush();
  await assert.rejects(saved, /offline/);
  await assert.rejects(flushing, /offline/);
  assert.equal(saver.pending, true);
  await saver.flush();
  assert.equal(attempts, 2);
  assert.equal(saver.pending, false);
});

test('the notes hook flushes on unmount and the popup only shows Saved after a successful flush', () => {
  const hook = readFileSync(new URL('../src/app/hooks/useUserNotes.ts', import.meta.url), 'utf8');
  assert.match(hook, /void saver\.flush\(\)/);
  assert.doesNotMatch(hook, /clearTimeout\(saveTimerRef/);
  const popup = readFileSync(
    new URL('../src/app/features/profile/ProfileExtras.tsx', import.meta.url),
    'utf8'
  );
  const blur = popup.slice(popup.indexOf('onBlur='));
  // The flush must start synchronously after the save, before any await: awaiting the
  // 600ms-debounced save first would delay the write (and "Saved") past the debounce.
  assert.ok(blur.indexOf('saveNote(userId, draft)') > -1);
  assert.ok(blur.indexOf('flushPending()') > blur.indexOf('saveNote(userId, draft)'));
  assert.ok(blur.indexOf('flushPending()') < blur.indexOf('await Promise.all'));
  assert.ok(blur.indexOf('await Promise.all') < blur.indexOf('setShowSaved(true)'));
  assert.doesNotMatch(blur.slice(0, blur.indexOf('await Promise.all')), /await\s+saveNote/);
  assert.match(popup, /saveNoteRef\.current\(userIdRef\.current, draftRef\.current\)/);
});
