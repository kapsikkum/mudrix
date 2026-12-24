import { memo, useCallback, useMemo } from 'react';
import { useAtom, useAtomValue, useStore } from 'jotai';
import { selectAtom } from 'jotai/utils';
import { useTranslation } from 'react-i18next';
import {
  GearIcon,
  UserPlusIcon,
  EnvelopeSimpleOpenIcon,
  ChatTextIcon,
  BellIcon,
  BellSimpleIcon,
  BellRingingIcon,
  BellSlashIcon,
  LinkSimpleIcon,
  StarIcon,
  FolderSimpleIcon,
  FolderSimplePlusIcon,
  FolderSimpleMinusIcon,
  EnvelopeSimpleIcon,
  ArrowLineDownIcon,
  SpeakerHighIcon,
  HashStraightIcon,
  StackIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  ArchiveIcon,
} from '@phosphor-icons/react';
import {
  roomSettingsRoomIdAtom,
  favouriteRoomsAtom,
  lowPriorityRoomsAtom,
  currentSpaceIdAtom,
  sidebarViewAtom,
  presenceMapAtom,
  presenceVisibleAtom,
} from '@/app/store/atoms';
import { useInViewOnce, useListCosmetics } from '@/app/features/profile/ListCosmetics';
import { effectiveDotPresence } from '@/util/profileCosmetics';
import { HOME_SPACE, getRoomSectionTag } from '@/app/features/room/roomSections';
import { usePrompt } from '@/app/hooks/usePrompt';
import type { ContextMenuItem } from '@/app/features/contextMenu/contextMenuAtom';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { markRoomAsRead } from './markAsRead';
import {
  sendReadReceiptsAtom,
  showLastMessageAtom,
  showRoomAvatarsAtom,
} from '@/app/store/atoms/settings';
import { lastMessagePreview } from '@/util/lastMessage';
import { activeRoomListStyleAtom } from '@/app/features/space/spaceListStyle';
import { useToast } from '@/app/hooks/useToast';
import { useContextMenu } from '@/app/hooks/useContextMenu';
import { useRoomActions } from './hooks/useRoomActions';
import { useRoomNotifLevel } from '@/app/hooks/useRoomNotifLevel';
import type { NotifLevel } from '@/app/hooks/useNotifications';
import { ChatListItem } from './ChatListItem';
import { getErrorMessage } from '@/util/error';
import { makeRoomPermalink } from '@/util/matrix';
import { useCanSendState } from '@/app/hooks/useCanSendState';
import {
  VOICE_CHANNEL_STATE_TYPE,
  setVoiceChannel,
  useVoiceChannelFlag,
} from '@/app/features/room/voiceChannel';
import { roomSectionsAtom, roomTagNamesAtom, useRoom } from '@/app/data';
import type { RoomEntry } from '@/app/features/room/useRooms';
import type { DmEntry } from '@/app/hooks/useDms';
import { SignOutIcon } from '@/app/components/icons/directional';

function notifMenuItems(
  level: NotifLevel,
  setLevel: (level: NotifLevel) => void,
  t: (key: string) => string
) {
  const options: { value: NotifLevel; label: string; icon: React.ReactNode }[] = [
    { value: 'default', label: t('room.notifications.default'), icon: <BellIcon size={14} /> },
    { value: 'all', label: t('room.notifications.all'), icon: <BellRingingIcon size={14} /> },
    {
      value: 'mentions',
      label: t('room.notifications.mentions'),
      icon: <BellSimpleIcon size={14} />,
    },
    { value: 'mute', label: t('room.notifications.mute'), icon: <BellSlashIcon size={14} /> },
  ];
  return options.map((opt) => ({
    label: opt.label,
    icon: opt.icon,
    checked: level === opt.value,
    onClick: () => setLevel(opt.value),
  }));
}

function notifMenuItem(
  level: NotifLevel,
  setLevel: (level: NotifLevel) => void,
  t: (key: string) => string
) {
  return {
    label: t('room.notifications.title'),
    icon: <BellIcon size={14} />,
    submenu: notifMenuItems(level, setLevel, t),
    onClick: () => {},
  };
}

