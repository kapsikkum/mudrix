/**
 * One live client per account store.
 *
 * Two tabs restoring the same store are two clients behind one Matrix device: their syncs
 * compete for the to-device room keys, so whichever tab misses a key shows incoming messages as
 * "waiting for the key" even though the other tab decrypted them. The store belongs to one tab at
 * a time; another tab waits and can take over once the holder has stopped its client.
 *
 * Web Locks are released by the browser when a page goes away, a crash included, so a closed tab
 * cannot leave a lock behind. Where the API is unavailable (a plain-http origin), the guard steps
 * aside and the app behaves as before.
 */

export type TabLockState = 'pending' | 'acquired' | 'otherTab';

export interface TabLockHandlers {
  /** Called with the current state on subscribe, and on every change afterwards. */
  onState?: (state: TabLockState) => void;
  /** Another tab asked for the lock: stop the client and let go of the store. */
  onTakenOver?: () => void | Promise<void>;
  /**
   * This guard was disposed (its lock released) while subscribed. `current` keeps its
   * last state, so a subscriber gating on it alone would keep treating the store as
   * held; it must drop this guard and reacquire a fresh one instead.
   */
  onDisposed?: () => void;
}

/** The part of the Web Locks API the guard uses, small enough to fake in tests. */
export interface TabLocks {
  request(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown) => Promise<void>
  ): Promise<void>;
}

const TAKEOVER = 'take-over';
const CHANNEL_PREFIX = 'mudrix-tabs:';

/**
 * How long a takeover waits for the holding tab to stop its client and release the
 * lock. The holder's stop path is itself bounded in places, but its client free is
 * not, so an unbounded wait here can spin forever on a wedged holder (#437).
 */
export const TAKEOVER_TIMEOUT_MS = 10_000;

function browserLocks(): TabLocks | null {
  if (typeof navigator === 'undefined' || !navigator.locks) return null;
  return navigator.locks as unknown as TabLocks;
}

function browserChannel(name: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === 'undefined') return null;
  try {
    return new BroadcastChannel(name);
  } catch {
    return null;
  }
}

/** Guards created through `tabLockFor`, one per store key, shared by a page's mounts. */
const guards = new Map<string, TabLock>();

export class TabLock {
  private state: TabLockState = 'pending';
  private release: (() => void) | null = null;
  private releaseBarrier: (() => Promise<void> | null) | null = null;
  private releaseGeneration = 0;
  private handlers: TabLockHandlers = {};
  private closed = false;
  private readonly key: string;
  private readonly locks: TabLocks | null;
  private readonly channel: BroadcastChannel | null;

  constructor(
    key: string,
    locks: TabLocks | null = browserLocks(),
    channel: BroadcastChannel | null = browserChannel(`${CHANNEL_PREFIX}${key}`)
  ) {
    this.key = key;
    this.locks = locks;
    this.channel = channel;
    if (this.channel) {
      this.channel.onmessage = (event: MessageEvent) => {
        const data = event.data as { type?: unknown; key?: unknown } | null;
        if (data?.type === TAKEOVER && data.key === key) void this.stopForOtherTab();
      };
    }
    if (!this.locks) {
      // No Web Locks: the guard cannot keep tabs apart, so leave the app as it was.
      this.state = 'acquired';
      return;
    }
    void this.acquire();
  }

  get current(): TabLockState {
    return this.state;
  }

  /** Whether `dispose()` has released this guard. Its `current` state is stale afterwards. */
  get isClosed(): boolean {
    return this.closed;
  }

  subscribe(handlers: TabLockHandlers): () => void {
    if (this.closed) {
      // Never report the stale last state (often `acquired`) of a disposed guard.
      handlers.onDisposed?.();
      return () => {};
    }
    this.handlers = handlers;
    handlers.onState?.(this.state);
    return () => {
      if (this.handlers === handlers) this.handlers = {};
    };
  }

  /**
   * Asks the holding tab to stop and waits for the lock, then reports whether this tab may use
   * the store. A holder that is stuck can be closed by the person; the browser releases its lock.
   * The wait is bounded: on timeout the tab stays in `otherTab` (a late grant is released
   * at once, never held), so the person can retry instead of waiting forever.
   */
  async takeOver(timeoutMs: number = TAKEOVER_TIMEOUT_MS): Promise<boolean> {
    // A disposed guard keeps its last state, often `acquired`; it holds no lock,
    // so it must never report a takeover as granted.
    if (this.closed) return false;
    if (this.state === 'acquired') return true;
    if (!this.locks) return false;
    this.channel?.postMessage({ type: TAKEOVER, key: this.key });
    const release = await this.request(false, timeoutMs);
    if (!release || this.closed) {
      release?.();
      return false;
    }
    this.release = release;
    this.change('acquired');
    return true;
  }

  /**
   * Delays a takeover releasing this lock until the registered work settles. A deferred
   * client disposal (account switch on CEF) registers here: the old client is still
   * draining its store, so another tab must not be handed the store until it is actually
   * freed. A provider is evaluated at takeover time, so work registered after this guard
   * mounted (or after its screen unmounted) is still honoured. This is a setter, not a
   * list: re-registering (e.g. a remount) replaces the previous barrier. Without a
   * takeover the lock stays held until `dispose()` or `releaseWhenCompleted` lets it go.
   */
  holdReleaseUntil(work: Promise<void> | (() => Promise<void> | null)): void {
    this.releaseBarrier = typeof work === 'function' ? work : () => work;
  }

