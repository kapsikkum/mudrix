// Lists mount many rows at once, and every row asks for a profile. This queue caps how many of
// those requests run together, and keeps one slow homeserver from holding the others up.

/** How many profile requests hold a slot at the same time. */
export const MAX_CONCURRENT_PROFILE_FETCHES = 4;
/** A request still running after this long gives its slot to the next one. */
export const SLOW_PROFILE_MS = 2000;
/** How many requests may keep running without a slot. */
export const MAX_SLOW_PROFILE_FETCHES = 12;

type Slot = { slow: boolean };
type Waiter = { key: string; start: (inSlot: boolean) => void };

let holding = 0;
let slow = 0;
const waiting: Waiter[] = [];
// Past SLOW_PROFILE_MS, but there was no room among the slow ones to give the slot back.
const overdue = new Set<Slot>();

function pump(): void {
  for (const slot of overdue) {
    if (slow >= MAX_SLOW_PROFILE_FETCHES) break;
    overdue.delete(slot);
    slot.slow = true;
    holding -= 1;
    slow += 1;
  }
  // Newest first: the rows asked for last are the ones on screen now.
  while (holding < MAX_CONCURRENT_PROFILE_FETCHES) {
    const next = waiting.pop();
    if (!next) break;
    next.start(true);
  }
}

async function runInSlot<T>(run: () => Promise<T>): Promise<T> {
  holding += 1;
  const slot: Slot = { slow: false };
  const timer = setTimeout(() => {
    overdue.add(slot);
    pump();
  }, SLOW_PROFILE_MS);
  try {
    return await run();
  } finally {
    clearTimeout(timer);
    overdue.delete(slot);
    if (slot.slow) slow -= 1;
    else holding -= 1;
    pump();
  }
}

/**
 * Runs a profile request for `key` (a user ID) when there is room for it.
 *
 * An urgent request starts at once and takes no slot. A request that waits can be given up with
 * `signal`: it then never starts and rejects with an `AbortError`.
 */
export function queueProfileFetch<T>(
  key: string,
  run: () => Promise<T>,
  opts?: { urgent?: boolean; signal?: AbortSignal }
): Promise<T> {
  if (opts?.urgent) return (async () => run())();
  if (holding < MAX_CONCURRENT_PROFILE_FETCHES) return runInSlot(run);

  const signal = opts?.signal;
  const aborted = () => new DOMException('The profile request was cancelled', 'AbortError');
  if (signal?.aborted) return Promise.reject(aborted());

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      const index = waiting.indexOf(waiter);
      if (index >= 0) waiting.splice(index, 1);
      reject(aborted());
    };
    const waiter: Waiter = {
      key,
      start: (inSlot) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(inSlot ? runInSlot(run) : (async () => run())());
      },
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    waiting.push(waiter);
  });
}

/** Starts a request for `key` that is still waiting, without a slot. Does nothing otherwise. */
export function promoteProfileFetch(key: string): void {
  for (let i = waiting.length - 1; i >= 0; i -= 1) {
    if (waiting[i].key !== key) continue;
    const [waiter] = waiting.splice(i, 1);
    waiter.start(false);
  }
}

/** The queue's counters, for tests. */
export function profileFetchQueueState(): { holding: number; slow: number; waiting: number } {
  return { holding, slow, waiting: waiting.length };
}