/** The favourite, low priority and section items of a room's menu (rooms, and direct chats in Home) */
function useOrganizeMenu(roomId: string) {
  const { t } = useTranslation();
  const toast = useToast();
  const favourite = useAtomValue(favouriteRoomsAtom).has(roomId);
  const lowPriority = useAtomValue(lowPriorityRoomsAtom).has(roomId);
  const sidebarView = useAtomValue(sidebarViewAtom);
  const currentSpaceId = useAtomValue(currentSpaceIdAtom);
  const prompt = usePrompt();
  const store = useStore();
  const client = getMatrixClientOrNull();

  const favouriteItem = useCallback(
    (): ContextMenuItem => ({
      label: favourite ? t('room.removeFavourite') : t('room.addFavourite'),
      icon: <StarIcon size={14} weight={favourite ? 'fill' : 'regular'} />,
      onClick: async () => {
        if (!client) return;
        try {
          if (!favourite) await client.setRoomSection(roomId, null);
          await client.setFavourite(roomId, !favourite);
        } catch (err) {
          toast.error(t('room.toggleFavouriteFailed', { error: getErrorMessage(err) }));
        }
      },
    }),
    [client, roomId, favourite, toast, t]
  );

  const lowPriorityItem = useCallback(
    (): ContextMenuItem => ({
      label: lowPriority ? t('room.removeLowPriority') : t('room.addLowPriority'),
      icon: <ArrowLineDownIcon size={14} weight={lowPriority ? 'fill' : 'regular'} />,
      onClick: async () => {
        if (!client) return;
        try {
          await client.setLowPriority(roomId, !lowPriority);
        } catch (err) {
          toast.error(t('room.toggleLowPriorityFailed', { error: getErrorMessage(err) }));
        }
      },
    }),
    [client, roomId, lowPriority, toast, t]
  );

  const sectionItem = useCallback((): ContextMenuItem => {
    const sections = store.get(roomSectionsAtom);
    const current = getRoomSectionTag(store.get(roomTagNamesAtom).get(roomId), sections);
    const fail = (err: unknown) =>
      toast.error(t('room.sections.failed', { error: getErrorMessage(err) }));
    const move = (tag: string | null) => {
      if (!client) return;
      // A section is a place in the normal list, so the room leaves low priority for it
      const leaveLow = lowPriority ? client.setLowPriority(roomId, false) : Promise.resolve();
      leaveLow.then(() => client.setRoomSection(roomId, tag)).catch(fail);
    };
    const context = sidebarView === 'space' && currentSpaceId ? currentSpaceId : HOME_SPACE;
    return {
      label: t('room.sections.moveTo'),
      icon: <FolderSimpleIcon size={14} />,
      onClick: () => {},
      submenu: [
        ...sections.map((sec) => ({
          label: sec.name,
          checked: sec.tag === current,
          onClick: () => move(sec.tag === current ? null : sec.tag),
        })),
        ...(sections.length > 0 ? [{ divider: true, label: '', onClick: () => {} }] : []),
        {
          label: t('room.sections.new'),
          icon: <FolderSimplePlusIcon size={14} />,
          onClick: async () => {
            const name = (await prompt({ title: t('room.sections.newTitle') }))?.trim();
            if (!name || !client) return;
            client
              .createRoomSection(name, context)
              .then((tag) => client.setRoomSection(roomId, tag))
              .catch(fail);
          },
        },
        ...(current
          ? [
              {
                label: t('room.sections.remove'),
                icon: <FolderSimpleMinusIcon size={14} />,
                onClick: () => move(null),
              },
            ]
          : []),
      ],
    };
  }, [client, store, roomId, lowPriority, sidebarView, currentSpaceId, prompt, toast, t]);

  return { favouriteItem, lowPriorityItem, sectionItem };
}

interface RoomListItemProps {
  entry: RoomEntry;
  isActive: boolean;
  hasActiveCall?: boolean;
  isInCall?: boolean;
  voiceMembers?: string[];
  /** People in the voice channel can be dragged to another channel */
  canMoveVoiceUsers?: boolean;
  /** Modern lists: where the room sits among its category's rooms, and the other categories it can go to */
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onMove?: (roomId: string, direction: -1 | 1) => void;
  categoryTargets?: { id: string; name: string }[];
  onMoveToCategory?: (roomId: string, targetSpaceId: string) => void;
  compactVoice?: boolean;
  onSelect: (roomId: string) => void;
  onOpenChat: (roomId: string) => void;
  onOpenChatOnly?: (roomId: string) => void;
}

