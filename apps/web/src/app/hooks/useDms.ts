import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { RoomSummary } from '@mudrix/core';
import { getMatrixClient, getMatrixClientOrNull } from '@/client/initMatrix';
import { useAllRooms } from '@/app/data';
import { formatUserId } from '@/util/matrix';
import { roomUnreadState, type UnreadState } from '@/util/mentions';

const USER_ID_PATTERN = /^@[^:\s]+:\S+$/;

export interface DmEntry {
  room: RoomSummary;
  roomId: string;
  partnerId: string;
  partnerName: string;
  partnerAvatarMxc: string | null;
  avatarMxc: string | null;
  unread: UnreadState;
}

/** Joined direct chats, most recently active first */
export function useDms(): DmEntry[] {
  const rooms = useAllRooms();
  return useMemo(
    () =>
      rooms
        .filter((r) => r.isDirect && !r.isInvite && !r.isSpace && !r.isTombstoned)
        .map((room) => ({
          room,
          roomId: room.id,
          partnerId: room.dmUserId ?? '',
          partnerName: room.dmUserName ?? formatUserId(room.dmUserId ?? room.id),
          partnerAvatarMxc: room.dmUserAvatar,
          avatarMxc: room.avatarUrl ?? room.dmUserAvatar,
          unread: roomUnreadState(room),
        }))
        .sort((a, b) => {
          const at = a.room.lastActivity ?? 0;
          const bt = b.room.lastActivity ?? 0;
          if (at !== bt) return bt - at;
          return a.partnerName.localeCompare(b.partnerName);
        }),
    [rooms]
  );
}

/**
 * The chat {@link startDm} opens with this user, `null` when it would start a new one, or
 * `undefined` while that isn't known
 */
export function useExistingDm(userId: string | undefined): string | null | undefined {
  const client = getMatrixClientOrNull();
  const { data } = useQuery({
    queryKey: ['existing-dm', client?.userId(), userId],
    queryFn: () => getMatrixClient().existingDm(userId!),
    enabled: !!client && !!userId && USER_ID_PATTERN.test(userId),
    staleTime: 0,
  });
  return data;
}

/** Opens the existing direct chat with a user, or starts one; resolves to its room id */
export function startDm(userId: string): Promise<string> {
  return getMatrixClient().startDm(userId);
}
