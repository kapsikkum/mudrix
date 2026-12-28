import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ensure,
  isReleasedError,
  Remote,
  setTransport,
  withTimeout,
  type Transport,
} from '../src/core/rpc/runtime.ts';

// One scriptable transport for the whole file: the module caches its connection, so
// later tests steer this same object instead of reconnecting.
const dispatchedReleases: number[] = [];
const acknowledgedReleases: number[] = [];
let releaseAck: ((handle: number) => Promise<void>) | null = null;
const releaseAsync = (handle: number): Promise<void> => {
  acknowledgedReleases.push(handle);
  return releaseAck ? releaseAck(handle) : Promise.resolve();
};
const sharedTransport: Transport = {
  call: async () => ({ json: 'null', blobs: [] }),
  release: (handle) => {
    dispatchedReleases.push(handle);
  },
  releaseAsync,
  cancel: () => {},
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const remoteWithHandle = (handle: number) =>
  new Remote({ $handle: handle, $class: 'Remote', props: {} });
const resetReleaseScript = () => {
  dispatchedReleases.length = 0;
  acknowledgedReleases.length = 0;
  releaseAck = null;
};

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
  setTransport(async () => {
    attempts += 1;
    if (attempts === 1) throw new Error('connect wedged');
    return sharedTransport;
  });

  await assert.rejects(ensure(), /connect wedged/);
  await ensure();
  assert.equal(attempts, 2);
});

test('freeAndWait resolves only when the transport acknowledges the release', async () => {
  resetReleaseScript();
  await ensure();
  let acknowledge: () => void = () => {};
  releaseAck = () =>
    new Promise<void>((resolve) => {
      acknowledge = resolve;
    });

  const remote = remoteWithHandle(41);
  let done = false;
  void remote.freeAndWait().then(() => {
    done = true;
  });
  await settle();
  await settle();
  // Dispatched for acknowledgment, but not done: the ordinary fire-and-forget
  // release was not used, and completion waits on the native answer.
  assert.deepEqual(acknowledgedReleases, [41]);
  assert.deepEqual(dispatchedReleases, []);
  assert.equal(done, false);

  acknowledge();
  await settle();
  await settle();
  assert.equal(done, true);

  // Already detached: a second awaited free dispatches nothing more.
  await remote.freeAndWait();
  assert.deepEqual(acknowledgedReleases, [41]);
  assert.deepEqual(dispatchedReleases, []);
});

test('freeAndWait propagates a failed acknowledgment and stays detached', async () => {
  resetReleaseScript();
  await ensure();
  releaseAck = () => Promise.reject(new Error('rpc_release wedged'));

  const remote = remoteWithHandle(42);
  await assert.rejects(remote.freeAndWait(), /rpc_release wedged/);
  assert.deepEqual(acknowledgedReleases, [42]);
  assert.deepEqual(dispatchedReleases, []);

  // No retry and no ordinary dispatch afterwards: the handle left with the attempt.
  remote.free();
  await remote.freeAndWait();
  assert.deepEqual(acknowledgedReleases, [42]);
  assert.deepEqual(dispatchedReleases, []);
});

test('freeAndWait falls back to dispatching release when the transport has no acknowledgment', async () => {
  resetReleaseScript();
  await ensure();
  sharedTransport.releaseAsync = undefined;
  try {
    const remote = remoteWithHandle(43);
    await remote.freeAndWait();
    assert.deepEqual(dispatchedReleases, [43]);
    assert.deepEqual(acknowledgedReleases, []);
  } finally {
    sharedTransport.releaseAsync = releaseAsync;
  }
});

test('ordinary free stays fire-and-forget and does not wait for acknowledgment', async () => {
  resetReleaseScript();
  await ensure();
  releaseAck = () => new Promise<void>(() => {});

  const remote = remoteWithHandle(44);
  remote.free();
  assert.deepEqual(dispatchedReleases, [44]);
  assert.deepEqual(acknowledgedReleases, []);
  releaseAck = null;
});
