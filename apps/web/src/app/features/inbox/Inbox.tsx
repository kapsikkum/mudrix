import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import {
  TrayIcon,
  HashStraightIcon,
  StackIcon,
  EnvelopeSimpleOpenIcon,
  ProhibitIcon,
  SpinnerGapIcon,
  UserPlusIcon,
} from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { Avatar } from '@/app/components/Avatar';
import { Popover } from '@/app/components/Popover/Popover';
import {
  currentRoomIdAtom,
  inboxInitialTabAtom,
  inboxOpenAtom,
  mobileDrawerOpenAtom,
  pendingEventJumpAtom,
  openRoomThreadAtom,
  sidebarViewAtom,
  toggleUserProfileAtom,
  type InboxTab,
} from '@/app/store/atoms';
import { sendReadReceiptsAtom } from '@/app/store/atoms/settings';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useToast } from '@/app/hooks/useToast';
import { useConfirm } from '@/app/hooks/useConfirm';
import { getErrorMessage } from '@/util/error';
import { formatRelativeTime } from '@/util/format';
import { getRoomUnreadCount } from '@/util/mentions';
import { markRoomsAsRead } from '@/app/pages/client/markAsRead';
import { savedMessagesAtom, toggleSavedMessage } from '@/util/savedMessages';
import { useAllRooms } from '@/app/data';
import { useOpenRoomPreview } from '@/app/features/roomPreview/roomPreviewAtom';
import { useInvites, type Invite } from './useInvites';
import { useMentions, useHasUnreadMentions, type Mention } from './useMentions';
import { useInboxCounts } from './useInboxCounts';
import { countLabel, unreadRooms } from './inboxCounts';
import { SavedRow, ThreadRow, type RowKind } from './InboxRows';
import { isRowActivationKey } from '@/app/features/keyboardShortcuts/keyEvents';
import { useThreadsInbox, type InboxThread } from './useThreadsInbox';
import { useInviteActions } from './useInviteActions';
import { useFriendActions } from './useFriendActions';
import {
  friendList,
  incomingFriendRequests,
  outgoingFriendRequests,
  useFriendsState,
  type Friend,
} from './useFriends';
import { formatUserId } from '@/util/matrix';
import * as css from './Inbox.css';
import { vars } from '@/theme/vars.css';

type Tab = InboxTab;

function friendName(friend: Friend): string {
  return friend.displayName ?? formatUserId(friend.userId);
}

