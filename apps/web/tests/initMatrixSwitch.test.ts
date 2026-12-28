import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';
import { tabLockFor, type TabLock } from '../src/client/singleTab.ts';

// Stub the wasm/browser dependencies of `initMatrix.ts` for this file only; the global
// test loader (`tests/resolve-ts.mjs`) stays untouched. Must precede the dynamic
// import of `initMatrix.ts` below.
register('./initMatrix-loader.mjs', { parentURL: import.meta.url });

/**
 * The CEF (Linux desktop) account switch in `client/initMatrix.ts`, driven through the
 * real `switchAccount`/`resume` with scripted storage/timers (see
 * `tests/initMatrix-loader.mjs`). Regression: switching accounts used to re-wait the
 * old client's raw `stopSync()` promise after `endSession` had already bounded that
 * wait, so a wedged stop left the switch unfinished forever.
 */

interface StubAccount {
  session: { userId: string; accessToken: string; deviceId: string; homeserverUrl: string };
  store: { location: string; passphrase: string };
}

interface StubState {
  activeId: string;
  accounts: Record<string, StubAccount>;
  events: string[];
  restored: number;
  storedUserId: string | null;
  failDelete: boolean;
  makeClient: (userId: string, location: string) => unknown;
}

interface InitMatrixModule {
  adoptClient(client: unknown): void;
  switchAccount(userId: string): Promise<void>;
  logout(fallbackUserId?: string | null): Promise<void>;
  resume(credentials: unknown): Promise<unknown>;
  retiringDisposalForStore(storeLocation: string): Promise<void> | null;
}

const account = (userId: string, location: string): StubAccount => ({
  session: {
    userId,
    accessToken: 'token',
    deviceId: 'device',
    homeserverUrl: 'https://example.invalid',
  },
  store: { location, passphrase: 'passphrase' },
});

function fakeClient(
  userId: string,
  location: string,
  events: string[],
  stopSync: () => Promise<void>,
  releaseAck?: () => Promise<void>
): unknown {
  return {
    userId: () => userId,
    session: () => ({
      userId,
      accessToken: 'token',
      deviceId: 'device',
      homeserverUrl: 'https://example.invalid',
    }),
    stopSync: () => {
      events.push(`stop:${location}`);
      return stopSync();
    },
    free: () => {
      events.push(`free:${location}`);
    },
    // The deferred disposal's awaited form: `free:<location>` records the dispatch,
    // then the scripted acknowledgment decides when disposal actually completes.
    freeAndWait: async () => {
      events.push(`free:${location}`);
      if (releaseAck) await releaseAck();
    },
    logout: async () => {
      events.push(`logout:${location}`);
    },
    watchSession: () => ({ cancel: () => {} }),
    watchLoadState: () => ({ cancel: () => {} }),
    ensureDeviceName: async () => {},
    startSync: async () => {},
  };
}

