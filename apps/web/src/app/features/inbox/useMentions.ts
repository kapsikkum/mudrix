import { useCallback, useEffect, useMemo } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import type { RoomSummary, ServerNotification } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useAllRooms } from '@/app/data';
import { formatUserId } from '@/util/matrix';
import {
  mentionCountsSignature,
  mergeMentionCounts,
  unreadCountsByRoom,
  mentionLimitForRoom,
} from './inboxNotifications';
import { useServerNotifications } from './useServerNotifications';

const MAX_MENTIONS = 50;
const MAX_PER_ROOM = 15;

export interface Mention {
  eventId: string;
  threadRoot: string | null;
  roomId: string;
  roomName: string;
  roomAvatarMxc: string | null;
  senderId: string;
  senderName: string;
  ts: number;
  /** They started a call rather than wrote something */
  isCall: boolean;
  kind: 'room' | 'dm';
}

export interface UseMentionsResult {
  mentions: Mention[];
  /** Rooms with unread mentions, the server's counts included */
  mentionRoomIds: string[];
  refresh: () => void;
}

/** Rooms with unread mentions, the room's own count or the server's, whichever is higher */
function mentionedRooms(rooms: RoomSummary[], highlights: ServerNotification[]): RoomSummary[] {
  const joined = rooms.filter((room) => !room.isInvite && !room.isSpace && !room.isTombstoned);
  const counts = mergeMentionCounts(joined, unreadCountsByRoom(highlights));
  return joined.filter((room) => counts.has(room.id));
}

function roomLabel(room: RoomSummary): Pick<Mention, 'kind' | 'roomName' | 'roomAvatarMxc'> {
  const dmPartnerId = room.isDirect ? room.dmUserId : null;
  return {
    kind: dmPartnerId ? 'dm' : 'room',
    roomName: dmPartnerId ? (room.dmUserName ?? formatUserId(dmPartnerId)) : (room.name ?? room.id),
    roomAvatarMxc: dmPartnerId ? room.dmUserAvatar : room.avatarUrl,
  };
}

/**
 * The server's cached notifications describe a moment's unread set: when the core counts move
 * (a receipt marking a room read, an account-state change moving a highlight), refetch them
 * instead of listing mentions the badge no longer counts (or missing ones it now does).
 */
function useRefetchServerNotificationsOnCountChange(rooms: RoomSummary[]): void {
  const queryClient = useQueryClient();
  const signature = mentionCountsSignature(rooms);
  useEffect(() => {
    if (signature) {
      void queryClient.invalidateQueries({ queryKey: ['serverNotifications'] });
    }
  }, [queryClient, signature]);
}

export function useMentions(enabled: boolean): UseMentionsResult {
  const rooms = useAllRooms();
  const queryClient = useQueryClient();
  const server = useServerNotifications(enabled).data;
  useRefetchServerNotificationsOnCountChange(rooms);
  const mentioned = useMemo(
    () => (enabled ? mentionedRooms(rooms, server?.highlights ?? []) : []),
    [enabled, rooms, server]
  );
  // The badge count per room (its own, or the server's when higher): the inbox asks for at
  // least this many mentions, so it can show everything the badge counts
  const countsByRoom = useMemo(
    () => mergeMentionCounts(rooms, unreadCountsByRoom(server?.highlights ?? [])),
    [rooms, server]
  );

  // Scoped by account for the same reason as `useInvites`: the cached mentions are
  // `staleTime: Infinity`, keyed beyond that by the room's own unread state.
  const userId = getMatrixClientOrNull()?.userId() ?? null;
  const results = useQueries({
    queries: mentioned.map((room) => {
      const count = countsByRoom.get(room.id) ?? room.unreadMentions;
      return {
        queryKey: [
          'unreadMentions',
          userId,
          room.id,
          room.unreadMentions,
          count,
          room.lastActivity,
        ],
        queryFn: () =>
          getMatrixClientOrNull()!.unreadMentions(
            room.id,
            mentionLimitForRoom(count, MAX_PER_ROOM)
          ),
        enabled: !!getMatrixClientOrNull(),
        staleTime: Infinity,
      };
    }),
  });

  const mentions = useMemo((): Mention[] => {
    const list: Mention[] = [];
    const seen = new Set<string>();
    const labels = new Map<string, ReturnType<typeof roomLabel>>();
    mentioned.forEach((room, i) => {
      const label = roomLabel(room);
      labels.set(room.id, label);
      for (const event of results[i]?.data ?? []) {
        seen.add(event.eventId);
        list.push({
          eventId: event.eventId,
          threadRoot: event.threadRoot,
          roomId: room.id,
          ...label,
          senderId: event.sender,
          // A message sent with a persona is named after it, as in the timeline
          senderName: event.persona?.displayName || event.senderName || formatUserId(event.sender),
          ts: event.timestamp,
          isCall: false,
        });
      }
    });
    // Older mentions in rooms whose messages are not loaded only the server knows about
    for (const n of server?.highlights ?? []) {
      const label = labels.get(n.roomId);
      if (n.read || n.threadRootId != null || !label || seen.has(n.eventId)) continue;
      seen.add(n.eventId);
      list.push({
        eventId: n.eventId,
        threadRoot: null,
        roomId: n.roomId,
        ...label,
        senderId: n.sender,
        senderName: n.senderName || formatUserId(n.sender),
        ts: n.timestamp,
        isCall: n.isCall,
      });
    }
    return list.sort((a, b) => b.ts - a.ts).slice(0, MAX_MENTIONS);
  }, [mentioned, results, server]);

  const mentionRoomIds = useMemo(() => mentioned.map((room) => room.id), [mentioned]);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['unreadMentions'] });
    void queryClient.invalidateQueries({ queryKey: ['serverNotifications'] });
  }, [queryClient]);

  return { mentions, mentionRoomIds, refresh };
}

export function useHasUnreadMentions(): boolean {
  const rooms = useAllRooms();
  useRefetchServerNotificationsOnCountChange(rooms);
  const server = useServerNotifications().data;
  return useMemo(() => mentionedRooms(rooms, server?.highlights ?? []).length > 0, [rooms, server]);
}
