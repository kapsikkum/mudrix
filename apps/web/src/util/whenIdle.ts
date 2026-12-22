const FALLBACK_DELAY_MS = 2_000;

/** Runs `task` when the browser has nothing better to do; returns a function that calls it off. */
export function whenIdle(task: () => void): () => void {
  // Safari has no requestIdleCallback
  if (typeof window.requestIdleCallback !== 'function') {
    const timer = setTimeout(task, FALLBACK_DELAY_MS);
    return () => clearTimeout(timer);
  }
  const handle = window.requestIdleCallback(task, { timeout: 10_000 });
  return () => window.cancelIdleCallback(handle);
}
