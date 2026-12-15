/**
 * Runs `worker` over `items` with at most `limit` calls in flight, and resolves with the results
 * in the order of `items`. Like `Promise.all` it rejects with the first error, so a worker that
 * must not stop the rest should catch its own failures.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await worker(items[index], index);
    }
  };
  const lanes = Math.min(Math.max(1, Math.floor(limit)), items.length);
  await Promise.all(Array.from({ length: lanes }, run));
  return results;
}

export interface TrailingThrottle {
  /** Asks for a run; calls made while one is already scheduled are folded into it. */
  (): void;
  /** Runs now if a run is scheduled. */
  flush(): void;
  /** Drops a scheduled run. */
  cancel(): void;
}

interface Timers {
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

const defaultTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Calls `fn` once, `waitMs` after the first request; every request made until then shares that
 * run. A steady stream of requests therefore runs `fn` at most once per `waitMs`.
 */
export function trailingThrottle(
  fn: () => void,
  waitMs: number,
  timers: Timers = defaultTimers
): TrailingThrottle {
  let handle: unknown = null;
  let scheduled = false;
  const run = () => {
    scheduled = false;
    handle = null;
    fn();
  };
  const throttled = (() => {
    if (scheduled) return;
    scheduled = true;
    handle = timers.setTimeout(run, waitMs);
  }) as TrailingThrottle;
  throttled.cancel = () => {
    if (!scheduled) return;
    timers.clearTimeout(handle);
    scheduled = false;
    handle = null;
  };
  throttled.flush = () => {
    if (!scheduled) return;
    throttled.cancel();
    fn();
  };
  return throttled;
}
