import type { MediaInfo } from '@mudrix/core';
import type { BuildContext } from '@/app/hooks/useTimeline';
import { formatUserId } from '@/util/matrix';
import { entryEventId, galleryItemEntries, rowEvents, type EventEntry } from './entry';

export type RoomMediaKind = 'image' | 'video';

/** One picture or video the room viewer can page to. */
export interface RoomMediaItem {
  /** The entry id; an item of a gallery message (MSC4274) is `<entry id>#<index>`. */
  key: string;
  eventId: string;
  entry: EventEntry;
  kind: RoomMediaKind;
  media: MediaInfo;
  senderId: string;
  senderName: string;
  senderAvatar: string | null;
  timestamp: number;
}

/** SVGs are left out: the viewer can't zoom them safely and they are rarely photos. */
function isBrowsable(kind: string, media: MediaInfo): kind is RoomMediaKind {
  if (kind === 'video') return true;
  return kind === 'image' && media.mimetype !== 'image/svg+xml';
}

/** The viewer keys of these entries' media, one per item for a gallery message. */
export function mediaKeysOf(events: readonly EventEntry[]): string[] {
  return events.flatMap((event) =>
    event.content.type === 'gallery' ? galleryItemEntries(event).map((e) => e.id) : [event.id]
  );
}

/**
 * Every picture and video in the loaded timeline, oldest first. Failed sends, redacted events and
 * media from ignored users are left out.
 */
export function collectRoomMedia(
  events: readonly EventEntry[],
  ctx: Pick<BuildContext, 'myId' | 'ignoredUsers' | 'lookupMember'>,
  redactedIds: ReadonlySet<string>
): RoomMediaItem[] {
  const out: RoomMediaItem[] = [];
  for (const event of events.flatMap(rowEvents)) {
    const { content } = event;
    if (content.type !== 'image' && content.type !== 'video' && content.type !== 'gallery') {
      continue;
    }
    if (event.sendState === 'failed') continue;
    const eventId = entryEventId(event);
    if (redactedIds.has(eventId)) continue;
    if (event.sender !== ctx.myId && ctx.ignoredUsers.has(event.sender)) continue;
    const member = ctx.lookupMember?.(event.sender);
    const base = {
      eventId,
      senderId: event.sender,
      senderName: event.senderName ?? member?.name ?? formatUserId(event.sender),
      senderAvatar: event.senderAvatar ?? member?.avatarUrl ?? null,
      timestamp: event.timestamp,
    };
    const entries = content.type === 'gallery' ? galleryItemEntries(event) : [event];
    for (const entry of entries) {
      const item = entry.content;
      if (item.type !== 'image' && item.type !== 'video') continue;
      if (!isBrowsable(item.type, item.media)) continue;
      out.push({ ...base, key: entry.id, entry, kind: item.type, media: item.media });
    }
  }
  return out;
}
