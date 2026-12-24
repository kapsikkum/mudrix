export type MediaPriority = 'high' | 'low';

/** At most this many timeline media downloads run at once; the rest wait their turn. */
export const MAX_CONCURRENT_MEDIA_LOADS = 6;

export interface MediaLoadOptions {
  /** Media on screen goes first; media near it waits behind. Defaults to `low`. */
  priority?: MediaPriority;
  /**
   * The caller went away. A load nobody waits for any more is dropped while it is still queued;
   * one that already started runs to the end, so its result lands in the cache.
   */
  signal?: AbortSignal;
}

interface Task {
  key: string;
  run: () => Promise<unknown>;
  priority: MediaPriority;
  waiters: number;
  started: boolean;
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

const tasks = new Map<string, Task>();
const pending: Task[] = [];
let active = 0;

function abortError(): Error {
  return new DOMException('Media load cancelled', 'AbortError');
}

/** True for the error a load rejects with when it was dropped before it started. */
export function isMediaLoadAborted(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

function takeNext(): Task | undefined {
  const index = pending.findIndex((task) => task.priority === 'high');
  return pending.splice(index === -1 ? 0 : index, 1)[0];
}

function pump(): void {
  while (active < MAX_CONCURRENT_MEDIA_LOADS && pending.length > 0) {
    const task = takeNext();
    if (!task) return;
    task.started = true;
    active++;
    let result: Promise<unknown>;
    try {
      result = task.run();
    } catch (error) {
      result = Promise.reject(error);
    }
    result.then(task.resolve, task.reject).finally(() => {
      active--;
      if (tasks.get(task.key) === task) tasks.delete(task.key);
      pump();
    });
  }
}

function release(task: Task): void {
  task.waiters--;
  if (task.waiters > 0 || task.started) return;
  const index = pending.indexOf(task);
  if (index !== -1) pending.splice(index, 1);
  if (tasks.get(task.key) === task) tasks.delete(task.key);
  task.reject(abortError());
}

/**
 * Runs `run` for `key` with bounded concurrency. Requests for the same key share one run (the
 * first request's `run` is used), a `high` request moves a queued one ahead, and a request whose
 * callers all aborted before it started is dropped.
 */
export function queueMediaLoad<T>(
  key: string,
  run: () => Promise<T>,
  options: MediaLoadOptions = {}
): Promise<T> {
  const { priority = 'low', signal } = options;
  if (signal?.aborted) return Promise.reject(abortError());

  let task = tasks.get(key);
  if (task) {
    task.waiters++;
    if (priority === 'high') task.priority = 'high';
  } else {
    let resolve!: (value: unknown) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    // Callers that went away are told through their own signal, not through this promise.
    promise.catch(() => {});
    task = { key, run, priority, waiters: 1, started: false, promise, resolve, reject };
    tasks.set(key, task);
    pending.push(task);
  }

  const current = task;
  // A caller without a signal never goes away, so the load is never dropped.
  if (signal) signal.addEventListener('abort', () => release(current), { once: true });
  else current.waiters = Number.POSITIVE_INFINITY;
  pump();
  return current.promise as Promise<T>;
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
