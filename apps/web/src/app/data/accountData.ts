/** The parts of the client this needs */
interface AccountDataSource {
  watchAccountData(eventType: string, listener: (content: unknown) => void): { cancel(): void };
}

interface Watch {
  /** `undefined` until the first answer; `null` when the account has none */
  content: unknown;
  listeners: Set<(content: unknown) => void>;
  idle: ReturnType<typeof setTimeout> | null;
  stop: () => void;
}

const LINGER_MS = 30_000;

const watches = new WeakMap<AccountDataSource, Map<string, Watch>>();

function watchFor(client: AccountDataSource, eventType: string): Watch {
  let byType = watches.get(client);
  if (!byType) {
    byType = new Map();
    watches.set(client, byType);
  }
  const existing = byType.get(eventType);
  if (existing) return existing;
  const watch: Watch = { content: undefined, listeners: new Set(), idle: null, stop: () => {} };
  byType.set(eventType, watch);
  const subscription = client.watchAccountData(eventType, (content) => {
    watch.content = content ?? null;
    [...watch.listeners].forEach((listener) => listener(watch.content));
  });
  watch.stop = () => {
    subscription.cancel();
    byType.delete(eventType);
  };
  return watch;
}

/**
 * Follows an account data event. Everyone following the same one shares a single core
 * subscription, which asks the server when it opens; it stays open for a moment after the last
 * one leaves, so moving between rooms doesn't ask again.
 */
export function watchAccountData(
  client: AccountDataSource,
  eventType: string,
  listener: (content: unknown) => void
): { cancel(): void } {
  const watch = watchFor(client, eventType);
  if (watch.idle) clearTimeout(watch.idle);
  watch.idle = null;
  // Wrapped, so the same function can follow twice
  let active = true;
  const deliver = (content: unknown) => {
    if (active) listener(content);
  };
  watch.listeners.add(deliver);
  if (watch.content !== undefined) queueMicrotask(() => deliver(watch.content));
  return {
    cancel: () => {
      if (!active) return;
      active = false;
      watch.listeners.delete(deliver);
      if (watch.listeners.size === 0 && !watch.idle) {
        watch.idle = setTimeout(watch.stop, LINGER_MS);
      }
    },
  };
}

/** What is known without waiting: the content, or `null` when there is none (yet) */
export function currentAccountData(client: AccountDataSource, eventType: string): unknown {
  return watches.get(client)?.get(eventType)?.content ?? null;
}

/** Shows content that was just written straight away; its echo in a sync can take a while */
export function applyAccountData(client: object, eventType: string, content: unknown): void {
  const watch = watches.get(client as AccountDataSource)?.get(eventType);
  if (!watch) return;
  watch.content = content;
  [...watch.listeners].forEach((listener) => listener(content));
}
