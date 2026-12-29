import { useNavigate } from 'react-router-dom';
import { useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import type { Friend, MudrixClient } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useConfirm } from '@/app/hooks/useConfirm';
import { useToast } from '@/app/hooks/useToast';
import { currentRoomIdAtom, sidebarViewAtom, toggleUserProfileAtom } from '@/app/store/atoms';
import { useFriendActions } from '@/app/features/inbox/useFriendActions';
import { getErrorMessage } from '@/util/error';
import { friendName } from './friendsList';

interface Options {
  /** Another action (a room invite) is running: friend actions wait for it */
  blocked?: boolean;
  /** Runs before a profile or chat opens, so a popover can get out of the way */
  onLeave?: () => void;
}

/**
 * Everything a friend row can do, shared by Home, the Friends page and the Inbox. One action runs
 * at a time, and `busyId` disables the other rows' buttons meanwhile. Rows go by user: the hidden
 * friendship room is never opened.
 */
export function useFriendCommands(client: MudrixClient | null, options: Options = {}) {
  const { blocked = false, onLeave } = options;
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const confirm = useConfirm();
  const toggleProfile = useSetAtom(toggleUserProfileAtom);
  const setCurrentRoomId = useSetAtom(currentRoomIdAtom);
  const setSidebarView = useSetAtom(sidebarViewAtom);
  const { busyId, busyAction, acceptingId, begin, end, run } = useFriendActions(client);

  const openProfile = (friend: Friend, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    onLeave?.();
    toggleProfile({
      userId: friend.userId,
      anchorRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      triggerElement: element,
    });
  };

  const openChat = (roomId: string) => {
    onLeave?.();
    setCurrentRoomId(roomId);
    setSidebarView('dms');
    navigate(`/dm/${encodeURIComponent(roomId)}`);
  };

  const message = async (friend: Friend) => {
    if (!client || client !== getMatrixClientOrNull() || blocked) return;
    if (!begin(friend.userId, 'message')) return;
    try {
      const roomId = await client.startDm(friend.userId);
      // The account may have been switched while the chat was being made.
      if (client === getMatrixClientOrNull()) openChat(roomId);
    } catch (err) {
      if (client === getMatrixClientOrNull()) {
        toast.error(t('friends.actionFailed', { error: getErrorMessage(err) }));
      }
    } finally {
      end(friend.userId);
    }
  };

  const plain = async (
    friend: Friend,
    fn: (userId: string) => Promise<unknown>,
    accept = false
  ) => {
    if (blocked) return;
    await run(friend.userId, 'friend', fn, accept);
  };

  // Claimed before the confirm dialog opens, so nothing else can start behind it.
  const confirmed = async (
    friend: Friend,
    action: string,
    dialog: Parameters<typeof confirm>[0],
    fn: () => Promise<unknown>,
    failedKey: string
  ) => {
    if (blocked || !begin(friend.userId, action)) return;
    try {
      if (await confirm(dialog)) await fn();
    } catch (err) {
      toast.error(t(failedKey, { error: getErrorMessage(err) }));
    } finally {
      end(friend.userId);
    }
  };

  return {
    busyId,
    busyAction,
    acceptingId,
    openProfile,
    openChat,
    message,
    accept: (friend: Friend) => plain(friend, (id) => client!.acceptFriendRequest(id), true),
    decline: (friend: Friend) => plain(friend, (id) => client!.declineFriendRequest(id)),
    cancel: (friend: Friend) => plain(friend, (id) => client!.cancelFriendRequest(id)),
    // One core call ignores the sender (their homeserver then stops later requests) and ends
    // every friendship room with them; declining alone lets them ask again right away.
    declineAndBlock: (friend: Friend) => {
      const name = friendName(friend);
      return confirmed(
        friend,
        'block',
        {
          title: t('friends.declineAndBlockTitle', { name }),
          message: t('friends.declineAndBlockBody', { name, id: friend.userId }),
          confirmLabel: t('friends.declineAndBlock'),
          danger: true,
        },
        () => client!.blockFriend(friend.userId),
        'friends.declineAndBlockFailed'
      );
    },
    remove: (friend: Friend) =>
      confirmed(
        friend,
        'remove',
        {
          title: t('friends.removeTitle', { name: friendName(friend) }),
          message: t('friends.removeBody'),
          confirmLabel: t('friends.removeFriend'),
          danger: true,
        },
        () => client!.removeFriend(friend.userId),
        'friends.actionFailed'
      ),
  };
}
