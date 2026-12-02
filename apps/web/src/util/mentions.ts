import type { RoomSummary } from '@mudrix/core';

export interface RoomUnreadState {
  count: number;
  hasMention: boolean;
}

/** Unread count as the core counts it (notifying messages or mentions after the read marker), or 1 when marked unread */
export function getRoomUnreadState(room: RoomSummary): RoomUnreadState {
  const count =
    Math.max(room.unreadNotifications, room.unreadMentions) || (room.markedUnread ? 1 : 0);
  return { count, hasMention: room.unreadMentions > 0 };
}

export function getRoomUnreadCount(room: RoomSummary): number {
  return getRoomUnreadState(room).count;
}

export function roomHasUnreadMention(room: RoomSummary): boolean {
  return room.unreadMentions > 0;
}
