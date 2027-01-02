import { useCallback, useEffect, useState } from 'react';
import type { MessageSearch, MudrixClient } from '@mudrix/core';

const DEBOUNCE_MS = 300;
const PAGE = 50;
/** How many pages of a room's older messages one press loads */
const OLDER_PAGES = 5;

interface Request {
  term: string;
  limit: number;
  /** Goes up when there are more messages on this device to search */
  loads: number;
}

export interface MessageSearchState {
  /** What was found so far; null until the first results */
  found: MessageSearch | null;
  searching: boolean;
  loadMore: () => void;
}

/**
 * Searches messages in one room, or in all of them without `roomId`: those on this device, and what
 * the server finds in unencrypted rooms. An empty `term` stays idle.
 */
export function useMessageSearch(
  client: MudrixClient | null,
  term: string,
  roomId: string | null = null,
  loads = 0
): MessageSearchState {
  const [limit, setLimit] = useState({ term, limit: PAGE });
  const wanted = limit.term === term ? limit.limit : PAGE;
  const [state, setState] = useState<{ request: Request; found: MessageSearch } | null>(null);

  useEffect(() => {
    if (!client || !term) return undefined;
    const request = { term, limit: wanted, loads };
    let subscription: { cancel: () => void } | null = null;
    const isNewTerm = wanted === PAGE && loads === 0;
    const timer = setTimeout(
      () => {
        subscription = client.watchMessageSearch(term, roomId, wanted, (found) =>
          setState((previous) => {
            // Going further keeps the list there is until the new one is complete
            const shortens = previous?.request.term === term && !found.reach;
            return shortens && previous.request !== request ? previous : { request, found };
          })
        );
      },
      isNewTerm ? DEBOUNCE_MS : 0
    );
    return () => {
      clearTimeout(timer);
      subscription?.cancel();
    };
  }, [client, term, roomId, wanted, loads]);

  const current = term && state?.request.term === term ? state : null;
  const searching =
    !!term &&
    (!current?.found.reach || current.request.limit !== wanted || current.request.loads !== loads);
  const loadMore = useCallback(() => setLimit({ term, limit: wanted + PAGE }), [term, wanted]);
  return { found: current?.found ?? null, searching, loadMore };
}

/** A room's search, which can also load older messages to search */
export function useRoomMessageSearch(
  client: MudrixClient,
  roomId: string,
  term: string,
  onError: (error: unknown) => void
) {
  const [loads, setLoads] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const search = useMessageSearch(client, term, roomId, loads);

  const loadOlder = async () => {
    setLoadingOlder(true);
    try {
      for (let page = 0; page < OLDER_PAGES; page++) {
        if (await client.loadOlderMessages(roomId)) break;
      }
    } catch (err) {
      onError(err);
    } finally {
      setLoadingOlder(false);
      setLoads((count) => count + 1);
    }
  };
  return { ...search, loadingOlder, loadOlder };
}
