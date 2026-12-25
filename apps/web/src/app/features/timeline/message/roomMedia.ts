import type { EntryContent, MediaInfo } from '@mudrix/core';
import type { BuildContext } from '@/app/hooks/useTimeline';
import { extractUrls } from '@/util/extractFirstUrl';
import { formatUserId } from '@/util/matrix';
import {
  entryEventId,
  entryText,
  galleryItemEntries,
  personaAvatar,
  rowEvents,
  type EventEntry,
} from './entry';

export type RoomMediaKind = 'image' | 'video';

/** Something sent in the room: a picture, a video, a file or a link. */
export interface SharedItem {
  /**
   * The entry id; an item of a gallery message (MSC4274) is `<entry id>#<index>`, a link
   * `<entry id>|<url>`.
   */
  key: string;
  eventId: string;
  entry: EventEntry;
  senderId: string;
  senderName: string;
  senderAvatar: string | null;
  timestamp: number;
}

/** One picture or video the room viewer can page to. */
export interface RoomMediaItem extends SharedItem {
  kind: RoomMediaKind;
  media: MediaInfo;
}

export interface RoomFileItem extends SharedItem {
  media: MediaInfo;
}

export interface RoomLinkItem extends SharedItem {
  url: string;
}

type CollectArgs = [
  events: readonly EventEntry[],
  ctx: Pick<BuildContext, 'myId' | 'ignoredUsers' | 'lookupMember'>,
  redactedIds: ReadonlySet<string>,
];

const SHARED_TYPES = new Set<EntryContent['type']>([
  'image',
  'video',
  'audio',
  'file',
  'gallery',
  'text',
  'notice',
  'emote',
]);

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
 * Every message of the loaded timeline that can hold media, files or links, oldest first. Failed
 * sends, redacted events and messages from ignored users are left out.
 */
function sharedItems(...[events, ctx, redactedIds]: CollectArgs): SharedItem[] {
  const out: SharedItem[] = [];
  for (const event of events.flatMap(rowEvents)) {
    const { content } = event;
    if (!SHARED_TYPES.has(content.type) || event.sendState === 'failed') continue;
    const eventId = entryEventId(event);
    if (redactedIds.has(eventId)) continue;
    if (event.sender !== ctx.myId && ctx.ignoredUsers.has(event.sender)) continue;
    const member = ctx.lookupMember?.(event.sender);
    const item = {
      eventId,
      senderId: event.sender,
      senderName:
        event.persona?.displayName ??
        event.senderName ??
        member?.name ??
        formatUserId(event.sender),
      senderAvatar: personaAvatar(event.persona, event.senderAvatar ?? member?.avatarUrl),
      timestamp: event.timestamp,
    };
    const entries = content.type === 'gallery' ? galleryItemEntries(event) : [event];
    for (const entry of entries) out.push({ ...item, key: entry.id, entry });
  }
  return out;
}

export function collectRoomMedia(...args: CollectArgs): RoomMediaItem[] {
  return sharedItems(...args).flatMap((item) => {
    const { content } = item.entry;
    if (content.type !== 'image' && content.type !== 'video') return [];
    if (!isBrowsable(content.type, content.media)) return [];
    return { ...item, kind: content.type, media: content.media };
  });
}

export function collectRoomFiles(...args: CollectArgs): RoomFileItem[] {
  return sharedItems(...args).flatMap((item) => {
    const { content } = item.entry;
    if (content.type !== 'file' && content.type !== 'audio') return [];
    if (content.media.voice || (content.type === 'audio' && content.media.waveform)) return [];
    return { ...item, media: content.media };
  });
}

export function collectRoomLinks(...args: CollectArgs): RoomLinkItem[] {
  return sharedItems(...args).flatMap((item) => {
    const text = entryText(item.entry);
    if (!text) return [];
    const urls = text.masked
      ? extractUrls(text.masked)
      : extractUrls(text.body, text.html ?? undefined);
    return urls.reverse().map((url) => ({ ...item, key: `${item.key}|${url}`, url }));
  });
}
