import type { RoomSummary, SpaceNode, MudrixClient } from '@mudrix/core';
import { markRoomsAsRead } from './markAsRead';
import {
  EnvelopeSimpleOpenIcon,
  StackIcon,
  PushPinIcon,
  UserPlusIcon,
  GearIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  ChatCircleIcon,
  LinkSimpleIcon,
  FolderSimplePlusIcon,
  IdentificationBadgeIcon,
  SortAscendingIcon,
} from '@phosphor-icons/react';
import type { TFunction } from 'i18next';
import type { NavigateFunction } from 'react-router-dom';
import type { SpaceEntry } from '@/app/features/room';
import type { ContextMenuItem } from '@/app/features/contextMenu/contextMenuAtom';
import { ROOM_SORT_MODES, type RoomSortMode } from '@/app/features/room/roomSort';
import { descendantsOf, isInAnySpace } from '@/app/data';
import { makeRoomPermalink } from '@/util/matrix';
import { roomCanMarkRead } from '@/util/mentions';
import { SignOutIcon } from '@/app/components/icons/directional';

function unreadRoomIds(rooms: RoomSummary[], roomIds: string[]): string[] {
  const ids = new Set(roomIds);
  return rooms
    .filter((room) => ids.has(room.id) && !room.isInvite && roomCanMarkRead(room))
    .map((room) => room.id);
}

function hasJoinedUnreadRooms(rooms: RoomSummary[], roomIds: string[]): boolean {
  return unreadRoomIds(rooms, roomIds).length > 0;
}

function spaceHasJoinedUnread(rooms: RoomSummary[], graph: SpaceNode[], spaceId: string): boolean {
  return hasJoinedUnreadRooms(rooms, spaceRoomIds(rooms, graph, spaceId));
}

function spaceRoomIds(rooms: RoomSummary[], graph: SpaceNode[], spaceId: string): string[] {
  const below = descendantsOf(graph, spaceId);
  return rooms.filter((room) => below.has(room.id) && !room.isInvite).map((room) => room.id);
}

const SORT_LABELS: Record<RoomSortMode, string> = {
  recent: 'roomList.sortRecent',
  newest: 'roomList.sortNewest',
  oldest: 'roomList.sortOldest',
  categorised: 'roomList.sortCategorised',
};

/** The room list's sort modes as a submenu; shared with the mobile apps */
function sortMenu(
  t: TFunction,
  current: RoomSortMode,
  onSet: (mode: RoomSortMode) => void
): ContextMenuItem {
  return {
    label: t('roomList.sort'),
    icon: <SortAscendingIcon size={14} />,
    onClick: () => {},
    submenu: ROOM_SORT_MODES.map((mode) => ({
      label: t(SORT_LABELS[mode]),
      checked: mode === current,
      onClick: () => {
        if (mode !== current) onSet(mode);
      },
    })),
  };
}

function searchDmsItem(t: TFunction, onClick: () => void): ContextMenuItem {
  return { label: t('common.search'), icon: <MagnifyingGlassIcon size={14} />, onClick };
}

export interface ViewMenuDeps {
  t: TFunction;
  client: MudrixClient | null;
  rooms: RoomSummary[];
  graph: SpaceNode[];
  sendReadReceipts: boolean;
  onNewDm?: () => void;
  /** Shows the search and filter bar for the direct chats */
  onSearchDms?: () => void;
  onCreateRoom?: () => void;
  onCreateSection?: () => void;
  sortMode?: RoomSortMode;
  onSetSortMode?: (mode: RoomSortMode) => void;
  /** Home lists the direct chats too */
  includeDms?: boolean;
}

export function buildHomeMenu(deps: ViewMenuDeps): ContextMenuItem[] {
  const { t, client, rooms, graph, sendReadReceipts, onCreateRoom, onCreateSection } = deps;
  const homeIds = deps.includeDms
    ? [...getHomeRoomIds(rooms, graph), ...getDmRoomIds(rooms)]
    : getHomeRoomIds(rooms, graph);
  const items: ContextMenuItem[] = [];
  items.push({
    label: t('common.markRead'),
    icon: <EnvelopeSimpleOpenIcon size={14} />,
    disabled: !hasJoinedUnreadRooms(rooms, homeIds),
    onClick: () => markRoomsAsRead(client, sendReadReceipts, unreadRoomIds(rooms, homeIds)),
  });
  if (deps.includeDms && deps.onSearchDms) items.push(searchDmsItem(t, deps.onSearchDms));
  if (deps.sortMode && deps.onSetSortMode) {
    items.push(sortMenu(t, deps.sortMode, deps.onSetSortMode));
  }
  if (onCreateRoom) {
    items.push({ divider: true, label: '', onClick: () => {} });
    items.push({
      label: t('room.create.title'),
      icon: <PlusIcon size={14} />,
      onClick: onCreateRoom,
    });
  }
  if (deps.includeDms && deps.onNewDm) {
    items.push({
      label: t('room.dm.newDm'),
      icon: <ChatCircleIcon size={14} />,
      onClick: deps.onNewDm,
    });
  }
  if (onCreateSection) {
    items.push({
      label: t('room.sections.new'),
      icon: <FolderSimplePlusIcon size={14} />,
      onClick: onCreateSection,
    });
  }
  return items;
}

