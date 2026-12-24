import { useEffect, useMemo } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ThreadInfo, ThreadUnread } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useRoom } from '@/app/data';
import { sumUnread, type UnreadState } from '@/util/mentions';

export function isThreadInfoUnread(
  info: Pick<ThreadInfo, 'rootEventId' | 'latestSender' | 'latestTimestamp'> & {
    latestEventId?: string | null;
  },
  myUserId: string | null | undefined,
  lastSeen: Record<string, string>
): boolean {
  if (!info.latestSender || info.latestSender === myUserId) return false;
  const seenValue = lastSeen[info.rootEventId];
  if (info.latestEventId && seenValue === info.latestEventId) return false;
  const latest = info.latestTimestamp ?? 0;
  const seen = Number(seenValue ?? 0);
  return Number.isFinite(seen) ? latest > seen : false;
}

const NO_THREAD_UNREADS = new Map<string, ThreadUnread>();

/** The query key of a room's thread unreads, to refresh them after reading a thread */
export function threadUnreadsKey(roomId: string): readonly unknown[] {
  return ['threadUnreads', roomId];
}

/** The room's threads with unread replies (from the core's read receipts), by root event id */
export function useThreadUnreads(roomId: string | null | undefined): Map<string, ThreadUnread> {
  const client = getMatrixClientOrNull();
  const { data } = useQuery({
    queryKey: threadUnreadsKey(roomId ?? ''),
    queryFn: async () =>
      new Map((await client!.threadUnreads(roomId!)).map((t) => [t.rootEventId, t])),
    enabled: !!client && !!roomId,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
    retry: false,
  });
  return data ?? NO_THREAD_UNREADS;
}

/**
 * Every thread in the room together: a red dot when one mentions the user, else an accent dot.
 * It also keeps the room's thread unreads fresh: they are read again whenever the room's row
 * changes (a new message, a receipt from any device).
 */
export function useRoomThreadsUnread(roomId: string | null | undefined): UnreadState {
  const unreads = useThreadUnreads(roomId);
  const room = useRoom(roomId);
  const queryClient = useQueryClient();
  const signature = room
    ? `${room.lastActivity}|${room.unreadMessages}|${room.unreadMentions}|${room.unreadThreads}`
    : '';
  useEffect(() => {
    if (roomId) void queryClient.invalidateQueries({ queryKey: threadUnreadsKey(roomId) });
  }, [queryClient, roomId, signature]);
  return useMemo(
    () =>
      sumUnread([...unreads.values()].map((t) => ({ mentions: t.mentions, unread: t.unread > 0 }))),
    [unreads]
  );
}
