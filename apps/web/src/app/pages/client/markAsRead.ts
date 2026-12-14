import type { MudrixClient } from '@mudrix/core';
import { closeRoomNotifications } from '@/app/hooks/useNotifications';
import { queryClient } from '@/app/queryClient';
import { mapWithConcurrency, trailingThrottle } from '@/util/async';

/** How many rooms a bulk "mark as read" tells the server about at once. */
const MARK_READ_CONCURRENCY = 5;
/** Reading a busy room sends a receipt per message; the counts are refetched at most this often. */
const COUNTS_REFRESH_THROTTLE_MS = 1_000;

function invalidateNotificationCounts(): void {
  void queryClient.invalidateQueries({ queryKey: ['unreadMentions'] });
  void queryClient.invalidateQueries({ queryKey: ['serverNotifications'] });
}

const throttledCountsRefresh = trailingThrottle(
  invalidateNotificationCounts,
  COUNTS_REFRESH_THROTTLE_MS
);

/** The mention and inbox counts come from these queries; a room just read has to drop out of them */
export function refreshNotificationCounts(): void {
  // This refetch covers anything a throttled one was waiting to pick up.
  throttledCountsRefresh.cancel();
  invalidateNotificationCounts();
}

/**
 * Asks for the counts to be refreshed shortly. Calls from anywhere in the app share one refetch,
 * so reading an active room does not hit /notifications for every message.
 */
export function scheduleNotificationCountsRefresh(): void {
  throttledCountsRefresh();
}

async function markOne(
  client: MudrixClient,
  roomId: string,
  sendReadReceipts: boolean
): Promise<boolean> {
  try {
    await client.markRoomAsRead(roomId, !sendReadReceipts);
  } catch (err) {
    console.warn('[markAsRead] could not mark the room as read', roomId, err);
    return false;
  }
  // Only once the server has it: a room that is still unread keeps its banners.
  closeRoomNotifications(client, roomId);
  return true;
}

/**
 * "Mark as read": moves the read receipt and the fully-read marker to the room's latest message
 * and withdraws its notifications. False when the server could not be told.
 */
export async function markRoomAsRead(
  client: MudrixClient,
  roomId: string,
  sendReadReceipts: boolean
): Promise<boolean> {
  const marked = await markOne(client, roomId, sendReadReceipts);
  refreshNotificationCounts();
  return marked;
}

/**
 * "Mark as read" for several rooms, a few at a time; the counts are refreshed once, after all of
 * them. Resolves with the number of rooms the server could not be told about.
 */
export async function markRoomsAsRead(
  client: MudrixClient | null,
  sendReadReceipts: boolean,
  roomIds: string[]
): Promise<number> {
  if (!client || roomIds.length === 0) return 0;
  const results = await mapWithConcurrency(roomIds, MARK_READ_CONCURRENCY, (roomId) =>
    markOne(client, roomId, sendReadReceipts)
  );
  const failed = results.filter((marked) => !marked).length;
  if (failed > 0) {
    console.warn(`[markAsRead] could not mark ${failed} of ${roomIds.length} rooms as read`);
  }
  refreshNotificationCounts();
  return failed;
}
