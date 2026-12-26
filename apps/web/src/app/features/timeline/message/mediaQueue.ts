export type MediaPriority = 'high' | 'low';

/** At most this many timeline media downloads run at once; the rest wait their turn. */
export const MAX_CONCURRENT_MEDIA_LOADS = 6;

/** Loads for media that is not on screen take at most this many, so media on screen finds a free one. */
export const LOW_PRIORITY_SLOTS = MAX_CONCURRENT_MEDIA_LOADS - 2;

export interface MediaLoadOptions {
  /**
   * Media on screen goes first; media near it waits behind. Defaults to `low`. A function is
   * asked again each time a load is picked, so a row that scrolled into view moves ahead.
   */
  priority?: MediaPriority | (() => MediaPriority);
  /**
   * The caller went away. A load nobody waits for any more is dropped while it is still queued;
   * one that already started runs to the end, so its result lands in the cache.
   */
  signal?: AbortSignal;
}

interface Task {
  key: string;
  run: () => Promise<unknown>;
  /** Who waits for it, by signal (`null` for callers without one), with their priority. */
  waiters: Map<AbortSignal | null, () => MediaPriority>;
  started: boolean;
  /** It took one of the low-priority slots when it started. */
  low: boolean;
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

const tasks = new Map<string, Task>();
const pending: Task[] = [];
let active = 0;
let activeLow = 0;

function abortError(): Error {
  return new DOMException('Media load cancelled', 'AbortError');
}

/** True for the error a load rejects with when it was dropped before it started. */
export function isMediaLoadAborted(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function isHigh(task: Task): boolean {
  for (const priority of task.waiters.values()) {
    if (priority() === 'high') return true;
  }
  return false;
}

// Newest request first: while scrolling, the rows asked for last are the ones in view.
function takeNext(): Task | undefined {
  let newestLow = -1;
  for (let index = pending.length - 1; index >= 0; index--) {
    if (isHigh(pending[index])) return pending.splice(index, 1)[0];
    if (newestLow === -1) newestLow = index;
  }
  if (newestLow === -1 || activeLow >= LOW_PRIORITY_SLOTS) return undefined;
  const task = pending.splice(newestLow, 1)[0];
  task.low = true;
  return task;
}

function pump(): void {
  while (active < MAX_CONCURRENT_MEDIA_LOADS && pending.length > 0) {
    const task = takeNext();
    if (!task) return;
    task.started = true;
    active++;
    if (task.low) activeLow++;
    let result: Promise<unknown>;
    try {
      result = task.run();
    } catch (error) {
      result = Promise.reject(error);
    }
    result.then(task.resolve, task.reject).finally(() => {
      active--;
      if (task.low) activeLow--;
      if (tasks.get(task.key) === task) tasks.delete(task.key);
      pump();
    });
  }
}

function release(task: Task, signal: AbortSignal): void {
  if (task.started) return;
  task.waiters.delete(signal);
  if (task.waiters.size > 0) return;
  const index = pending.indexOf(task);
  if (index !== -1) pending.splice(index, 1);
  if (tasks.get(task.key) === task) tasks.delete(task.key);
  task.reject(abortError());
}

/**
 * Runs `run` for `key` with bounded concurrency. Requests for the same key share one run (the
 * first request's `run` is used). Of the queued ones, those a caller calls `high` go first and
 * the newest goes before older ones; a request whose callers all aborted before it started is
 * dropped.
 */
export function queueMediaLoad<T>(
  key: string,
  run: () => Promise<T>,
  options: MediaLoadOptions = {}
): Promise<T> {
  const { priority = 'low', signal } = options;
  if (signal?.aborted) return Promise.reject(abortError());
  const getPriority = typeof priority === 'function' ? priority : () => priority;

  let task = tasks.get(key);
  if (!task) {
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Callers that went away are told through their own signal, not through this promise.
    promise.catch(() => {});
    const waiters: Task['waiters'] = new Map();
    task = { key, run, waiters, started: false, low: false, promise, resolve, reject };
    tasks.set(key, task);
    pending.push(task);
  }

  const current = task;
  if (!current.started) {
    // A caller without a signal never goes away, so the load is never dropped. One that asks
    // again with the same signal (on each render) still counts once.
    const known = current.waiters.has(signal ?? null);
    current.waiters.set(signal ?? null, getPriority);
    if (signal && !known) {
      signal.addEventListener('abort', () => release(current, signal), { once: true });
    }
    pump();
  }
  return current.promise as Promise<T>;
}

/** Starts what can start now: called when media came on screen, which can move it ahead. */
export function recheckMediaQueue(): void {
  pump();
}

/**
 * Forgets every load (on sign-out, account switch or a cache clear): queued ones are dropped,
 * and running ones finish without later requests joining them.
 */
export function clearMediaQueue(): void {
  const dropped = pending.splice(0, pending.length);
  tasks.clear();
  for (const task of dropped) task.reject(abortError());
}
