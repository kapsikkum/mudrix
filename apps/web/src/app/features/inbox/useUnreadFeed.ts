import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MudrixClient } from '@mudrix/core';
import { useAllRooms } from '@/app/data';
import { unreadFeedFingerprint, type UnreadFeedItem } from './unreadFeed';

/**
 * The core's one unread feed (mentions, thread replies and unread DMs across all spaces),
 * newest first, capped at `limit`. One RPC — no per-room fetches.
 *
 * The query key carries the account and a fingerprint of the rooms' unread/activity state, so
 * the feed refetches when something is actually read or arrives (counts fall to zero on a read)
 * and never merely because a component re-rendered. `staleTime: Infinity` matches that: the key
 * changing is the invalidation.
 *
 * The RPC is generated into the client by the parent change; until it exists this returns an
 * empty feed rather than falling back to per-room mention queries.
 */
export function useUnreadFeed(client: MudrixClient, limit = 6): UnreadFeedItem[] {
  const rooms = useAllRooms();
  const fingerprint = useMemo(() => unreadFeedFingerprint(rooms), [rooms]);
  const userId = client.userId();

  const { data } = useQuery({
    queryKey: ['unreadFeed', userId, limit, fingerprint],
    queryFn: async () => {
      const rpc = (
        client as unknown as {
          unreadFeed?: (limit: number) => Promise<UnreadFeedItem[]>;
        }
      ).unreadFeed;
      if (!rpc) return [];
      return (await rpc.call(client, limit)) ?? [];
    },
    staleTime: Infinity,
  });

  return data ?? [];
}