export const RoomListItem = memo(function RoomListItem({
  entry,
  isActive,
  hasActiveCall,
  isInCall,
  voiceMembers,
  canMoveVoiceUsers,
  canMoveUp,
  canMoveDown,
  onMove,
  categoryTargets,
  onMoveToCategory,
  compactVoice,
  onSelect,
  onOpenChat,
  onOpenChatOnly,
}: RoomListItemProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { openContextMenu } = useContextMenu();
  const roomActions = useRoomActions();
  const [, setRoomSettings] = useAtom(roomSettingsRoomIdAtom);
  const sendReadReceipts = useAtomValue(sendReadReceiptsAtom);
  const showLastMessage = useAtomValue(showLastMessageAtom);
  // Modern lists are plain channel rows
  const avatarsOn = useAtomValue(showRoomAvatarsAtom);
  const modernStyle = useAtomValue(activeRoomListStyleAtom) === 'modern';
  const showRoomAvatars = avatarsOn && !modernStyle;
  const { level, setLevel } = useRoomNotifLevel(entry.roomId);
  // Modern spaces can turn a text room into a voice channel (and back); real voice rooms are fixed.
  // Only Modern lists look up whether the person may.
  const modernMenu = useAtomValue(activeRoomListStyleAtom) === 'modern';
  const isFlaggedVoice = useVoiceChannelFlag(entry.roomId);
  const canFlagVoice = useCanSendState(modernMenu ? entry.roomId : null)(VOICE_CHANNEL_STATE_TYPE);
  const offerVoiceFlag = modernMenu && canFlagVoice && !entry.room.isVoice;
  const client = getMatrixClientOrNull();
  const room = useRoom(entry.roomId);
  const { favouriteItem, lowPriorityItem, sectionItem } = useOrganizeMenu(entry.roomId);

  const handleClick = useCallback(() => {
    onSelect(entry.roomId);
  }, [onSelect, entry.roomId]);

  const handleDoubleClick = useCallback(() => {
    onOpenChat(entry.roomId);
  }, [onOpenChat, entry.roomId]);

  const handleMarkAsRead = useCallback(() => {
    if (!client) return;
    void markRoomAsRead(client, entry.roomId, sendReadReceipts);
  }, [client, entry.roomId, sendReadReceipts]);

  const handleMarkAsUnread = useCallback(() => {
    if (!client) return;
    client
      .setMarkedUnread(entry.roomId, true)
      .catch((err) => toast.error(t('room.markUnreadFailed', { error: getErrorMessage(err) })));
  }, [client, entry.roomId, toast, t]);

  const handleToggleArchive = useCallback(() => {
    if (!client) return;
    const archived = entry.room.isArchived;
    client.setArchived(entry.roomId, !archived).catch((err) =>
      toast.error(
        t(archived ? 'room.unarchiveFailed' : 'room.archiveFailed', {
          error: getErrorMessage(err),
        })
      )
    );
  }, [client, entry.roomId, entry.room.isArchived, toast, t]);

  const handleToggleVoiceChannel = useCallback(() => {
    if (!client) return;
    setVoiceChannel(client, entry.roomId, !isFlaggedVoice).catch((err) =>
      toast.error(t('room.voiceChannelFailed', { error: getErrorMessage(err) }))
    );
  }, [client, entry.roomId, isFlaggedVoice, toast, t]);

  const handleCopyLink = useCallback(() => {
    if (!room) return;
    navigator.clipboard.writeText(makeRoomPermalink(room)).catch(() => {});
  }, [room]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      openContextMenu(e, [
        ...(offerVoiceFlag
          ? [
              {
                label: isFlaggedVoice ? t('room.makeTextChannel') : t('room.makeVoiceChannel'),
                icon: isFlaggedVoice ? (
                  <HashStraightIcon size={14} />
                ) : (
                  <SpeakerHighIcon size={14} />
                ),
                onClick: handleToggleVoiceChannel,
              },
            ]
          : []),
        ...(onMoveToCategory && categoryTargets
          ? categoryTargets.map((target) => ({
              label: t('room.moveToCategory', { name: target.name }),
              icon: <StackIcon size={14} />,
              onClick: () => onMoveToCategory(entry.roomId, target.id),
            }))
          : []),
        ...(onMove
          ? [
              {
                label: t('room.moveUp'),
                icon: <ArrowUpIcon size={14} />,
                disabled: !canMoveUp,
                onClick: () => onMove(entry.roomId, -1),
              },
              {
                label: t('room.moveDown'),
                icon: <ArrowDownIcon size={14} />,
                disabled: !canMoveDown,
                onClick: () => onMove(entry.roomId, 1),
              },
            ]
          : []),
        ...(entry.hasVoiceRoom
          ? [
              {
                label: t('room.openChat'),
                icon: <ChatTextIcon size={14} />,
                onClick: () => onOpenChatOnly?.(entry.roomId),
              },
            ]
          : []),
        {
          label: t('common.markRead'),
          icon: <EnvelopeSimpleOpenIcon size={14} />,
          disabled: entry.unreadCount === 0 && !entry.hasNotif && entry.room.unreadMessages === 0,
          onClick: handleMarkAsRead,
        },
        {
          label: t('room.markUnread'),
          icon: <EnvelopeSimpleIcon size={14} />,
          disabled: entry.unreadCount > 0 || entry.hasNotif || entry.room.unreadMessages > 0,
          onClick: handleMarkAsUnread,
        },
        {
          divider: true,
          label: '',
          onClick: () => {},
        },
        favouriteItem(),
        lowPriorityItem(),
        sectionItem(),
        {
          divider: true,
          label: '',
          onClick: () => {},
        },
        {
          label: t('common.invite'),
          icon: <UserPlusIcon size={14} />,
          onClick: () =>
            roomActions.inviteToRoom({ roomId: entry.roomId, name: entry.name, isSpace: false }),
        },
        {
          label: t('common.copyLink'),
          icon: <LinkSimpleIcon size={14} />,
          onClick: handleCopyLink,
        },
        {
          label: t('common.settings'),
          icon: <GearIcon size={14} />,
          onClick: () => setRoomSettings(entry.roomId),
        },
        {
          divider: true,
          label: '',
          onClick: () => {},
        },
        notifMenuItem(level, setLevel, t),
        {
          divider: true,
          label: '',
          onClick: () => {},
        },
        {
          label: entry.room.isArchived ? t('room.unarchive') : t('room.archive'),
          icon: <ArchiveIcon size={14} />,
          onClick: handleToggleArchive,
        },
        {
          label: t('room.leaveRoom'),
          icon: <SignOutIcon size={14} />,
          danger: true,
          onClick: () => roomActions.leaveRoom(entry.roomId, entry.name),
        },
      ]);
    },
    [
      openContextMenu,
      roomActions,
      setRoomSettings,
      entry.roomId,
      entry.room.isArchived,
      entry.name,
      handleMarkAsRead,
      handleCopyLink,
      favouriteItem,
      lowPriorityItem,
      sectionItem,
      canMoveUp,
      canMoveDown,
      onMove,
      categoryTargets,
      onMoveToCategory,
      handleMarkAsUnread,
      handleToggleArchive,
      handleToggleVoiceChannel,
      offerVoiceFlag,
      isFlaggedVoice,
      onOpenChatOnly,
      entry.hasVoiceRoom,
      entry.unreadCount,
      entry.hasNotif,
      entry.room.unreadMessages,
      t,
      level,
      setLevel,
    ]
  );

  return (
    <ChatListItem
      name={entry.name}
      formerName={entry.room.isEmpty}
      roomId={entry.roomId}
      avatarMxc={entry.avatarMxc}
      isActive={isActive}
      unread={entry.unreadCount}
      hasNotif={entry.hasNotif}
      hasActivity={entry.room.unreadMessages > 0}
      hasVoiceRoom={entry.hasVoiceRoom}
      hasActiveCall={hasActiveCall}
      isInCall={isInCall}
      voiceMembers={voiceMembers}
      canMoveVoiceUsers={canMoveVoiceUsers}
      compactVoice={compactVoice}
      isMuted={level === 'mute'}
      showTypeBadge={true}
      hideAvatar={!showRoomAvatars}
      preview={showLastMessage && !entry.hasVoiceRoom ? lastMessagePreview(entry.room, t) : null}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      onContextMenu={handleContextMenu}
      onMenuClick={handleContextMenu}
    />
  );
});

