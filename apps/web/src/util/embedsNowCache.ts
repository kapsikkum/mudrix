import type { LinkEmbedCard } from '@/core/rpc/api.gen';

export type CardFetcher = (url: string) => Promise<LinkEmbedCard | null>;

export interface CardCache {
  /** The card for a link: from the session cache, an identical request in flight, or a new one. */
  get(url: string): Promise<LinkEmbedCard | null>;
  /** Asks again now, for a "Retry" button */
  retry(url: string): Promise<LinkEmbedCard | null>;
  clear(): void;
}

/**
 * Remembers what embeds.now answered for the session. An answer (a card, or "no card") is kept;
 * a failure is not, so the next look tries again. Asking twice at once shares one request.
 */
export function createCardCache(
  fetcher: CardFetcher,
  maxEntries = 200,
  retryFetcher: CardFetcher = fetcher
): CardCache {
  const done = new Map<string, LinkEmbedCard | null>();
  const pending = new Map<string, Promise<LinkEmbedCard | null>>();

  const ask = (url: string, fetch: CardFetcher) => {
    if (done.has(url)) return Promise.resolve(done.get(url) ?? null);
    const inFlight = pending.get(url);
    if (inFlight) return inFlight;
    const request = fetch(url).then(
      (card) => {
        pending.delete(url);
        if (done.size >= maxEntries) done.delete(done.keys().next().value as string);
        done.set(url, card);
        return card;
      },
      (error: unknown) => {
        pending.delete(url);
        throw error;
      }
    );
    pending.set(url, request);
    return request;
  };

  return {
    get: (url) => ask(url, fetcher),
    retry: (url) => ask(url, retryFetcher),
    clear() {
      done.clear();
      pending.clear();
    },
  };
}

/** Waits before looking again by itself: past the core's own 30 seconds, then ever longer. */
const RETRY_DELAYS_MS = [31_000, 2 * 60_000, 10 * 60_000];

/** When to ask again after this many failures, or never: a deleted post fails every time. */
export function autoRetryDelay(failures: number): number | false {
  return RETRY_DELAYS_MS[failures - 1] ?? false;
}