function friendSince(friend: Friend, language: string): string | null {
  if (friend.since == null) return null;
  return new Intl.DateTimeFormat(language, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(friend.since);
}

const ROUTE_PREFIX: Record<Invite['kind'], string> = {
  room: '/r/',
  dm: '/dm/',
  space: '/space/',
};

function InboxContent({ mobile = false }: { mobile?: boolean }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const confirmDialog = useConfirm();
  const client = getMatrixClientOrNull();
  const setOpen = useSetAtom(inboxOpenAtom);
  const setDrawerOpen = useSetAtom(mobileDrawerOpenAtom);
  const initialTab = useAtomValue(inboxInitialTabAtom);
  const setInitialTab = useSetAtom(inboxInitialTabAtom);
  // An opener can ask for a specific tab (Home's Friends panel → `friends`): it becomes the
  // first pick, ahead of the first-non-empty default below. The atom is consumed on mount and
  // cleared, and closing unmounts this content on both surfaces (desktop popover and the
  // mobile page), so the next plain opening starts on the default tab again.
  const [pickedTab, setTab] = useState<Tab | null>(() => initialTab);
  useEffect(() => {
    setInitialTab(null);
  }, [setInitialTab]);
  const sendReadReceipts = useAtomValue(sendReadReceiptsAtom);

  const invites = useInvites();
  const { friends, loaded: friendsLoaded } = useFriendsState(client);
  const incomingFriends = useMemo(
    () => incomingFriendRequests(friends).sort((a, b) => (b.since ?? 0) - (a.since ?? 0)),
    [friends]
  );
  const friendEntries = useMemo(
    () =>
      friendList(friends).sort((a, b) => friendName(a).localeCompare(friendName(b), i18n.language)),
    [friends, i18n.language]
  );
  const outgoingFriends = useMemo(
    () =>
      outgoingFriendRequests(friends).sort((a, b) =>
        friendName(a).localeCompare(friendName(b), i18n.language)
      ),
    [friends, i18n.language]
  );
  const invitesCount = invites.length + incomingFriends.length;
  const {
    busyId: friendBusyId,
    busyAction: friendBusyAction,
    acceptingId: friendAcceptingId,
    begin: beginFriendAction,
    end: endFriendAction,
    run: runFriendActionShared,
  } = useFriendActions(client);
  const toggleProfile = useSetAtom(toggleUserProfileAtom);
  const setCurrentRoomId = useSetAtom(currentRoomIdAtom);
  const setSidebarView = useSetAtom(sidebarViewAtom);
  const { mentions, mentionRoomIds } = useMentions(true);
  const hasUnreadMentions = useHasUnreadMentions();
  const saved = useAtomValue(savedMessagesAtom);
  const setPendingJump = useSetAtom(pendingEventJumpAtom);
  const openRoomThread = useSetAtom(openRoomThreadAtom);
  const openRoomPreview = useOpenRoomPreview();
  const allRooms = useAllRooms();
  const unreadList = useMemo(() => unreadRooms(allRooms), [allRooms]);
  // Opens on the first tab with something in it until a tab is picked
  const tab: Tab =
    pickedTab ??
    (invitesCount > 0
      ? 'invites'
      : unreadList.length > 0
        ? 'unreads'
        : mentions.length > 0
          ? 'mentions'
          : 'invites');
  const { threads: inboxThreads } = useThreadsInbox(tab === 'threads');

  const friendsTabCount = friendEntries.length + outgoingFriends.length;
  const activeCount =
    tab === 'invites'
      ? invitesCount
      : tab === 'friends'
        ? friendsTabCount
        : tab === 'unreads'
          ? unreadList.length
          : tab === 'mentions'
            ? mentions.length
            : tab === 'threads'
              ? inboxThreads.length
              : saved.length;

  const openRoom = (kind: Invite['kind'], roomId: string) => {
    setOpen(false);
    if (mobile) setDrawerOpen(false);
    navigate(ROUTE_PREFIX[kind] + encodeURIComponent(roomId));
  };

  const {
    busyId,
    acceptingId,
    setBusyId,
    accept: handleAccept,
    decline: handleDecline,
  } = useInviteActions({
    client,
    onAccepted: (invite) => openRoom(invite.kind, invite.roomId),
  });

  // Friend actions and room-invite actions serialize against each other: starting one
  // disables the other's buttons, so an accept and a decline-and-block (possibly of the
  // same person) can never run in parallel.
  const anyActionBusy = friendBusyId !== null || busyId !== null;

  const handleMarkRead = (roomId: string) => {
    if (!client) return;
    void markRoomsAsRead(client, sendReadReceipts, [roomId]);
  };

  const handleMarkAllRead = () => {
    if (!client) return;
    const roomIds = tab === 'unreads' ? unreadList.map((room) => room.id) : mentionRoomIds;
    void markRoomsAsRead(client, sendReadReceipts, roomIds);
  };

  const closeForRoom = () => {
    setOpen(false);
    if (mobile) setDrawerOpen(false);
  };

  const previewInvite = (invite: Invite) => {
    closeForRoom();
    openRoomPreview({ idOrAlias: invite.roomId });
  };

  const handleOpenSaved = (entry: { roomId: string; eventId: string }, kind: RowKind) => {
    closeForRoom();
    setPendingJump({ roomId: entry.roomId, eventId: entry.eventId });
    navigate(ROUTE_PREFIX[kind] + encodeURIComponent(entry.roomId));
  };

  const handleOpenThread = (item: InboxThread, kind: RowKind) => {
    closeForRoom();
    openRoomThread({ roomId: item.room.id, rootEventId: item.info.rootEventId });
    navigate(ROUTE_PREFIX[kind] + encodeURIComponent(item.room.id));
  };

  const handleOpenMention = (mention: Mention) => {
    if (mention.threadRoot) {
      closeForRoom();
      openRoomThread({ roomId: mention.roomId, rootEventId: mention.threadRoot });
      navigate(ROUTE_PREFIX[mention.kind] + encodeURIComponent(mention.roomId));
      return;
    }
    handleOpenSaved(mention, mention.kind);
  };

  const handleRemoveSaved = (entry: { roomId: string; eventId: string }) => {
    if (!client) return;
    toggleSavedMessage(client, entry.roomId, entry.eventId).catch((err) =>
      toast.error(t('timeline.saveFailed', { error: getErrorMessage(err) }))
    );
  };

  // Decline and block stays here: it confirms first, then declines and ignores the inviter.
  const handleDeclineAndBlock = async (invite: Invite) => {
    if (!client || !invite.inviterUserId || busyId || friendBusyId) return;
    const inviterName = invite.inviterDisplayName ?? invite.inviterUserId;
    // Busy from the confirm onwards, so no accept/decline can start alongside this one.
    setBusyId(invite.roomId);
    try {
      const ok = await confirmDialog({
        title: t('invite.declineAndBlockTitle', { name: inviterName }),
        message: t('invite.declineAndBlockBody', { name: inviterName, id: invite.inviterUserId }),
        confirmLabel: t('invite.declineAndBlock'),
        danger: true,
      });
      if (!ok) return;
      await client.declineInvite(invite.roomId);
      await client.ignoreUser(invite.inviterUserId);
    } catch (err) {
      toast.error(t('invite.declineAndBlockFailed', { error: getErrorMessage(err) }));
    } finally {
      setBusyId(null);
    }
  };

  // A friend row opens the person's profile; the friendship room itself is never opened.
  const openFriendProfile = (friend: Friend, element: HTMLElement) => {
    closeForRoom();
    const rect = element.getBoundingClientRect();
    toggleProfile({
      userId: friend.userId,
      anchorRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      triggerElement: element,
    });
  };

  const runFriendAction = async (friend: Friend, run: () => Promise<void>, accepting = false) => {
    if (!client || busyId) return;
    await runFriendActionShared(friend.userId, 'friend', () => run(), accepting);
  };

  const handleAcceptFriend = (friend: Friend) =>
    runFriendAction(friend, () => client!.acceptFriendRequest(friend.userId), true);

  const handleDeclineFriend = (friend: Friend) =>
    runFriendAction(friend, () => client!.declineFriendRequest(friend.userId));

  const handleCancelFriend = (friend: Friend) =>
    runFriendAction(friend, () => client!.cancelFriendRequest(friend.userId));

  // Decline and block for a friend request: one core call ignores the sender (so their
  // homeserver stops later requests) and ends every friendship room with them. Declining
  // alone would leave them free to send a fresh request immediately.
  const handleDeclineAndBlockFriend = async (friend: Friend) => {
    if (!client || busyId) return;
    if (!beginFriendAction(friend.userId, 'block')) return;
    try {
      const name = friendName(friend);
      const ok = await confirmDialog({
        title: t('friends.declineAndBlockTitle', { name }),
        message: t('friends.declineAndBlockBody', { name, id: friend.userId }),
        confirmLabel: t('friends.declineAndBlock'),
        danger: true,
      });
      if (!ok) return;
      await client.blockFriend(friend.userId);
    } catch (err) {
      toast.error(t('friends.declineAndBlockFailed', { error: getErrorMessage(err) }));
    } finally {
      endFriendAction(friend.userId);
    }
  };

  const handleRemoveFriend = async (friend: Friend) => {
    if (!client || busyId) return;
    if (!beginFriendAction(friend.userId, 'remove')) return;
    try {
      const ok = await confirmDialog({
        title: t('friends.removeTitle', { name: friendName(friend) }),
        message: t('friends.removeBody'),
        confirmLabel: t('friends.removeFriend'),
        danger: true,
      });
      if (!ok) return;
      await client.removeFriend(friend.userId);
    } catch (err) {
      toast.error(t('friends.actionFailed', { error: getErrorMessage(err) }));
    } finally {
      endFriendAction(friend.userId);
    }
  };

  const handleMessageFriend = async (friend: Friend) => {
    if (!client || client !== getMatrixClientOrNull() || busyId) return;
    if (!beginFriendAction(friend.userId, 'message')) return;
    try {
      const roomId = await client.startDm(friend.userId);
      if (client !== getMatrixClientOrNull()) return;
      setCurrentRoomId(roomId);
      setSidebarView('dms');
      closeForRoom();
      navigate(`/dm/${encodeURIComponent(roomId)}`);
    } catch (err) {
      toast.error(t('friends.actionFailed', { error: getErrorMessage(err) }));
    } finally {
      endFriendAction(friend.userId);
    }
  };

  const markAllButton = ((tab === 'mentions' && hasUnreadMentions) ||
    (tab === 'unreads' && unreadList.length > 0)) && (
    <Tooltip content={t('common.markAllRead')}>
      <button
        type="button"
        className={css.headerAction}
        onClick={handleMarkAllRead}
        aria-label={t('common.markAllRead')}
      >
        <EnvelopeSimpleOpenIcon size={16} />
      </button>
    </Tooltip>
  );

  return (
    <>
      {!mobile && (
        <div className={css.header}>
          <span id="inbox-title" className={css.title}>
            <TrayIcon size={18} weight="fill" className={css.titleIcon} />
            {t('inbox.title')}
          </span>
          {markAllButton}
        </div>
      )}

      <div className={css.tabs} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'invites'}
          className={tab === 'invites' ? css.tabActive : css.tab}
          onClick={() => setTab('invites')}
        >
          {t('inbox.tabInvites')}
          {invitesCount > 0 && (
            <span className={css.tabCountAccent}>{invitesCount > 99 ? '99+' : invitesCount}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'friends'}
          className={tab === 'friends' ? css.tabActive : css.tab}
          onClick={() => setTab('friends')}
        >
          {t('inbox.tabFriends')}
          {friendsTabCount > 0 && (
            <span className={css.tabCount}>{friendsTabCount > 99 ? '99+' : friendsTabCount}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'unreads'}
          className={tab === 'unreads' ? css.tabActive : css.tab}
          onClick={() => setTab('unreads')}
        >
          {t('inbox.tabUnreads')}
          {unreadList.length > 0 && (
            <span className={css.tabCountAccent}>{countLabel(unreadList.length)}</span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'mentions'}
          className={tab === 'mentions' ? css.tabActive : css.tab}
          onClick={() => setTab('mentions')}
        >
          {t('inbox.tabMentions')}
          {mentions.length > 0 && (
            <span className={css.tabCountDanger}>
              {mentions.length > 99 ? '99+' : mentions.length}
            </span>
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'threads'}
          className={tab === 'threads' ? css.tabActive : css.tab}
          onClick={() => setTab('threads')}
        >
          {t('inbox.tabThreads')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'saved'}
          className={tab === 'saved' ? css.tabActive : css.tab}
          onClick={() => setTab('saved')}
        >
          {t('inbox.tabSaved')}
          {saved.length > 0 && (
            <span className={tab === 'saved' ? css.tabCountAccent : css.tabCount}>
              {saved.length > 99 ? '99+' : saved.length}
            </span>
          )}
        </button>
        {mobile && markAllButton}
      </div>

      <div className={css.content}>
        {tab === 'friends' && !friendsLoaded ? (
          <div className={css.empty} role="status">
            {t('common.loading')}
          </div>
        ) : activeCount === 0 ? (
          <div className={css.empty}>
            {tab === 'invites'
              ? t('inbox.emptyInvites')
              : tab === 'friends'
                ? t('friends.emptyFriends')
                : tab === 'unreads'
                  ? t('inbox.emptyUnreads')
                  : tab === 'mentions'
                    ? t('inbox.emptyMentions')
                    : tab === 'threads'
                      ? t('inbox.emptyThreads')
                      : t('inbox.emptySaved')}
          </div>
        ) : tab === 'invites' ? (
          <>
            {incomingFriends.map((friend) => {
              const name = friendName(friend);
              const when =
                friend.since != null ? formatRelativeTime(friend.since, t, i18n.language) : '';
              return (
                <div
                  key={friend.userId}
                  className={css.item}
                  role="button"
                  tabIndex={0}
                  onClick={(e) => openFriendProfile(friend, e.currentTarget)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openFriendProfile(friend, e.currentTarget);
                    }
                  }}
                >
                  <Avatar
                    name={name}
                    id={friend.userId}
                    mxcUrl={friend.avatarUrl ?? null}
                    client={client ?? undefined}
                    size="sm"
                  />
                  <div className={css.info}>
                    <span className={css.name}>
                      <span className={css.kindPrefix}>
                        <UserPlusIcon size={13} weight="regular" />
                      </span>
                      {name}
                    </span>
                    <span className={css.subRow}>
                      <span className={css.sub}>{t('friends.incomingLabel')}</span>
                      {when && <span className={css.time}>{when}</span>}
                    </span>
                  </div>
                  <div className={css.actions}>
                    <button
                      type="button"
                      className={css.acceptButton}
                      disabled={anyActionBusy}
                      aria-busy={friendAcceptingId === friend.userId || undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleAcceptFriend(friend);
                      }}
                    >
                      {friendAcceptingId === friend.userId && (
                        <SpinnerGapIcon size={12} className="icon-spin" aria-hidden />
                      )}
                      {t('common.accept')}
                    </button>
                    <button
                      type="button"
                      className={css.declineButton}
                      disabled={anyActionBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeclineFriend(friend);
                      }}
                    >
                      {t('common.decline')}
                    </button>
                    <Tooltip content={t('friends.declineAndBlock')}>
                      <button
                        type="button"
                        className={css.blockButton}
                        aria-label={t('friends.declineAndBlock')}
                        disabled={anyActionBusy}
                        aria-busy={
                          (friendBusyAction === 'block' && friendBusyId === friend.userId) ||
                          undefined
                        }
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeclineAndBlockFriend(friend);
                        }}
                      >
                        <ProhibitIcon size={14} />
                      </button>
                    </Tooltip>
                  </div>
                </div>
              );
            })}
            {invites.map((invite) => {
              const inviterName = invite.inviterDisplayName ?? t('invite.unknownInviter');
              const KindIcon = invite.kind === 'space' ? StackIcon : HashStraightIcon;
              const when = invite.ts != null ? formatRelativeTime(invite.ts, t, i18n.language) : '';
              return (
                <div
                  key={invite.roomId}
                  className={css.item}
                  role="button"
                  tabIndex={0}
                  onClick={() => previewInvite(invite)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      previewInvite(invite);
                    }
                  }}
                >
                  <Avatar
                    name={invite.name}
                    id={invite.roomId}
                    mxcUrl={invite.avatarMxc}
                    client={client ?? undefined}
                    size="sm"
                    square={invite.kind === 'space'}
                  />
                  <div className={css.info}>
                    <span className={css.name}>
                      <span className={css.kindPrefix}>
                        {invite.kind === 'dm' ? '@' : <KindIcon size={13} weight="regular" />}
                      </span>
                      {invite.name}
                    </span>
                    <span className={css.subRow}>
                      <span className={css.sub}>{t('inbox.invitedBy', { name: inviterName })}</span>
                      {when && <span className={css.time}>{when}</span>}
                    </span>
                  </div>
                  <div className={css.actions}>
                    <button
                      type="button"
                      className={css.acceptButton}
                      disabled={anyActionBusy}
                      aria-busy={acceptingId === invite.roomId || undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleAccept(invite);
                      }}
                    >
                      {acceptingId === invite.roomId && (
                        <SpinnerGapIcon size={12} className="icon-spin" aria-hidden />
                      )}
                      {t('common.accept')}
                    </button>
                    <button
                      type="button"
                      className={css.declineButton}
                      disabled={anyActionBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDecline(invite);
                      }}
                    >
                      {t('common.decline')}
                    </button>
                    {invite.inviterUserId && (
                      <Tooltip content={t('invite.declineAndBlock')}>
                        <button
                          type="button"
                          className={css.blockButton}
                          aria-label={t('invite.declineAndBlock')}
                          disabled={anyActionBusy}
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeclineAndBlock(invite);
                          }}
                        >
                          <ProhibitIcon size={14} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </div>
              );
            })}
          </>
        ) : tab === 'friends' ? (
          <>
            {friendEntries.map((friend) => {
              const name = friendName(friend);
              const since = friendSince(friend, i18n.language);
              return (
                <div
                  key={friend.userId}
                  className={css.item}
                  role="button"
                  tabIndex={0}
                  onClick={(e) => openFriendProfile(friend, e.currentTarget)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openFriendProfile(friend, e.currentTarget);
                    }
                  }}
                >
                  <Avatar
                    name={name}
                    id={friend.userId}
                    mxcUrl={friend.avatarUrl ?? null}
                    client={client ?? undefined}
                    size="sm"
                  />
                  <div className={css.info}>
                    <span className={css.name}>{name}</span>
                    <span className={css.sub}>
                      {since ? t('friends.friendSince', { when: since }) : t('friends.friendLabel')}
                    </span>
                  </div>
                  <div className={css.actions}>
                    <button
                      type="button"
                      className={css.acceptButton}
                      disabled={anyActionBusy}
                      aria-busy={friendBusyId === friend.userId || undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleMessageFriend(friend);
                      }}
                    >
                      {t('profile.message')}
                    </button>
                    <button
                      type="button"
                      className={css.declineButton}
                      disabled={anyActionBusy}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleRemoveFriend(friend);
                      }}
                    >
                      {t('friends.removeFriend')}
                    </button>
                  </div>
                </div>
              );
            })}
            {outgoingFriends.map((friend) => {
              const name = friendName(friend);
              return (
                <div
                  key={friend.userId}
                  className={css.item}
                  role="button"
                  tabIndex={0}
                  onClick={(e) => openFriendProfile(friend, e.currentTarget)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openFriendProfile(friend, e.currentTarget);
                    }
                  }}
                >
                  <Avatar
                    name={name}
                    id={friend.userId}
                    mxcUrl={friend.avatarUrl ?? null}
                    client={client ?? undefined}
                    size="sm"
                  />
                  <div className={css.info}>
                    <span className={css.name}>{name}</span>
                    <span className={css.sub}>{t('friends.requestSent')}</span>
                  </div>
                  <div className={css.actions}>
                    <button
                      type="button"
                      className={css.declineButton}
                      disabled={anyActionBusy}
                      aria-busy={friendBusyId === friend.userId || undefined}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleCancelFriend(friend);
                      }}
                    >
                      {t('friends.cancelRequest')}
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        ) : tab === 'unreads' ? (
          unreadList.map((room) => {
            const kind: Invite['kind'] = room.isDirect ? 'dm' : 'room';
            const name = room.isDirect
              ? (room.dmUserName ?? room.name ?? room.id)
              : (room.name ?? room.id);
            const count = getRoomUnreadCount(room);
            return (
              <div
                key={room.id}
                className={css.item}
                role="button"
                tabIndex={0}
                onClick={() => openRoom(kind, room.id)}
                onKeyDown={(e) => {
                  if (isRowActivationKey(e)) {
                    e.preventDefault();
                    openRoom(kind, room.id);
                  }
                }}
              >
                <Avatar
                  name={name}
                  id={room.isDirect ? (room.dmUserId ?? room.id) : room.id}
                  mxcUrl={room.isDirect ? room.dmUserAvatar : room.avatarUrl}
                  client={client ?? undefined}
                  size="sm"
                />
                <div className={css.info}>
                  <span className={css.name}>{name}</span>
                  <span className={css.sub}>
                    {room.unreadMentions > 0
                      ? t('inbox.mentionedTimes', { count: room.unreadMentions })
                      : t('inbox.newMessages', { count })}
                  </span>
                </div>
                <span className={css.entryMeta}>
                  {room.lastActivity != null && (
                    <span className={css.time}>
                      {formatRelativeTime(room.lastActivity, t, i18n.language)}
                    </span>
                  )}
                  <Tooltip placement="left" content={t('common.markRead')}>
                    <button
                      type="button"
                      className={css.markReadButton}
                      aria-label={t('common.markRead')}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleMarkRead(room.id);
                      }}
                    >
                      <EnvelopeSimpleOpenIcon size={14} />
                    </button>
                  </Tooltip>
                </span>
              </div>
            );
          })
        ) : tab === 'threads' ? (
          inboxThreads.map((item) =>
            client ? (
              <ThreadRow
                key={`${item.room.id}:${item.info.rootEventId}`}
                client={client}
                item={item}
                onOpen={handleOpenThread}
              />
            ) : null
          )
        ) : tab === 'saved' ? (
          saved.map((entry) =>
            client ? (
              <SavedRow
                key={entry.eventId}
                client={client}
                saved={entry}
                onOpen={handleOpenSaved}
                onRemove={handleRemoveSaved}
              />
            ) : null
          )
        ) : (
          mentions.map((mention) => (
            <div
              key={mention.eventId || `${mention.roomId}:${mention.ts}`}
              className={css.item}
              role="button"
              tabIndex={0}
              onClick={() => handleOpenMention(mention)}
              onKeyDown={(e) => {
                if (isRowActivationKey(e)) {
                  e.preventDefault();
                  handleOpenMention(mention);
                }
              }}
            >
              <Avatar
                name={mention.roomName}
                id={mention.roomId}
                mxcUrl={mention.roomAvatarMxc}
                client={client ?? undefined}
                size="sm"
              />
              <div className={css.info}>
                <span className={css.name}>
                  <bdi>{mention.roomName}</bdi>
                </span>
                <span className={css.sub}>
                  {t(mention.isCall ? 'inbox.calledYou' : 'inbox.mentionedYou', {
                    name: mention.senderName,
                  })}
                </span>
              </div>
              <span className={css.entryMeta}>
                <span className={css.time}>{formatRelativeTime(mention.ts, t, i18n.language)}</span>
                <Tooltip placement="left" content={t('common.markRead')}>
                  <button
                    type="button"
                    className={css.markReadButton}
                    aria-label={t('common.markRead')}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleMarkRead(mention.roomId);
                    }}
                  >
                    <EnvelopeSimpleOpenIcon size={14} />
                  </button>
                </Tooltip>
              </span>
            </div>
          ))
        )}
      </div>
    </>
  );
}

export function useInboxBadge() {
  const { total, mention } = useInboxCounts();
  return { show: total > 0, mention, count: total };
}

export function Inbox() {
  const { t } = useTranslation();
  const anchorRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useAtom(inboxOpenAtom);
  const badge = useInboxBadge();

  return (
    <>
      <div ref={anchorRef} className={css.anchor}>
        <Tooltip placement="bottom" content={t('inbox.title')}>
          <button
            type="button"
            className={open ? css.inboxButtonActive : css.inboxButton}
            style={{ color: !open && badge.show ? vars.color.textPrimary : undefined }}
            aria-label={t('inbox.title')}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <TrayIcon size={18} weight={open ? 'fill' : 'regular'} />
            {badge.show && (
              <span className={badge.mention ? css.countBadgeMention : css.countBadge}>
                {countLabel(badge.count)}
              </span>
            )}
          </button>
        </Tooltip>
      </div>

      <Popover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        placement="bottom-end"
        shiftCrossAxis
        role="dialog"
        labelledBy="inbox-title"
        className={css.panel}
      >
        <InboxContent />
      </Popover>
    </>
  );
}

export function MobileInboxPage() {
  return (
    <section className={css.mobilePage}>
      <InboxContent mobile />
    </section>
  );
}
