import { createContext, useContext } from 'react';
import type { EntryContent, ImageGroup, MediaInfo, PersonaView, TimelineEntry } from '@mudrix/core';

export type EventEntry = Extract<TimelineEntry, { kind: 'event' }>;
export type TextEntryContent = Extract<EntryContent, { type: 'text' | 'notice' | 'emote' }>;

export function isEventEntry(entry: TimelineEntry): entry is EventEntry {
  return entry.kind === 'event';
}

export function personaAvatar(
  persona: PersonaView | null | undefined,
  account: string | null | undefined
): string | null {
  if (!persona) return account ?? null;
  return persona.clearsAvatar ? null : (persona.avatarUrl ?? account ?? null);
}
export function personaColorId(persona: PersonaView | null | undefined, senderId: string): string {
  return (persona?.displayName && persona.id) || senderId;
}

export function entryEventId(entry: EventEntry): string {
  return entry.eventId ?? entry.itemKey;
}

export function entryText(entry: EventEntry): TextEntryContent | null {
  const { content } = entry;
  return content.type === 'text' || content.type === 'notice' || content.type === 'emote'
    ? content
    : null;
}

export function entryMedia(entry: EventEntry): MediaInfo | null {
  const { content } = entry;
  switch (content.type) {
    case 'image':
    case 'video':
    case 'audio':
    case 'file':
    case 'sticker':
      return content.media;
    default:
      return null;
  }
}

export function entryMasked(entry: EventEntry): string | null {
  const { content } = entry;
  if (content.type === 'gallery') return content.masked;
  return entryText(entry)?.masked ?? entryMedia(entry)?.captionMasked ?? null;
}

export function mediaLabel(media: MediaInfo): string {
  return media.captionMasked ?? media.caption ?? media.filename;
}

export function entryBody(entry: EventEntry): string {
  const { content } = entry;
  switch (content.type) {
    case 'text':
    case 'notice':
    case 'emote':
      return content.masked ?? content.body;
    case 'sticker':
    case 'location':
      return content.body;
    case 'gallery':
      return (content.masked ?? content.body) || (content.items[0]?.media.filename ?? '');
    case 'image':
    case 'video':
    case 'audio':
    case 'file':
      return mediaLabel(content.media);
    case 'poll':
      return content.poll.question;
    default:
      return '';
  }
}

/** One entry per item of a gallery message (MSC4274), to show like a message of its own. */
export function galleryItemEntries(entry: EventEntry): EventEntry[] {
  const { content } = entry;
  if (content.type !== 'gallery') return [];
  return content.items.map((item, i) => ({
    ...entry,
    id: `${entry.id}#${i}`,
    content: { type: item.kind, media: item.media },
  }));
}

const galleryCache = new WeakMap<ImageGroup, EventEntry[]>();

/** The images the core grouped into `host` (the first of them), each as an entry of its own */
function galleryEntries(host: EventEntry, group: ImageGroup): EventEntry[] {
  const cached = galleryCache.get(group);
  if (cached) return cached;
  const entries = group.images.map<EventEntry>((image) => ({
    ...host,
    id: image.id,
    itemKey: image.itemKey,
    eventId: image.eventId,
    timestamp: image.timestamp,
    content: { type: 'image', media: image.media },
    sendState: image.sendState,
    sendError: image.sendError,
    edited: image.edited,
    isEditable: image.isEditable,
    reactions: image.reactions,
    readBy: image.readBy,
    group: null,
    grouped: false,
  }));
  galleryCache.set(group, entries);
  return entries;
}

/** The events a row stands for: the entry, or every image of a grid the core grouped into it */
export function rowEvents(entry: EventEntry): EventEntry[] {
  return entry.group ? galleryEntries(entry, entry.group) : [entry];
}

export function entryHtml(entry: EventEntry): string | null {
  return entryText(entry)?.html ?? null;
}

export function entryMsgtype(entry: EventEntry): string | null {
  switch (entry.content.type) {
    case 'text':
    case 'notice':
    case 'emote':
    case 'image':
    case 'video':
    case 'audio':
    case 'file':
    case 'location':
    case 'gallery':
      return `m.${entry.content.type}`;
    case 'verificationRequest':
      return 'm.key.verification.request';
    default:
      return null;
  }
}

export const TimelineEntriesContext = createContext<ReadonlyMap<string, EventEntry>>(new Map());

export function useTimelineEntry(eventId: string | null | undefined): EventEntry | null {
  const entries = useContext(TimelineEntriesContext);
  return (eventId && entries.get(eventId)) || null;
}
