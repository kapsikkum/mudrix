import { useMemo } from 'react';
import { useAtomValue } from 'jotai';
import { selectAtom } from 'jotai/utils';
import type { Friend, MudrixClient } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import { ListDecoratedAvatar, useListCosmetics } from '@/app/features/profile/ListCosmetics';
import { showPresenceAtom } from '@/app/store/atoms/settings';
import { presenceMapAtom, presenceVisibleAtom, statusMsgMapAtom } from '@/app/store/atoms';
import type { PresenceState } from '@/app/store/atoms';
import { effectiveDotPresence } from '@/util/profileCosmetics';
import { friendName } from './friendsList';

const NOBODY: Record<string, PresenceState> = {};

/** Who is around, or nobody at all: presence is only shown to people who share theirs. */
export function useVisiblePresence(): Record<string, PresenceState> {
  const supported = useAtomValue(presenceVisibleAtom);
  const shares = useAtomValue(showPresenceAtom);
  const presence = useAtomValue(presenceMapAtom);
  return supported && shares ? presence : NOBODY;
}

/** Presence dot, avatar decoration and status line of a friend; the profile loads once `seen`. */
export function useFriendLook(client: MudrixClient, userId: string, seen: boolean) {
  const showPresence = useAtomValue(presenceVisibleAtom);
  const presenceAtom = useMemo(() => selectAtom(presenceMapAtom, (m) => m[userId]), [userId]);
  const messageAtom = useMemo(() => selectAtom(statusMsgMapAtom, (m) => m[userId]), [userId]);
  const presence = useAtomValue(presenceAtom);
  const statusMsg = useAtomValue(messageAtom);
  const { decoration, status } = useListCosmetics(client, userId, seen);
  const line = [status?.emoji, status?.text].filter(Boolean).join(' ') || statusMsg || null;
  return {
    decoration,
    line,
    presence: showPresence ? effectiveDotPresence(presence, status?.mode) : undefined,
  };
}

export function FriendAvatar({
  friend,
  client,
  size = 'md',
  look,
}: {
  friend: Friend;
  client: MudrixClient;
  size?: 'md' | 'lg';
  look?: Pick<ReturnType<typeof useFriendLook>, 'decoration' | 'presence'>;
}) {
  return (
    <ListDecoratedAvatar decoration={look?.decoration} client={client}>
      <Avatar
        name={friendName(friend)}
        id={friend.userId}
        mxcUrl={friend.avatarUrl ?? null}
        client={client}
        size={size}
        placeholder="logo"
        presence={look?.presence}
      />
    </ListDecoratedAvatar>
  );
}
