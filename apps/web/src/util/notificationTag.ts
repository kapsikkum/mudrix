/**
 * The tag a room's message notifications are shown under, so reading the room can take them down.
 * The account is part of it: two signed-in accounts may share a room.
 */
export function roomNotificationTag(roomId: string, userId?: string | null): string {
  return userId ? `room:${userId}|${roomId}` : `room:${roomId}`;
}

/**
 * Counts the notifications begun under each tag. A read receipt captures the count when it
 * starts; if another notification for the room began while the receipt was in flight, the
 * receipt is for an older message and must not withdraw the newer banner.
 */
export interface NotificationVersions {
  /** Records a new show under `tag` and returns its version. */
  begin(tag: string): number;
  /** The latest version begun under `tag`, or 0 when none was shown yet. */
  current(tag: string): number;
  /** Whether no notification began under `tag` since `version` was captured. */
  unchanged(tag: string, version: number): boolean;
}

export function createNotificationVersions(): NotificationVersions {
  const versions = new Map<string, number>();
  return {
    begin(tag) {
      const next = (versions.get(tag) ?? 0) + 1;
      versions.set(tag, next);
      return next;
    },
    current(tag) {
      return versions.get(tag) ?? 0;
    },
    unchanged(tag, version) {
      return this.current(tag) === version;
    },
  };
}
