import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ensure,
  isReleasedError,
  setTransport,
  withTimeout,
  type Transport,
} from '../src/core/rpc/runtime.ts';

test('recognises the core error for a released object', () => {
  assert.equal(isReleasedError(new Error('this MudrixClient was released')), true);
  assert.equal(isReleasedError(new Error('this RoomListSubscription was released')), true);
});

test('leaves every other failure to be logged', () => {
  assert.equal(isReleasedError(new Error('sync failed: network')), false);
  assert.equal(isReleasedError(new Error('this MudrixClient was released late')), false);
  assert.equal(isReleasedError(new Error('no MudrixClient given')), false);
  assert.equal(isReleasedError('this MudrixClient was released'), false);
  assert.equal(isReleasedError(undefined), false);
});

test('withTimeout resolves work that settles in time', async () => {
  assert.equal(await withTimeout(Promise.resolve(42), 1000, 'work'), 42);
  await assert.rejects(withTimeout(Promise.reject(new Error('boom')), 1000, 'work'), /boom/);
});

test('withTimeout rejects work that never settles, instead of waiting forever', async () => {
  await assert.rejects(
    withTimeout(new Promise<never>(() => {}), 10, 'core connect'),
    /core connect timed out after 10 ms/
  );
});

test('withTimeout swallows a rejection that arrives after the timeout', async () => {
  const late = new Promise<never>((_resolve, reject) =>
    setTimeout(() => reject(new Error('late boom')), 20)
  );
  await assert.rejects(withTimeout(late, 5, 'core connect'), /timed out/);
  // Let the late rejection land: an unhandled rejection here would fail the run.
  await new Promise((resolve) => setTimeout(resolve, 40));
});

test('a failed connect is retried by the next caller, not cached forever', async () => {
  let attempts = 0;
  const transport: Transport = {
    call: async () => ({ json: 'null', blobs: [] }),
    release: () => {},
    cancel: () => {},
  };
  setTransport(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('connect wedged');
    return transport;
  });

  await assert.rejects(ensure(), /connect wedged/);
  await ensure();
  assert.equal(attempts, 2);
});