test('CEF switch to another store finishes while the old stopSync hangs, frees only on settle, and declines the retiring store meanwhile', async () => {
  const stub: StubState = {
    activeId: 'A',
    accounts: { A: account('A', 'store-a'), B: account('B', 'store-b') },
    events: [],
    restored: 0,
    storedUserId: null,
    failDelete: false,
    makeClient: (userId, location) => fakeClient(userId, location, stub.events, async () => {}),
  };

  const globals = globalThis as unknown as Record<string, unknown>;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const originalNavigator = globalThis.navigator;

  // Manual clock: `endSession` bounds its waits with sleeps the test fires explicitly.
  const timers = new Map<number, () => void>();
  let nextTimer = 1;

  // Each setImmediate turn drains every queued microtask; no real timers are waited on.
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
  const flush = async () => {
    for (let i = 0; i < 12; i++) await tick();
  };
  const advanceTimers = async () => {
    const pending = [...timers.values()];
    timers.clear();
    pending.forEach((fire) => fire());
    await flush();
  };

  // Every real-singleton guard this test creates, disposed in `finally` (their
  // BroadcastChannels would otherwise keep the test process alive).
  const heldTabLocks: TabLock[] = [];

  try {
    globals.__mudrixInitMatrixSwitchStub = stub;
    globals.__mudrixInitMatrixEnv = { DESKTOP: true };
    Object.defineProperty(globalThis, 'navigator', {
      value: { userAgent: 'Mozilla/5.0 Linux Chrome/152' },
      configurable: true,
    });
    globals.window = {
      addEventListener: () => {},
      history: { replaceState: () => {} },
      location: { assign: () => {} },
    };
    globals.setTimeout = (fn: () => void) => {
      const id = nextTimer++;
      timers.set(id, fn);
      return id;
    };
    globals.clearTimeout = (id: number) => timers.delete(id);

    const mod = (await import('../src/client/initMatrix.ts')) as unknown as InitMatrixModule;

    // The guards this tab holds for both stores, as `RequireAuth` would create them.
    // In node there are no Web Locks, so identity (evicted/recreated) is the observable
    // evidence that a guard was released; the fake-lock behaviour is covered in
    // `singleTab.test.ts`.
    const lockA = tabLockFor('store-a');
    heldTabLocks.push(lockA);
    const lockB = tabLockFor('store-b');
    heldTabLocks.push(lockB);
    assert.equal(lockA.current, 'acquired');
    assert.equal(lockB.current, 'acquired');

    // The old client's stopSync never settles on its own.
    let resolveStop: () => void = () => {};
    const stopped = new Promise<void>((resolve) => (resolveStop = resolve));
    mod.adoptClient(fakeClient('A', 'store-a', stub.events, () => stopped));

    let switched = false;
    void mod.switchAccount('B').then(() => {
      switched = true;
    });
    // Retirement is registered synchronously at switch start, before `endSession`'s
    // bounded waits run, so a takeover in that window sees the store as retiring.
    assert.notEqual(mod.retiringDisposalForStore('store-a'), null);
    await flush();
    assert.deepEqual(
      stub.events.filter((event) => event.startsWith('stop:')),
      ['stop:store-a']
    );
    assert.equal(switched, false);
    assert.equal(stub.activeId, 'A');

    // Past every bounded wait in endSession: the switch to the *different* store
    // finishes, but the old client is not freed under its outstanding work.
    await advanceTimers();
    assert.equal(switched, true);
    assert.equal(stub.activeId, 'B');
    assert.equal(stub.storedUserId, 'B');
    assert.equal(stub.events.filter((event) => event === 'free:store-a').length, 0);
    assert.notEqual(mod.retiringDisposalForStore('store-a'), null);
    // The store-A guard is not released early either: the same guard is still held
    // while the old client's stopSync is unresolved, and store-B's guard is untouched.
    assert.equal(tabLockFor('store-a'), lockA);
    assert.equal(tabLockFor('store-b'), lockB);

    // The retiring store stays closed in this document: switching back is declined
    // (the current account is untouched) and a restore is refused, not run concurrently.
    let declinedSettled = false;
    void mod.switchAccount('A').then(() => {
      declinedSettled = true;
    });
    await flush();
    assert.equal(declinedSettled, true);
    assert.equal(stub.activeId, 'B');
    assert.equal(stub.events.filter((event) => event.startsWith('stop:')).length, 1);

    await assert.rejects(
      mod.resume({
        userId: 'A',
        accessToken: 'token',
        deviceId: 'device',
        homeserverUrl: 'https://example.invalid',
        session: stub.accounts.A.session,
        store: stub.accounts.A.store,
      }),
      /still closing/
    );
    assert.equal(stub.restored, 0);

    // Late settlement frees the old client in the background, exactly once, and the
    // store becomes switchable again.
    resolveStop();
    await flush();
    assert.equal(stub.events.filter((event) => event === 'free:store-a').length, 1);
    assert.equal(mod.retiringDisposalForStore('store-a'), null);

    // The disposal completing released the store-A guard: a fresh guard is created
    // for it now (switching back below reacquires cleanly), store-B's guard untouched.
    const lockAAfterRelease = tabLockFor('store-a');
    heldTabLocks.push(lockAAfterRelease);
    assert.notEqual(lockAAfterRelease, lockA);
    assert.equal(tabLockFor('store-b'), lockB);
    assert.equal(lockB.current, 'acquired');

    let backSettled = false;
    void mod.switchAccount('A').then(() => {
      backSettled = true;
    });
    await flush();
    assert.equal(backSettled, true);
    assert.equal(stub.activeId, 'A');

    // Normal path preserved: a stopSync that settles completes the switch with no
    // timer advance, and the old client is freed exactly once shortly after (the
    // disposal is chained off the bounded ending, so no event ordering is promised).
    stub.events.length = 0;
    mod.adoptClient(fakeClient('A', 'store-a', stub.events, async () => {}));
    let normalSettled = false;
    void mod.switchAccount('B').then(() => {
      normalSettled = true;
    });
    await flush();
    assert.equal(normalSettled, true);
    assert.equal(stub.activeId, 'B');
    assert.equal(stub.storedUserId, 'B');
    assert.equal(stub.events.filter((event) => event === 'stop:store-a').length, 1);
    assert.equal(stub.events.filter((event) => event === 'free:store-a').length, 1);
    assert.equal(mod.retiringDisposalForStore('store-a'), null);

    // The healthy disposal released the store-A guard it found (`lockAAfterRelease`).
    const lockAAfterNormal = tabLockFor('store-a');
    heldTabLocks.push(lockAAfterNormal);
    assert.notEqual(lockAAfterNormal, lockAAfterRelease);

    // Successful soft logout releases the signed-out store's guard, and only then:
    // the client is logged out and freed, account data deleted, account forgotten.
    globals.localStorage = {};
    globals.indexedDB = {
      deleteDatabase: () => {
        const request: {
          onsuccess?: () => void;
          onblocked?: () => void;
          error?: unknown;
        } = {};
        queueMicrotask(() => {
          if (stub.failDelete) request.onblocked?.();
          else request.onsuccess?.();
        });
        return request;
      },
    };
    stub.failDelete = false;
    stub.events.length = 0;
    mod.adoptClient(fakeClient('B', 'store-b', stub.events, async () => {}));
    await mod.logout();
    await flush();
    assert.equal(stub.events.filter((event) => event === 'logout:store-b').length, 1);
    assert.equal(stub.events.filter((event) => event === 'free:store-b').length, 1);
    const lockBAfterLogout = tabLockFor('store-b');
    heldTabLocks.push(lockBAfterLogout);
    assert.notEqual(lockBAfterLogout, lockB);
    assert.equal(tabLockFor('store-a'), lockAAfterNormal);

    // A soft logout that fails partway (account data cannot be deleted) does not
    // release the guard: the sign-out did not succeed, so the hold stays.
    stub.failDelete = true;
    stub.events.length = 0;
    mod.adoptClient(fakeClient('B', 'store-b', stub.events, async () => {}));
    await assert.rejects(mod.logout(), /blocked by another tab/);
    await flush();
    assert.equal(tabLockFor('store-b'), lockBAfterLogout);

    // Deferred disposal waits for the native release acknowledgment, not just the
    // dispatch: stopSync settles and the switch to A finishes, but while the
    // acknowledgment hangs the store-B guard stays held and the store stays closed.
    stub.events.length = 0;
    let acknowledgeRelease: () => void = () => {};
    const releaseAckPending = new Promise<void>((resolve) => {
      acknowledgeRelease = resolve;
    });
    mod.adoptClient(
      fakeClient(
        'B',
        'store-b',
        stub.events,
        async () => {},
        () => releaseAckPending
      )
    );
    let ackSwitchSettled = false;
    void mod.switchAccount('A').then(() => {
      ackSwitchSettled = true;
    });
    await flush();
    assert.equal(ackSwitchSettled, true);
    assert.equal(stub.activeId, 'A');
    assert.equal(stub.events.filter((event) => event === 'free:store-b').length, 1);
    assert.notEqual(mod.retiringDisposalForStore('store-b'), null);
    assert.equal(tabLockFor('store-b'), lockBAfterLogout);

    let ackDeclinedSettled = false;
    void mod.switchAccount('B').then(() => {
      ackDeclinedSettled = true;
    });
    await flush();
    assert.equal(ackDeclinedSettled, true);
    assert.equal(stub.activeId, 'A');
    await assert.rejects(
      mod.resume({
        userId: 'B',
        accessToken: 'token',
        deviceId: 'device',
        homeserverUrl: 'https://example.invalid',
        session: stub.accounts.B.session,
        store: stub.accounts.B.store,
      }),
      /still closing/
    );

    // The late acknowledgment completes the disposal: retiring clears and the
    // store-B guard is actually released (a fresh guard replaces it).
    acknowledgeRelease();
    await flush();
    assert.equal(mod.retiringDisposalForStore('store-b'), null);
    const lockBAfterAck = tabLockFor('store-b');
    heldTabLocks.push(lockBAfterAck);
    assert.notEqual(lockBAfterAck, lockBAfterLogout);
    assert.equal(tabLockFor('store-a'), lockAAfterNormal);

    // A rejected acknowledgment never completes the disposal: the switch to B still
    // finishes (B never waits for A's release), but store A stays closed in this
    // document — retiring entry and guard both held, switching back declined.
    stub.events.length = 0;
    mod.adoptClient(
      fakeClient(
        'A',
        'store-a',
        stub.events,
        async () => {},
        async () => {
          throw new Error('rpc_release wedged');
        }
      )
    );
    let rejectSwitchSettled = false;
    void mod.switchAccount('B').then(() => {
      rejectSwitchSettled = true;
    });
    await flush();
    assert.equal(rejectSwitchSettled, true);
    assert.equal(stub.activeId, 'B');
    assert.equal(stub.events.filter((event) => event === 'free:store-a').length, 1);
    assert.notEqual(mod.retiringDisposalForStore('store-a'), null);
    assert.equal(tabLockFor('store-a'), lockAAfterNormal);
    assert.equal(tabLockFor('store-b'), lockBAfterAck);

    let rejectDeclinedSettled = false;
    void mod.switchAccount('A').then(() => {
      rejectDeclinedSettled = true;
    });
    await flush();
    assert.equal(rejectDeclinedSettled, true);
    assert.equal(stub.activeId, 'B');
    await assert.rejects(
      mod.resume({
        userId: 'A',
        accessToken: 'token',
        deviceId: 'device',
        homeserverUrl: 'https://example.invalid',
        session: stub.accounts.A.session,
        store: stub.accounts.A.store,
      }),
      /still closing/
    );
    assert.equal(tabLockFor('store-a'), lockAAfterNormal);
  } finally {
    heldTabLocks.forEach((lock) => lock.dispose());
    globals.setTimeout = realSetTimeout;
    globals.clearTimeout = realClearTimeout;
    Object.defineProperty(globalThis, 'navigator', {
      value: originalNavigator,
      configurable: true,
    });
    delete globals.window;
    delete globals.localStorage;
    delete globals.indexedDB;
    delete globals.__mudrixInitMatrixSwitchStub;
    delete globals.__mudrixInitMatrixEnv;
  }
});
