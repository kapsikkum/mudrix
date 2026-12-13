/**
 * The tag a room's message notifications are shown under, so reading the room can take them down.
 * The account is part of it: two signed-in accounts may share a room.
 */
export function roomNotificationTag(roomId: string, userId?: string | null): string {
  return userId ? `room:${userId}|${roomId}` : `room:${roomId}`;
}
