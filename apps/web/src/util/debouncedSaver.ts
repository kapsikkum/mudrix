/**
 * Coalesces bursts of saves into one write after a quiet delay, while keeping every caller
 * waiting until that write lands. `flush()` writes immediately (blur, close, unmount) instead
 * of dropping the pending save with the timer. Timers are injectable for tests.
 */
export interface DebouncedSaver {
  /** Marks the data dirty and (re)starts the delay; resolves only after the write succeeds. */
  schedule: () => Promise<void>;
  /** Writes now if a save is pending; resolves when the write (and any queued one) settles. */
  flush: () => Promise<void>;
  /** Whether a save is scheduled, queued behind a write, or in flight. */
  readonly pending: boolean;
}

export interface DebouncedSaverOptions {
  delayMs: number;
  write: () => Promise<void> | void;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

export function createDebouncedSaver(options: DebouncedSaverOptions): DebouncedSaver {
  const setTimer = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimerFn = options.clearTimeoutFn ?? ((handle) => clearTimeout(handle as never));
  let timer: unknown = null;
  let dirty = false;
  let writing: Promise<void> | null = null;
  let waiters: Array<{ resolve: () => void; reject: (err: unknown) => void }> = [];

  const clearTimer = () => {
    if (timer !== null) {
      clearTimerFn(timer);
      timer = null;
    }
  };

  const startWrite = (): Promise<void> => {
    clearTimer();
    if (writing) {
      // A newer save landed while a write is in flight: run it once this one settles.
      return writing.then(
        () => (dirty ? startWrite() : undefined),
        () => (dirty ? startWrite() : undefined)
      );
    }
    if (!dirty) return Promise.resolve();
    dirty = false;
    const mine = waiters;
    waiters = [];
    writing = (async () => {
      try {
        await options.write();
        for (const waiter of mine) waiter.resolve();
      } catch (err) {
        // Keep the data dirty so a later flush retries it; this round's callers still hear why.
        dirty = true;
        for (const waiter of mine) waiter.reject(err);
        throw err;
      } finally {
        writing = null;
      }
    })();
    return writing;
  };

  const flush = (): Promise<void> => {
    clearTimer();
    if (writing) {
      return writing.then(
        () => (dirty ? startWrite() : undefined),
        () => (dirty ? startWrite() : undefined)
      );
    }
    return startWrite();
  };

  return {
    schedule: () => {
      dirty = true;
      clearTimer();
      timer = setTimer(() => {
        timer = null;
        void startWrite().catch(() => {});
      }, options.delayMs);
      return new Promise<void>((resolve, reject) => {
        waiters.push({ resolve, reject });
      });
    },
    flush,
    get pending() {
      return dirty || writing !== null || timer !== null;
    },
  };
}
