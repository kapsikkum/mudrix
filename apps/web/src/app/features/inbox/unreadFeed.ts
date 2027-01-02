import type { TFunction } from 'i18next';
import type { LastMessageKind, PersonaView, RoomSummary } from '@mudrix/core';

/**
 * One row of the core's unread feed, as generated for the client. Fields beyond eventId/roomId
 * are read nullishly in the UI, so a generated shape that makes some of them optional still works.
 */
export interface UnreadFeedItem {
  eventId: string;
  kind: 'mention' | 'threadReply' | 'directMessage';
  roomId: string;
  roomName: string | null;
  roomAvatarUrl: string | null;
  isDirect: boolean;
  dmUserId: string | null;
  dmUserName: string | null;
  dmUserAvatarUrl: string | null;
  threadRoot: string | null;
  senderId: string;
  senderName: string | null;
  senderAvatarUrl: string | null;
  persona: PersonaView | null;
  timestamp: number;
  body: string;
  previewKind: LastMessageKind;
}

/** Kinds the room list already names in words (`nav.preview.*`), as in lastMessagePreview. */
const NAMED_PREVIEW_KINDS: ReadonlySet<string> = new Set([
  'image',
  'video',
  'audio',
  'file',
  'sticker',
  'poll',
  'call',
  'liveLocation',
]);

/**
 * The one line under a feed row. Only a text preview may show its body — the core's
 * preview_of_content has already stripped reply quotes and masked spoilers for that kind.
 * Every other kind is named, never shown raw: a still-encrypted or otherwise unshowable event
 * arrives as `other` (or with no usable kind/body) and gets the usual translated undecryptable
 * placeholder instead of any fallback text.
 */
export function unreadFeedSnippet(
  item: Pick<UnreadFeedItem, 'body' | 'previewKind'>,
  t: TFunction
): string {
  const kind = item.previewKind;
  if (kind === 'text') {
    const body = item.body?.trim();
    if (body) return body;
  } else if (kind && NAMED_PREVIEW_KINDS.has(kind)) {
    return t(`nav.preview.${kind}`);
  }
  return t('timeline.undecryptable.group', { count: 1 });
}

/**
 * Changes only when a room that could be in the feed changes what is unread in it: counts,
 * marked-unread, mute/archived state, latest activity, or its latest message's kind/sender/time
 * (a decryption landing changes the kind). Message bodies deliberately stay out of the key.
 * Used as part of the feed query key, so a refetch happens on these changes — reads included —
 * and never on an unrelated re-render.
 */
export function unreadFeedFingerprint(rooms: RoomSummary[]): string {
  return rooms
    .filter(
      (room) =>
        !room.isSpace &&
        !room.isInvite &&
        !room.isTombstoned &&
        (room.unreadMessages > 0 ||
          room.unreadMentions > 0 ||
          room.unreadThreads > 0 ||
          room.unreadNotifications > 0 ||
          room.markedUnread)
    )
    .map((room) =>
      [
        room.id,
        room.unreadMessages,
        room.unreadMentions,
        room.unreadThreads,
        room.unreadNotifications,
        room.markedUnread ? 1 : 0,
        room.notificationMode ?? '',
        room.isArchived ? 1 : 0,
        room.lastActivity ?? '',
        room.lastMessage
          ? `${room.lastMessage.kind}:${room.lastMessage.timestamp}:${room.lastMessage.senderId}`
          : '',
      ].join(':')
    )
    .sort()
    .join('|');
}
