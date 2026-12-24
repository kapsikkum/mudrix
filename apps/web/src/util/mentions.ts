import type { RoomSummary } from '@mudrix/core';

/**
 * What a room, a group of rooms or a thread shows: a red badge with the number of unread
 * mentions, else an accent dot when there is something new to read. See docs/UNREAD-INDICATORS.md.
 */
export interface UnreadState {
  mentions: number;
  unread: boolean;
}

export const NO_UNREAD: UnreadState = { mentions: 0, unread: false };

/** The room's dot and badge: unread main-timeline messages, mentions (threads included) or the marked-unread flag. Notification settings don't change it. */
export function roomUnreadState(room: RoomSummary): UnreadState {
  return {
    mentions: room.unreadMentions,
    unread: room.unreadMentions > 0 || room.unreadMessages > 0 || room.markedUnread,
  };
}

/** Several rooms (or threads) together: their mentions added up, unread when any of them is */
export function sumUnread(states: Iterable<UnreadState>): UnreadState {
  let mentions = 0;
  let unread = false;
  for (const state of states) {
    mentions += state.mentions;
    unread ||= state.unread;
  }
  return { mentions, unread };
}

export function roomIsUnread(room: RoomSummary): boolean {
  return roomUnreadState(room).unread;
}

/** "Mark as read" has something to do: the room or one of the user's threads in it is unread */
export function roomCanMarkRead(room: RoomSummary): boolean {
  return roomIsUnread(room) || room.unreadThreads > 0;
}

/**
 * Notifications waiting in the room, for the app icon, the tray and the inbox's unread list:
 * notifying messages (thread replies included) or mentions, or 1 when marked unread. A muted
 * room only counts when marked unread.
 */
export function getRoomUnreadCount(room: RoomSummary): number {
  const marked = room.markedUnread ? 1 : 0;
  if (room.notificationMode === 'mute') return marked;
  return Math.max(room.unreadNotifications, room.unreadMentions) || marked;
}

export function roomHasUnreadMention(room: RoomSummary): boolean {
  return room.unreadMentions > 0;
}
