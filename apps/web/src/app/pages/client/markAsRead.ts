import type { MudrixClient } from '@mudrix/core';
import { closeRoomNotifications } from '@/app/hooks/useNotifications';
import { queryClient } from '@/app/queryClient';

/** The mention and inbox counts come from these queries; a room just read has to drop out of them */
export function refreshNotificationCounts(): void {
  void queryClient.invalidateQueries({ queryKey: ['unreadMentions'] });
  void queryClient.invalidateQueries({ queryKey: ['serverNotifications'] });
}

async function markOne(
  client: MudrixClient,
  roomId: string,
  sendReadReceipts: boolean
): Promise<boolean> {
  // The person has dealt with the room, so its banners go now rather than after the round trip.
  closeRoomNotifications(client, roomId);
  try {
    await client.markRoomAsRead(roomId, !sendReadReceipts);
    return true;
  } catch (err) {
    console.warn('[markAsRead] could not mark the room as read', roomId, err);
    return false;
  }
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

/** "Mark as read" for several rooms; the counts are refreshed once, after all of them. */
export async function markRoomsAsRead(
  client: MudrixClient | null,
  sendReadReceipts: boolean,
  roomIds: string[]
): Promise<void> {
  if (!client) return;
  await Promise.all(roomIds.map((roomId) => markOne(client, roomId, sendReadReceipts)));
  refreshNotificationCounts();
}
