import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TabLock,
  tabLockFor,
  tabLockIfHeld,
  type TabLocks,
  type TabLockState,
} from '../src/client/singleTab.ts';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** One lock at a time, like the Web Locks API's exclusive mode. */
class FakeLocks implements TabLocks {
  private busy = false;
  private waiters: Array<() => void> = [];

  request(
    _name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<void>
  ): Promise<void> {
    return new Promise<void>((resolve) => {
      const grant = async () => {
        this.busy = true;
        try {
          await callback({});
        } finally {
          this.busy = false;
          resolve();
          this.waiters.shift()?.();
        }
      };
      if (!this.busy) void grant();
      else if (options.ifAvailable) void callback(null).then(() => resolve());
      else this.waiters.push(() => void grant());
    });
  }
}

/** Delivers messages to the other tabs, never back to the sender. */
class FakeChannel {
  onmessage: ((event: MessageEvent) => void) | null = null;
  private readonly bus: Set<FakeChannel>;

  constructor(bus: Set<FakeChannel>) {
    this.bus = bus;
    bus.add(this);
  }

  postMessage(data: unknown): void {
    for (const channel of this.bus) {
      if (channel !== this) channel.onmessage?.({ data } as MessageEvent);
    }
  }

  close(): void {
    this.bus.delete(this);
  }
}

function guard(key: string, locks: TabLocks, bus: Set<FakeChannel>): TabLock {
  return new TabLock(key, locks, new FakeChannel(bus) as unknown as BroadcastChannel);
}

test('the first tab takes its store', async () => {
  const locks = new FakeLocks();
  const tab = guard('store-a', locks, new Set());
  const states: TabLockState[] = [];
  tab.subscribe({ onState: (state) => states.push(state) });
  await settle();

  assert.equal(tab.current, 'acquired');
  assert.deepEqual(states, ['pending', 'acquired']);
});

test('a second tab waits, and takes over only after the first stopped', async () => {
  const locks = new FakeLocks();
  const bus = new Set<FakeChannel>();
  const first = guard('store-b', locks, bus);
  let takenOver = false;
  let firstStoppedBeforeTakeover: boolean | null = null;
  first.subscribe({ onState: () => {}, onTakenOver: () => void (takenOver = true) });
  await settle();

  const second = guard('store-b', locks, bus);
  second.subscribe({
    onState: (state) => {
      if (state === 'acquired') firstStoppedBeforeTakeover = takenOver;
    },
  });
  await settle();

  assert.equal(first.current, 'acquired');
  assert.equal(second.current, 'otherTab');

  assert.equal(await second.takeOver(), true);
  assert.equal(takenOver, true);
  assert.equal(firstStoppedBeforeTakeover, true);
  assert.equal(first.current, 'otherTab');
  assert.equal(second.current, 'acquired');
});

test('a takeover that times out gives up and releases the late grant', async () => {
  const locks = new FakeLocks();
  const bus = new Set<FakeChannel>();
  const first = guard('store-t', locks, bus);
  // The holder never stops: its stop path wedges inside the handler, so the
  // lock is not released when the takeover message arrives.
  first.subscribe({ onState: () => {}, onTakenOver: () => new Promise<void>(() => {}) });
  await settle();

  const second = guard('store-t', locks, bus);
  second.subscribe({ onState: () => {} });
  await settle();
  assert.equal(second.current, 'otherTab');

  assert.equal(await second.takeOver(20), false);
  assert.equal(second.current, 'otherTab');

  // The holder finally lets go: the queued grant arrives after the timeout and
  // must be released at once, not held behind the tab that gave up waiting.
  first.dispose();
  await settle();
  await settle();
  assert.equal(second.current, 'otherTab');

  const third = guard('store-t', locks, bus);
  third.subscribe({ onState: () => {} });
  await settle();
  assert.equal(third.current, 'acquired');
});

test('a deferred disposal holds the lock against takeover until it settles, without a duplicate takeover stop', async () => {
  const locks = new FakeLocks();
  const bus = new Set<FakeChannel>();
  const holder = guard('store-retiring', locks, bus);
  let takenOver = false;
  holder.subscribe({
    onState: () => {},
    onTakenOver: () => void (takenOver = true),
  });
  await settle();
  assert.equal(holder.current, 'acquired');

  // A switch away is already ending this store's client and its disposal is draining
  // in the background. Registering twice replaces (setter), it does not accumulate.
  holder.holdReleaseUntil(new Promise<void>(() => {}));
  let settleDisposal: () => void = () => {};
  holder.holdReleaseUntil(
    new Promise<void>((resolve) => {
      settleDisposal = resolve;
    })
  );

  const second = guard('store-retiring', locks, bus);
  second.subscribe({ onState: () => {} });
  await settle();
  assert.equal(second.current, 'otherTab');
  assert.equal(await second.takeOver(30), false);
  // The barrier was present, so the ordinary takeover stop was not run against the
  // same client a switch is already ending.
  assert.equal(takenOver, false);

  const third = guard('store-retiring', locks, bus);
  third.subscribe({ onState: () => {} });
  await settle();
  assert.equal(third.current, 'otherTab');

  settleDisposal();
  await settle();
  await settle();

  const fourth = guard('store-retiring', locks, bus);
  fourth.subscribe({ onState: () => {} });
  await settle();
  assert.equal(fourth.current, 'acquired');
  assert.equal(takenOver, false);
});

