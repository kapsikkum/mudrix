import type { TimelineEntry, UnreadStart } from '@mudrix/core';
import { entryEventId, isEventEntry, type EventEntry } from '@/app/features/timeline/message/entry';
import { isReceiptAnchorEntry } from '@/app/hooks/timelineFilter';

/** Whether `eventId` is this entry or one of the images the core grouped into it */
export function entryHoldsEvent(entry: EventEntry, eventId: string): boolean {
  if (entryEventId(entry) === eventId) return true;
  return entry.group?.images.some((image) => (image.eventId ?? image.id) === eventId) ?? false;
}

/**
 * The message the unread ones start with, and the one above it. The core says which one it is; the
 * SDK's read marker, which other apps can leave far behind, only stands in when it couldn't.
 */
export function findUnread(
  entries: TimelineEntry[],
  start: Pick<UnreadStart, 'eventId'>,
  myId: string
): { firstUnread: string | null; readUpTo: string | null } {
  let at = entries.findIndex(
    (e) => isEventEntry(e) && !!start.eventId && entryHoldsEvent(e, start.eventId)
  );
  if (at === -1) at = entries.findIndex((e) => e.kind === 'readMarker');
  if (at === -1) return { firstUnread: start.eventId, readUpTo: null };
  let readUpTo: string | null = null;
  for (let i = at - 1; i >= 0; i--) {
    const entry = entries[i];
    if (isReceiptAnchorEntry(entry)) {
      readUpTo = entryEventId(entry);
      break;
    }
  }
  if (start.eventId) return { firstUnread: start.eventId, readUpTo };
  for (let i = at + 1; i < entries.length; i++) {
    const entry = entries[i];
    if (!isReceiptAnchorEntry(entry)) continue;
    if (entry.sender === myId) continue;
    return { firstUnread: entryEventId(entry), readUpTo };
  }
  return { firstUnread: null, readUpTo };
}
