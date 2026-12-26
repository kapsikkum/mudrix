import { useCallback, useSyncExternalStore } from 'react';

type Entry = { mql: MediaQueryList; listeners: Set<() => void> };

// One MediaQueryList and one 'change' handler per query, shared by every caller. Entries stay for
// the session: the queries are a small fixed set, and a message row asks for one on every mount.
const entries = new Map<string, Entry>();

function entryFor(query: string): Entry {
  let entry = entries.get(query);
  if (!entry) {
    const listeners = new Set<() => void>();
    const mql = window.matchMedia(query);
    mql.addEventListener('change', () => {
      // Copied, so a listener that unsubscribes during the call does not skip another
      for (const listener of [...listeners]) listener();
    });
    entry = { mql, listeners };
    entries.set(query, entry);
  }
  return entry;
}

export function subscribeMediaQuery(query: string, listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const { listeners } = entryFor(query);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function mediaQueryMatches(query: string): boolean {
  return typeof window !== 'undefined' ? entryFor(query).mql.matches : false;
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((cb: () => void) => subscribeMediaQuery(query, cb), [query]);
  return useSyncExternalStore(
    subscribe,
    () => mediaQueryMatches(query),
    () => false
  );
}