export function buildDmsMenu(deps: ViewMenuDeps): ContextMenuItem[] {
  const { t, client, rooms, sendReadReceipts, onNewDm } = deps;
  const dmIds = getDmRoomIds(rooms);
  const items: ContextMenuItem[] = [];
  items.push({
    label: t('common.markRead'),
    icon: <EnvelopeSimpleOpenIcon size={14} />,
    disabled: !hasJoinedUnreadRooms(rooms, dmIds),
    onClick: () => markRoomsAsRead(client, sendReadReceipts, unreadRoomIds(rooms, dmIds)),
  });
  if (deps.onSearchDms) items.push(searchDmsItem(t, deps.onSearchDms));
  if (onNewDm) {
    items.push({ divider: true, label: '', onClick: () => {} });
    items.push({
      label: t('room.dm.newDm'),
      icon: <ChatCircleIcon size={14} />,
      onClick: onNewDm,
    });
  }
  return items;
}

export interface SpaceMenuDeps {
  t: TFunction;
  navigate: NavigateFunction;
  rooms: RoomSummary[];
  graph: SpaceNode[];
  roomActions: {
    client: MudrixClient | null;
    inviteToRoom: (state: { roomId: string; name: string; isSpace: boolean }) => void;
    leaveSpace: (roomId: string, name: string) => void;
  };
  toast: {
    info: (msg: string) => void;
    error: (msg: string) => void;
    success: (msg: string) => void;
  };
  pinnedSubSpaces: Set<string>;
  setPinnedSubSpacesArr: (fn: (prev: string[]) => string[]) => void;
  setSpaceSettings: (roomId: string) => void;
  markSpaceAsRead: (spaceId: string) => void;
  onCreateSection?: () => void;
  /** Modern list style: makes a category (a sub-space) in this space */
  onCreateCategory?: () => void;
  /** Asks for the user's nickname in this space */
  setNickname?: (spaceId: string, spaceName: string) => void;
  sortMode?: RoomSortMode;
  onSetSortMode?: (mode: RoomSortMode) => void;
}

export function buildSpaceMenu(space: SpaceEntry, deps: SpaceMenuDeps): ContextMenuItem[] {
  const {
    t,
    navigate,
    rooms,
    graph,
    roomActions,
    pinnedSubSpaces,
    setPinnedSubSpacesArr,
    setSpaceSettings,
    markSpaceAsRead,
  } = deps;

  const items: ContextMenuItem[] = [];
  items.push({
    label: t('common.markRead'),
    icon: <EnvelopeSimpleOpenIcon size={14} />,
    disabled: !spaceHasJoinedUnread(rooms, graph, space.roomId),
    onClick: () => markSpaceAsRead(space.roomId),
  });
  if (deps.sortMode && deps.onSetSortMode) {
    items.push(sortMenu(t, deps.sortMode, deps.onSetSortMode));
  }
  items.push({ divider: true, label: '', onClick: () => {} });
  items.push({
    label: t('space.overview'),
    icon: <StackIcon size={14} />,
    onClick: () =>
      navigate(`/space/${encodeURIComponent(space.roomId)}`, {
        state: { sidebarView: 'space', currentSpaceId: space.roomId },
      }),
  });
  if (deps.onCreateSection) {
    items.push({
      label: t('room.sections.new'),
      icon: <FolderSimplePlusIcon size={14} />,
      onClick: deps.onCreateSection,
    });
  }
  if (deps.onCreateCategory) {
    items.push({
      label: t('room.createCategory'),
      icon: <StackIcon size={14} />,
      onClick: deps.onCreateCategory,
    });
  }
  if (pinnedSubSpaces.has(space.roomId)) {
    items.push({
      label: t('space.unpinFromSidebar'),
      icon: <PushPinIcon size={14} weight="fill" />,
      onClick: () => setPinnedSubSpacesArr((prev) => prev.filter((id) => id !== space.roomId)),
    });
    items.push({ divider: true, label: '', onClick: () => {} });
  }
  items.push(
    {
      label: t('common.invite'),
      icon: <UserPlusIcon size={14} />,
      onClick: () =>
        roomActions.inviteToRoom({ roomId: space.roomId, name: space.name, isSpace: true }),
    },
    {
      label: t('common.copyLink'),
      icon: <LinkSimpleIcon size={14} />,
      onClick: () => {
        navigator.clipboard.writeText(makeRoomPermalink({ id: space.roomId })).catch(() => {});
      },
    },
    ...(deps.setNickname
      ? [
          {
            label: t('room.space.nickname.menu'),
            icon: <IdentificationBadgeIcon size={14} />,
            onClick: () => deps.setNickname?.(space.roomId, space.name),
          },
        ]
      : []),
    {
      label: t('common.settings'),
      icon: <GearIcon size={14} />,
      onClick: () => setSpaceSettings(space.roomId),
    },
    {
      divider: true,
      label: '',
      onClick: () => {},
    },
    {
      label: t('space.leave'),
      icon: <SignOutIcon size={14} />,
      danger: true,
      onClick: () => roomActions.leaveSpace(space.roomId, space.name),
    }
  );
  return items;
}

export function markSpaceAsRead(
  client: MudrixClient | null,
  sendReadReceipts: boolean,
  spaceId: string,
  rooms: RoomSummary[],
  graph: SpaceNode[]
): void {
  markRoomsAsRead(
    client,
    sendReadReceipts,
    unreadRoomIds(rooms, spaceRoomIds(rooms, graph, spaceId))
  );
}

export function getHomeRoomIds(rooms: RoomSummary[], graph: SpaceNode[]): string[] {
  return rooms
    .filter(
      (room) =>
        !room.isInvite && !room.isDirect && !room.isTombstoned && !isInAnySpace(graph, room.id)
    )
    .map((r) => r.id);
}

export function getDmRoomIds(rooms: RoomSummary[]): string[] {
  return rooms
    .filter((room) => !room.isInvite && room.isDirect && !room.isTombstoned)
    .map((r) => r.id);
}