  /**
   * Releases this lock once `work` completes, with no takeover needed. A transition that
   * has already ended this store's client in the background (an in-place account switch)
   * registers its disposal here: the lock must outlive the draining client, then go in
   * the same breath, or this tab keeps the store from every other tab until its page
   * dies. Only fulfilment releases — if the disposal itself fails, the lock stays held
   * (a takeover or the page going away still frees it) rather than handing the store
   * over under a client whose free did not finish. Registering again replaces the
   * earlier work, mirroring `holdReleaseUntil`.
   */
  releaseWhenCompleted(work: Promise<void>): void {
    if (this.closed) return;
    const generation = ++this.releaseGeneration;
    void work.then(
      () => {
        if (!this.closed && generation === this.releaseGeneration) this.dispose();
      },
      () => {}
    );
  }

  /**
   * Releases the lock now. The page going away releases it too. A disposed guard is also
   * dropped from the registry and its takeover handlers forgotten, so the next
   * `tabLockFor` for the store builds a fresh guard instead of reusing this closed one
   * (whose channel is shut and which a late takeover must never act through). A
   * subscriber is notified through `onDisposed` (after the registry drop) so it can
   * reacquire instead of restoring on a guard that no longer holds the lock.
   */
  dispose(): void {
    if (this.closed) return;
    const onDisposed = this.handlers.onDisposed;
    this.closed = true;
    this.handlers = {};
    this.releaseBarrier = null;
    this.release?.();
    this.release = null;
    this.channel?.close();
    if (guards.get(this.key) === this) guards.delete(this.key);
    // Notify last, once the registry no longer holds this guard: a subscriber that
    // reacquires synchronously must get (and register) a fresh guard, not this one.
    onDisposed?.();
  }

  private async acquire(): Promise<void> {
    const release = await this.request(true);
    if (this.closed) {
      release?.();
      return;
    }
    if (!release) {
      this.change('otherTab');
      return;
    }
    this.release = release;
    this.change('acquired');
  }

  private request(ifAvailable: boolean, timeoutMs?: number): Promise<(() => void) | null> {
    const locks = this.locks;
    if (!locks) return Promise.resolve(() => {});
    return new Promise((resolve) => {
      let settled = false;
      let expired = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (value: (() => void) | null) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        resolve(value);
      };
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          expired = true;
          settle(null);
        }, timeoutMs);
      }
      locks
        .request(this.key, { ifAvailable }, async (lock) => {
          // A grant that arrives after the timeout (or after dispose) is released
          // by returning at once: holding it would leak the lock behind the waiter.
          if (!lock || this.closed || expired) {
            settle(null);
            return;
          }
          await new Promise<void>((release) => settle(release));
        })
        .catch(() => settle(null));
    });
  }

  /**
   * Awaits the current release barrier. `'failed'` means the barrier work rejected (or
   * its provider threw): the guarded work's status is unknown, so a takeover must
   * neither run the holder's stop nor release the lock — it holds until unload.
   */
  private async awaitReleaseBarrier(): Promise<'none' | 'done' | 'failed'> {
    let barrier: Promise<void> | null = null;
    try {
      barrier = this.releaseBarrier?.() ?? null;
    } catch {
      return 'failed';
    }
    if (!barrier) return 'none';
    try {
      await barrier;
      return 'done';
    } catch {
      return 'failed';
    }
  }

  private async stopForOtherTab(): Promise<void> {
    // A guard released by its own transition (`releaseWhenCompleted`/`dispose`) is gone:
    // a takeover message still in flight for it must not stop whatever client this tab
    // serves now.
    if (this.closed || this.state !== 'acquired') return;
    // Show the notice first: the app's screens must not keep using a client that is being freed.
    this.change('otherTab');
    let failed = false;
    try {
      // A retiring disposal in flight owns this store's client (a switch is already
      // ending it): await that instead of running `onTakenOver`, which would end the
      // same client a second time. With no barrier, run the ordinary takeover, then
      // recheck in case a barrier was registered while it ran. A failed barrier means
      // the disposal's outcome is unknown: do not stop anything and do not let go.
      const first = await this.awaitReleaseBarrier();
      if (first === 'failed') {
        failed = true;
      } else if (first === 'none') {
        await this.handlers.onTakenOver?.();
        if ((await this.awaitReleaseBarrier()) === 'failed') failed = true;
      }
    } finally {
      if (!failed) {
        this.release?.();
        this.release = null;
      }
    }
  }

  private change(state: TabLockState): void {
    if (this.state === state) return;
    this.state = state;
    this.handlers.onState?.(state);
  }
}

/** The guard for one store, shared by everything a page mounts on it. */
export function tabLockFor(storeLocation: string): TabLock {
  const key = `mudrix-store:${storeLocation}`;
  let guard = guards.get(key);
  // `dispose()` already drops its guard from the registry; never hand a closed one
  // out again even if a stale entry somehow survived.
  if (guard?.isClosed) {
    guards.delete(key);
    guard = undefined;
  }
  if (!guard) {
    guard = new TabLock(key);
    guards.set(key, guard);
  }
  return guard;
}

/**
 * The guard this page currently holds for a store, if any, without creating one.
 * Store transitions use it to release exactly the lock this tab holds once its client
 * is disposed; creating a guard there would briefly contend for a store this tab may
 * never have served.
 */
export function tabLockIfHeld(storeLocation: string): TabLock | null {
  return guards.get(`mudrix-store:${storeLocation}`) ?? null;
}