interface DmListItemProps {
  entry: DmEntry;
  isActive: boolean;
  hasActiveCall?: boolean;
  isInCall?: boolean;
  /** Listed in Home: offer favourite, low priority and sections like a room */
  organize?: boolean;
  onSelect: (roomId: string, isDm: boolean) => void;
}

export const DmListItem = memo(function DmListItem({
  entry,
  isActive,
  hasActiveCall,
  isInCall,
  organize,
  onSelect,
}: DmListItemProps) {
  const { t } = useTranslation();
  const toast = useToast();
  const { openContextMenu } = useContextMenu();
  const roomActions = useRoomActions();
  const { level, setLevel } = useRoomNotifLevel(entry.roomId);
  const client = getMatrixClientOrNull();
  const sendReadReceipts = useAtomValue(sendReadReceiptsAtom);
  const showLastMessage = useAtomValue(showLastMessageAtom);
  const [, setRoomSettings] = useAtom(roomSettingsRoomIdAtom);
  const { favouriteItem, lowPriorityItem, sectionItem } = useOrganizeMenu(entry.roomId);

  // DM rows only: the partner's decoration, custom status and presence. The profile request
  // waits until the row has been on screen once; the query is shared and cached per user.
  const showPresence = useAtomValue(presenceVisibleAtom);
  const partnerPresenceAtom = useMemo(
    () => selectAtom(presenceMapAtom, (m) => m[entry.partnerId]),
    [entry.partnerId]
  );
  const partnerPresence = useAtomValue(partnerPresenceAtom);
  const [observeRow, rowSeen] = useInViewOnce<HTMLDivElement>();
  const { decoration, nameplate, status } = useListCosmetics(client, entry.partnerId, rowSeen);
  const dotPresence = showPresence
    ? effectiveDotPresence(partnerPresence, status?.mode)
    : undefined;

  const handleClick = useCallback(() => {
    onSelect(entry.roomId, true);
  }, [onSelect, entry.roomId]);

  const handleMarkAsRead = useCallback(() => {
    if (!client) return;
    void markRoomAsRead(client, entry.roomId, sendReadReceipts);
  }, [client, entry.roomId, sendReadReceipts]);

  const handleMarkAsUnread = useCallback(() => {
    if (!client) return;
    client
      .setMarkedUnread(entry.roomId, true)
      .catch((err) => toast.error(t('room.markUnreadFailed', { error: getErrorMessage(err) })));
  }, [client, entry.roomId, toast, t]);

  const handleToggleArchive = useCallback(() => {
    if (!client) return;
    const archived = entry.room.isArchived;
    client.setArchived(entry.roomId, !archived).catch((err) =>
      toast.error(
        t(archived ? 'room.unarchiveFailed' : 'room.archiveFailed', {
          error: getErrorMessage(err),
        })
      )
    );
  }, [client, entry.roomId, entry.room.isArchived, toast, t]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent) => {
      openContextMenu(e, [
        {
          label: t('common.markRead'),
          icon: <EnvelopeSimpleOpenIcon size={14} />,
          disabled: entry.unreadCount === 0 && !entry.hasNotif && entry.room.unreadMessages === 0,
          onClick: handleMarkAsRead,
        },
        {
          label: t('room.markUnread'),
          icon: <EnvelopeSimpleIcon size={14} />,
          disabled: entry.unreadCount > 0 || entry.hasNotif || entry.room.unreadMessages > 0,
          onClick: handleMarkAsUnread,
        },
        {
          divider: true,
          label: '',
          onClick: () => {},
        },
        ...(organize
          ? [
              favouriteItem(),
              lowPriorityItem(),
              sectionItem(),
              { divider: true, label: '', onClick: () => {} },
            ]
          : []),
        {
          label: t('common.settings'),
          icon: <GearIcon size={14} />,
          onClick: () => setRoomSettings(entry.roomId),
        },
        {
          divider: true,
          label: '',
          onClick: () => {},
        },
        notifMenuItem(level, setLevel, t),
        {
          divider: true,
          label: '',
          onClick: () => {},
        },
        {
          label: entry.room.isArchived ? t('room.unarchive') : t('room.archive'),
          icon: <ArchiveIcon size={14} />,
          onClick: handleToggleArchive,
        },
        {
          label: t('room.dm.leaveDm'),
          icon: <SignOutIcon size={14} />,
          danger: true,
          onClick: () => roomActions.leaveRoom(entry.roomId, entry.partnerName),
        },
      ]);
    },
    [
      openContextMenu,
      roomActions,
      setRoomSettings,
      entry.roomId,
      entry.room.isArchived,
      entry.partnerName,
      entry.unreadCount,
      entry.hasNotif,
      entry.room.unreadMessages,
      handleMarkAsRead,
      handleMarkAsUnread,
      handleToggleArchive,
      organize,
      favouriteItem,
      lowPriorityItem,
      sectionItem,
      t,
      level,
      setLevel,
    ]
  );

  return (
    <ChatListItem
      name={entry.partnerName}
      formerName={entry.room.isEmpty}
      roomId={entry.roomId}
      avatarMxc={entry.avatarMxc}
      avatarPlaceholder="logo"
      isActive={isActive}
      unread={entry.unreadCount}
      hasNotif={entry.hasNotif}
      hasActivity={entry.room.unreadMessages > 0}
      hasActiveCall={hasActiveCall}
      isInCall={isInCall}
      isMuted={level === 'mute'}
      decoration={decoration}
      nameplate={nameplate}
      preview={showLastMessage ? lastMessagePreview(entry.room, t) : null}
      fixedHeight
      presence={dotPresence}
      statusEmoji={status?.emoji}
      statusText={status?.text}
      rowRef={observeRow}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onMenuClick={handleContextMenu}
    />
  );
});
