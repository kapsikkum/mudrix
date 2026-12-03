import type { TFunction } from 'i18next';
import type { RoomSummary } from '@mudrix/core';
import { formatUserId } from '@/util/matrix';

/**
 * The one-line preview of a room's latest message, or null when the row should show none.
 *
 * The core has already reduced the event to a kind and a short body, stripped the reply fallback
 * and collapsed the whitespace. Non-text kinds carry no body, so the app names them here; an
 * event that must not be shown at all stays `other` and gets no preview.
 */
export function lastMessagePreview(room: RoomSummary, t: TFunction): string | null {
  const last = room.lastMessage;
  if (!last || last.kind === 'other') return null;
  const text = last.kind === 'text' ? last.body : t(`nav.preview.${last.kind}`);
  if (!text) return null;
  // A direct chat already says who it is with, and own messages need no name in front
  if (last.isOwn || room.isDirect) return text;
  return `${last.senderName ?? formatUserId(last.senderId)}: ${text}`;
}
