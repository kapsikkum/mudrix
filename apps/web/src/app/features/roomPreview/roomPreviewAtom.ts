import { atom, useSetAtom } from 'jotai';
import type { PublicRoom } from '@mudrix/core';

/** A room or space to show before joining it, from a link, Explore, the inbox or an address */
export interface RoomPreviewRequest {
  idOrAlias: string;
  via?: string[];
  /** What is already known of it (an Explore card), shown while the preview loads */
  initial?: PublicRoom;
}

export const roomPreviewAtom = atom<RoomPreviewRequest | null>(null);

export function useOpenRoomPreview(): (request: RoomPreviewRequest) => void {
  return useSetAtom(roomPreviewAtom);
}

export function roomPath(roomId: string, isSpace: boolean, isDirect: boolean): string {
  const id = encodeURIComponent(roomId);
  if (isSpace) return `/space/${id}`;
  return isDirect ? `/dm/${id}` : `/r/${id}`;
}
