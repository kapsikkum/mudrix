import type { RoomDetails } from '@mudrix/core';
import type { EventEntry } from './entry';

export interface MessagePermissions {
  canEdit: boolean;
  canRedact: boolean;
  canPin: boolean;
  canReact: boolean;
  canReply: boolean;
}

export interface RoomPermissions {
  canPin: boolean;
  canSendMessage: boolean;
  canReact: boolean;
  canRedactOwn: boolean;
  canRedactOthers: boolean;
}

export function computeRoomPermissions(details: RoomDetails | null): RoomPermissions {
  const permissions = details?.permissions;
  return {
    canPin: permissions?.pin ?? false,
    canSendMessage: permissions?.sendMessages ?? false,
    canReact: permissions?.react ?? false,
    canRedactOwn: permissions?.redactOwn ?? false,
    canRedactOthers: permissions?.redactOthers ?? false,
  };
}

export function computeMessagePermissions(
  event: EventEntry,
  perms: RoomPermissions
): MessagePermissions {
  return {
    canEdit: event.isOwn && perms.canSendMessage,
    // A message that hasn't reached the server can always be discarded
    canRedact:
      (event.isOwn && (perms.canRedactOwn || event.eventId === null)) || perms.canRedactOthers,
    canPin: perms.canPin && event.eventId !== null,
    canReact: perms.canReact,
    // A live location is a state event, and replies to those can't be sent
    canReply: perms.canSendMessage && event.content.type !== 'liveLocation',
  };
}