test('a barrier that rejects holds the lock: no holder stop, no release to the takeover', async () => {
  const locks = new FakeLocks();
  const bus = new Set<FakeChannel>();
  const holder = guard('store-barrier-failed', locks, bus);
  let takenOver = false;
  holder.subscribe({
    onState: () => {},
    onTakenOver: () => void (takenOver = true),
  });
  await settle();
  assert.equal(holder.current, 'acquired');

  // The disposal's native acknowledgment failed: its outcome is unknown, so the
  // takeover must not slip past on the rejection.
  const failed = Promise.reject(new Error('native release failed'));
  failed.catch(() => {});
  holder.holdReleaseUntil(failed);

  const second = guard('store-barrier-failed', locks, bus);
  second.subscribe({ onState: () => {} });
  await settle();
  assert.equal(second.current, 'otherTab');
  assert.equal(await second.takeOver(30), false);
  assert.equal(takenOver, false);

  const third = guard('store-barrier-failed', locks, bus);
  third.subscribe({ onState: () => {} });
  await settle();
  // Still held: a fresh tab cannot take the store either.
  assert.equal(third.current, 'otherTab');
  assert.equal(takenOver, false);

  holder.dispose();
  await settle();
  await settle();
  const fourth = guard('store-barrier-failed', locks, bus);
  fourth.subscribe({ onState: () => {} });
  await settle();
  assert.equal(fourth.current, 'acquired');
  assert.equal(takenOver, false);
});

test('completing registered work releases the lock without a takeover, with no premature release', async () => {
  const locks = new FakeLocks();
  const bus = new Set<FakeChannel>();
  const holder = guard('store-released', locks, bus);
  // Stands in for stopping the current client: after this guard let go of its store,
  // nothing it receives may run this against whatever the tab serves now.
  let takenOver = false;
  holder.subscribe({
    onState: () => {},
    onTakenOver: () => void (takenOver = true),
  });
  await settle();
  assert.equal(holder.current, 'acquired');

  let completeWork: () => void = () => {};
  holder.releaseWhenCompleted(
    new Promise<void>((resolve) => {
      completeWork = resolve;
    })
  );

  const waiter = guard('store-released', locks, bus);
  waiter.subscribe({ onState: () => {} });
  await settle();
  // The disposal is still unresolved, so the store is not handed over early.
  assert.equal(waiter.current, 'otherTab');

  completeWork();
  await settle();
  await settle();

  // Released on completion alone: a fresh tab takes the store with no takeover message
  // sent and no holder stop run (reacquisition after release is a clean new guard).
  const reacquired = guard('store-released', locks, new Set());
  reacquired.subscribe({ onState: () => {} });
  await settle();
  assert.equal(reacquired.current, 'acquired');
  assert.equal(takenOver, false);

  // A stale takeover aimed at the released guard afterwards does not resurrect it or
  // run its handler; the tab that timed out stays out, and the new holder is untouched.
  assert.equal(await waiter.takeOver(20), false);
  assert.equal(takenOver, false);
  assert.equal(reacquired.current, 'acquired');

  reacquired.dispose();
  await settle();
  await settle();
  assert.equal(waiter.current, 'otherTab');
  assert.equal(takenOver, false);
});

test('registered work that fails leaves the lock held', async () => {
  const locks = new FakeLocks();
  const bus = new Set<FakeChannel>();
  const holder = guard('store-failed-free', locks, bus);
  holder.subscribe({ onState: () => {} });
  await settle();
  assert.equal(holder.current, 'acquired');

  holder.releaseWhenCompleted(Promise.reject(new Error('free failed')));
  await settle();
  await settle();

  const waiter = guard('store-failed-free', locks, bus);
  waiter.subscribe({ onState: () => {} });
  await settle();
  assert.equal(holder.current, 'acquired');
  assert.equal(waiter.current, 'otherTab');
  holder.dispose();
});

test('re-registering completion work replaces the earlier registration', async () => {
  const locks = new FakeLocks();
  const bus = new Set<FakeChannel>();
  const holder = guard('store-replaced-work', locks, bus);
  holder.subscribe({ onState: () => {} });
  await settle();
  assert.equal(holder.current, 'acquired');

  let completeFirst: () => void = () => {};
  let completeSecond: () => void = () => {};
  holder.releaseWhenCompleted(
    new Promise<void>((resolve) => {
      completeFirst = resolve;
    })
  );
  holder.releaseWhenCompleted(
    new Promise<void>((resolve) => {
      completeSecond = resolve;
    })
  );

  completeFirst();
  await settle();
  await settle();
  const waiter = guard('store-replaced-work', locks, bus);
  waiter.subscribe({ onState: () => {} });
  await settle();
  // The replaced work settling must not release the lock under the current disposal.
  assert.equal(waiter.current, 'otherTab');

  completeSecond();
  await settle();
  await settle();
  const reacquired = guard('store-replaced-work', locks, new Set());
  reacquired.subscribe({ onState: () => {} });
  await settle();
  assert.equal(reacquired.current, 'acquired');
  reacquired.dispose();
});

