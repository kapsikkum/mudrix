import type { RoomSummary } from '@mudrix/core';
import { getRoomUnreadCount } from '@/util/mentions';

/** Joined rooms that can have something to read: no invites, spaces, upgraded or archived rooms */
export function isInboxRoom(room: RoomSummary): boolean {
  return !room.isInvite && !room.isSpace && !room.isTombstoned && !room.isArchived;
}

/** Rooms with unread messages, newest activity first. Muted rooms stay out, like in the room list. */
export function unreadRooms(rooms: readonly RoomSummary[]): RoomSummary[] {
  return rooms
    .filter(
      (room) =>
        isInboxRoom(room) && room.notificationMode !== 'mute' && getRoomUnreadCount(room) > 0
    )
    .sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0));
}

export interface InboxCounts {
  invites: number;
  /** Unread mentions across rooms */
  mentions: number;
  /** Rooms with unread messages that are not already counted as a mention */
  unreads: number;
  /** Rooms with unread thread replies */
  threads: number;
}

/** Everything waiting in the inbox: what the number on its button shows */
export function inboxTotal(counts: InboxCounts): number {
  return counts.invites + counts.mentions + counts.unreads + counts.threads;
}

export function countLabel(count: number): string {
  return count > 99 ? '99+' : String(count);
}
