/**
 * Debounces calls to `fn`, keeping only the latest value. `cancel()` clears the timer and
 * bumps a generation token, so a callback that still fires afterwards (clear raced the timer,
 * the owner unmounted) is ignored instead of acting on stale input. Timers are injectable.
 */
export interface LatestDebouncer<Value> {
  schedule: (value: Value) => void;
  cancel: () => void;
  readonly pending: boolean;
}

export interface LatestDebouncerTimers {
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}

export function createLatestDebouncer<Value>(
  delayMs: number,
  fn: (value: Value) => void,
  timers: LatestDebouncerTimers = {}
): LatestDebouncer<Value> {
  const setTimer = timers.setTimeoutFn ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer = timers.clearTimeoutFn ?? ((handle) => clearTimeout(handle as never));
  let timer: unknown = null;
  let generation = 0;

  return {
    schedule: (value) => {
      if (timer !== null) clearTimer(timer);
      const mine = ++generation;
      timer = setTimer(() => {
        timer = null;
        if (generation !== mine) return;
        fn(value);
      }, delayMs);
    },
    cancel: () => {
      generation++;
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
    },
    get pending() {
      return timer !== null;
    },
  };
}
