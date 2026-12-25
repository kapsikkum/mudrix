import type { Descendant } from 'slate';
import { toMarkdown, toHtml, withPlainRoomLinks } from './toMarkdown';
import { withoutCode } from '@/util/withoutCode';
import { collectMentionedUserIds, hasRoomMention, roomMentionsInBody } from './mentions';

export interface BuiltTextContent {
  body: string;
  content: Record<string, unknown>;
  formattedBody: string;
  mentionedUserIds: string[];
  roomMentioned: boolean;
}

export function buildTextContent(
  value: Descendant[],
  options?: { forceFormatted?: boolean; myId?: string }
): BuiltTextContent {
  const { markdown } = toMarkdown(value);
  const body = withPlainRoomLinks(markdown.trim());
  const { html: formattedBody, hasCustomContent } = toHtml(value);
  const mentionedUserIds = collectMentionedUserIds(value, options?.myId);
  const roomMentioned = hasRoomMention(value) || roomMentionsInBody(withoutCode(body));

  const content: Record<string, unknown> = {
    msgtype: 'm.text',
    body,
  };

  if (
    hasCustomContent ||
    mentionedUserIds.length > 0 ||
    roomMentioned ||
    formattedBody !== body ||
    options?.forceFormatted
  ) {
    content.format = 'org.matrix.custom.html';
    content.formatted_body = formattedBody;
  }

  if (roomMentioned) {
    content['m.mentions'] = {
      user_ids: mentionedUserIds,
      room: true,
    };
  } else {
    // Always attach m.mentions (even empty) so legacy push rules are disabled
    content['m.mentions'] = mentionedUserIds.length > 0 ? { user_ids: mentionedUserIds } : {};
  }

  return { body, content, formattedBody, mentionedUserIds, roomMentioned };
}
