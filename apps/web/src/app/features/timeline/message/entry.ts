import { createContext, useContext } from 'react';
import type { EntryContent, MediaInfo, PersonaView, TimelineEntry } from '@mudrix/core';

export type EventEntry = Extract<TimelineEntry, { kind: 'event' }>;
export type TextEntryContent = Extract<EntryContent, { type: 'text' | 'notice' | 'emote' }>;
export type MediaEntryContent = Extract<
  EntryContent,
  { type: 'image' | 'video' | 'audio' | 'file' | 'sticker' }
>;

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

/** Messages with the same key from the same sender share a row */
export function personaKey(entry: EventEntry): string {
  return entry.persona?.key ?? '';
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

export function entryBody(entry: EventEntry): string {
  const { content } = entry;
  switch (content.type) {
    case 'text':
    case 'notice':
    case 'emote':
    case 'sticker':
    case 'location':
      return content.body;
    case 'gallery':
      return content.body || (content.items[0]?.media.filename ?? '');
    case 'image':
    case 'video':
    case 'audio':
    case 'file':
      return content.media.caption ?? content.media.filename;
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