test('dispose notifies onDisposed once and leaves a stale state behind a closed guard (#479)', async () => {
  const locks = new FakeLocks();
  const tab = guard('store-disposed-notify', locks, new Set());
  let disposed = 0;
  tab.subscribe({ onState: () => {}, onDisposed: () => void (disposed += 1) });
  await settle();
  assert.equal(tab.current, 'acquired');
  assert.equal(tab.isClosed, false);

  tab.dispose();
  // The last state survives disposal, so `current` alone still reads `acquired`:
  // a holder gating only on it (RequireAuth before the fix) restores lock-free.
  assert.equal(tab.isClosed, true);
  assert.equal(tab.current, 'acquired');
  assert.equal(disposed, 1);

  tab.dispose();
  assert.equal(disposed, 1);
  assert.equal(await tab.takeOver(), false);
});

test('subscribing to a disposed guard reports disposal, not its stale acquired state (#479)', async () => {
  const locks = new FakeLocks();
  const tab = guard('store-disposed-subscribe', locks, new Set());
  await settle();
  assert.equal(tab.current, 'acquired');
  tab.dispose();

  const states: TabLockState[] = [];
  let disposed = 0;
  tab.subscribe({
    onState: (state) => states.push(state),
    onDisposed: () => void (disposed += 1),
  });
  assert.deepEqual(states, []);
  assert.equal(disposed, 1);
});

test('a deferred A disposal landing under a mounted holder reacquires a fresh held guard (#479)', async () => {
  const locks = new FakeLocks();
  const bus = new Set<FakeChannel>();
  const holderA = guard('store-retiring-479', locks, bus);
  await settle();
  assert.equal(holderA.current, 'acquired');

  // The RequireAuth pattern: the held reference plus its subscribed state. A switch
  // away from A defers A's disposal; coming back to A resubscribes the same guard.
  let held: TabLock = holderA;
  let heldState: TabLockState = holderA.current;
  let completeDisposal: () => void = () => {};
  holderA.releaseWhenCompleted(
    new Promise<void>((resolve) => {
      completeDisposal = resolve;
    })
  );
  let disposeNotified: TabLock | null = null;
  const unsubscribe = holderA.subscribe({
    onState: (state) => void (heldState = state),
    onDisposed: () => {
      disposeNotified = held;
    },
  });
  assert.equal(heldState, 'acquired');

  completeDisposal();
  await settle();
  await settle();

  assert.equal(disposeNotified, holderA);
  // RequireAuth reacquires on the rerender the notification schedules, not
  // synchronously inside dispose(); mirror that here.
  held = guard('store-retiring-479', locks, bus);
  held.subscribe({ onState: (state) => void (heldState = state) });
  await settle();
  await settle();

  assert.equal(holderA.isClosed, true);
  assert.notEqual(held, holderA);
  assert.equal(held.isClosed, false);
  // The retry that used to restore through the closed A guard now waits on, and
  // then acquires through, a guard that actually holds the Web Lock.
  assert.equal(heldState, 'acquired');
  assert.equal(held.current, 'acquired');
  unsubscribe();
  held.dispose();
});

test('tabLockFor never re-hands a disposed guard after a deferred disposal (A -> B -> retry A) (#479)', async () => {
  // Registry guards use the runtime defaults (real BroadcastChannel, and
  // navigator.locks where the runtime provides it); what is under test is the
  // registry/disposal contract RequireAuth's retry relies on.
  const storeA = 'store-retry-479-a';
  const first = tabLockFor(storeA);
  let disposed = 0;
  first.subscribe({ onState: () => {}, onDisposed: () => void (disposed += 1) });
  await settle();
  assert.equal(first.current, 'acquired');
  assert.equal(tabLockIfHeld(storeA), first);

  // Switching A -> B defers A's disposal; logging out B back to A retries A.
  let completeDisposal: () => void = () => {};
  first.releaseWhenCompleted(
    new Promise<void>((resolve) => {
      completeDisposal = resolve;
    })
  );
  completeDisposal();
  await settle();
  await settle();

  assert.equal(first.isClosed, true);
  assert.equal(disposed, 1);
  assert.equal(tabLockIfHeld(storeA), null);

  const retried = tabLockFor(storeA);
  assert.notEqual(retried, first);
  assert.equal(retried.isClosed, false);
  await settle();
  await settle();
  assert.equal(retried.current, 'acquired');
  assert.equal(tabLockIfHeld(storeA), retried);
  retried.dispose();
});

test('stores are guarded apart, so another account can run beside the first', async () => {
  const bus = new Set<FakeChannel>();
  const first = guard('store-c', new FakeLocks(), bus);
  const other = guard('store-d', new FakeLocks(), bus);
  await settle();

  assert.equal(first.current, 'acquired');
  assert.equal(other.current, 'acquired');
});
