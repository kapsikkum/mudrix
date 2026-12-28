import { useMemo } from 'react';
import { useAllRooms } from '@/app/data';
import {
  mergeMentionCounts,
  roomsWithUnreadThreads,
  unreadCountsByRoom,
} from './inboxNotifications';
import { inboxTotal, isInboxRoom, unreadRooms, type InboxCounts } from './inboxCounts';
import { useServerNotifications } from './useServerNotifications';
import { incomingFriendRequests, useFriends } from './useFriends';

export interface InboxCountsResult extends InboxCounts {
  total: number;
  /** Something in the inbox mentions the user, which colours the badge */
  mention: boolean;
}

/** What is waiting in the inbox, counted without opening it: the number on its button */
export function useInboxCounts(): InboxCountsResult {
  const rooms = useAllRooms();
  const server = useServerNotifications().data;
  const friends = useFriends();
  return useMemo(() => {
    const joined = rooms.filter(isInboxRoom);
    const mentionCounts = mergeMentionCounts(joined, unreadCountsByRoom(server?.highlights ?? []));
    let mentions = 0;
    for (const count of mentionCounts.values()) mentions += count;
    const counts: InboxCounts = {
      // Friend requests count as invites; their rooms never appear in the room list.
      invites:
        rooms.filter((room) => room.isInvite).length + incomingFriendRequests(friends).length,
      mentions,
      // A room with a mention is already counted by its mentions
      unreads: unreadRooms(rooms).filter((room) => !mentionCounts.has(room.id)).length,
      threads: roomsWithUnreadThreads(server?.all ?? []).size,
    };
    return { ...counts, total: inboxTotal(counts), mention: mentions > 0 };
  }, [rooms, server, friends]);
}
