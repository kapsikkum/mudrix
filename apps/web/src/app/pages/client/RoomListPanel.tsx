import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CaretDownIcon,
  DotsThreeVerticalIcon,
  FunnelIcon,
  HouseIcon,
  UsersIcon,
  MagnifyingGlassIcon,
  PencilSimpleIcon,
  PlusIcon,
  StackIcon,
  TrashIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useNavigate, useLocation } from 'react-router-dom';
import { useQueries } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Tooltip } from '@/app/components/Tooltip';
import { IconButton } from '@/app/components/Button';
import {
  currentRoomIdAtom,
  currentSpaceIdAtom,
  sidebarViewAtom,
  createRoomOpenAtom,
  newDmOpenAtom,
  closedNavCategoriesAtom,
  pinnedSubSpacesAtom,
  spaceSettingsRoomIdAtom,
  mobileDrawerOpenAtom,
  favouriteRoomsAtom,
  lowPriorityRoomsAtom,
  openRoomChatAtom,
  createCategoryOpenAtom,
  roomListWidthAtom,
  ROOM_LIST_WIDTH_DEFAULT,
  ROOM_LIST_WIDTH_MIN,
  ROOM_LIST_WIDTH_MAX,
} from '@/app/store/atoms';
import { useToast } from '@/app/hooks/useToast';
import { anchorFromElement, useContextMenu } from '@/app/hooks/useContextMenu';
import { useContextMenuTrigger } from '@/app/hooks/useContextMenuTrigger';
import type { ContextMenuItem } from '@/app/features/contextMenu/contextMenuAtom';
import { useDms } from '@/app/hooks/useDms';
import { useRooms, useSpaces } from '@/app/features/room';
import { useSpaceHierarchy } from '@/app/features/room/useSpaceHierarchy';
import type { RoomEntry } from '@/app/features/room/useRooms';
import type {
  HierarchyItem,
  HierarchyRoomItem,
  HierarchySpaceItem,
} from '@/app/features/room/useSpaceHierarchy';
import { CallBar } from '@/app/features/calls/CallBar';
import { VoiceJoinSheet } from '@/app/features/calls/VoiceJoinSheet';
import {
  callActionsAtom,
  callUiAtom,
  leavingCallRoomIdAtom,
  pendingCallRoomIdAtom,
} from '@/app/store/atoms/call';
import { computeParticipantsBlockHeight } from '@/app/features/voice/participantSize';
import { useTouchUi, useUiDensitySizes } from '@/app/hooks/useUiDensitySync';
import { Avatar } from '@/app/components/Avatar';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useRoomActions } from './hooks/useRoomActions';
import {
  mergeHomeAndDmsAtom,
  sendReadReceiptsAtom,
  showSpaceAvatarsAtom,
} from '@/app/store/atoms/settings';
import { buildSpaceMenu, markSpaceAsRead, buildHomeMenu, buildDmsMenu } from './spaceContextMenu';
import { RoomListItem, DmListItem } from './RoomListItem';
import {
  RoomRevealCoordinator,
  intendedSidebarContext,
  isRowFullyVisible,
  isRowRevealVisible,
  revealAlignFor,
  roomIdFromRoomPath,
  type RevealRow,
  type RevealSidebarView,
} from './roomReveal';
import { UserPanel } from './UserPanel';
import { isTextFieldTarget } from '@/app/features/keyboardShortcuts/keyEvents';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import { PanelResizer } from '@/app/components/PanelResizer/PanelResizer';
import * as css from './RoomListPanel.css';
import * as itemCss from './ChatListItem.css';
import {
  saveFavouriteOrder,
  saveHomeOrder,
  saveRoomSortMode,
  sortFavourites,
  applyPendingOrder,
  useFavouriteOrders,
  useRoomSortMode,
} from '@/app/features/room/roomOrder';
import {
  isTimeSorted,
  sortByMode,
  sortRunsByMode,
  type RoomSortMode,
} from '@/app/features/room/roomSort';
import {
  canSendState,
  childrenOf,
  queryKeys,
  roomsByIdAtom,
  useAllRooms,
  useRoomDetails,
  useRoomSections,
  useRoomSectionOrder,
  useRoomTagNames,
  useSpaceGraph,
} from '@/app/data';
import { getErrorMessage } from '@/util/error';
import {
  RoomReorderProvider,
  SortableHeaderRow,
  SortableRoomRow,
  type ReorderRow,
} from './RoomReorder';
import * as reorderCss from './RoomReorder.css';
import {
  HOME_SPACE,
  getRoomSectionTag,
  ROOMS_ANCHOR,
  PEOPLE_ANCHOR,
  type RoomSection,
} from '@/app/features/room/roomSections';
import { usePrompt } from '@/app/hooks/usePrompt';
import { useSpaceNicknamePrompt } from '@/app/hooks/useSpaceNicknames';
import { useConfirm } from '@/app/hooks/useConfirm';
import { isVoiceRoom } from '@/util/matrix';
import { NO_UNREAD, sumUnread, type UnreadState } from '@/util/mentions';
import { manageableAncestors, moveVoiceUser } from '@/app/features/voice/voiceMove';
import { activeRoomListStyleAtom, useSpaceListStyle } from '@/app/features/space/spaceListStyle';
import { useSpaceBanner } from '@/app/features/space/spaceBanner';
import { SpaceBannerView } from '@/app/features/space/SpaceBannerView';
import * as bannerCss from '@/app/features/space/SpaceBanner.css';
import { moveRoomToCategory, saveSpaceChildrenOrder } from '@/app/features/space/spaceOrder';
import { useRoomsWhereCanSendState } from '@/app/features/space/useStatePermissions';
import { SpaceUpgradeNotice } from '@/app/features/space/upgrade/SpaceUpgradeNotice';
import { useFlaggedVoiceChannels } from '@/app/features/room/voiceChannel';
import { arrangeModernItems, categoryParentsOf } from './modernRoomList';
import { collectSpaceItems, type SpaceTreeItem } from './spaceListFold';
import { splitArchived, splitArchivedHierarchy } from '@/app/features/room/archivedRooms';
import type { DmEntry } from '@/app/hooks/useDms';
import {
  friendList,
  incomingFriendRequests,
  useFriendsState,
} from '@/app/features/inbox/useFriends';
import { DM_FILTER_MODES, filterDms, isDmFilterActive, type DmFilterMode } from './dmFilter';

const LIST_OVERSCAN = 5;

const noop = () => {};

const HOME_FAVOURITES_CATEGORY = 'home-favourites';
const HOME_ROOMS_CATEGORY = 'home-rooms';
const HOME_LOW_PRIORITY_CATEGORY = 'home-lowpriority';
/** The direct chats in no section, when they are listed in Home */
const HOME_DMS_CATEGORY = 'home-dms';

/** Chip labels for the DM filter, reusing the translations those lists already carry. */
const DM_FILTER_LABEL_KEYS: Record<DmFilterMode, string> = {
  all: 'explore.filterAll',
  unread: 'whatsNew.unread',
  friends: 'friends.title',
  favourites: 'nav.favourites',
};

type HomeListItem =
  | {
      kind: 'header';
      itemKey: string;
      label: string;
      unread: UnreadState;
      showAdd: boolean;
    }
  | SectionListItem
  | { kind: 'archived'; count: number }
  | { kind: 'room'; entry: RoomEntry; compact?: boolean }
  | { kind: 'dm'; entry: DmEntry; compact?: boolean };

/** A room or, with direct chats listed in Home, a direct chat */
type HomeRow = { kind: 'room'; entry: RoomEntry } | { kind: 'dm'; entry: DmEntry };

type SpaceListItem = SpaceTreeItem | SectionListItem | { kind: 'archived'; count: number };

type DmListRow = { kind: 'archived'; count: number } | { kind: 'dm'; entry: DmEntry };

type SectionListItem = {
  kind: 'section';
  key: string;
  section: RoomSection;
  unread: UnreadState;
};

const SECTION_ROWS = 'section';

/** Pixels one level of sub-space nesting sets a row in */
const SPACE_INDENT_STEP = 12;

interface RoomListPanelProps {
  onVoiceJoin: (roomId: string) => void;
}

interface SubspaceCategoryHeaderProps {
  item: HierarchySpaceItem;
  isClosed: boolean;
  onToggle: (categoryKey: string) => void;
  onAdd: (e: React.MouseEvent, item: HierarchySpaceItem) => void;
  onMenu?: (e: React.MouseEvent) => void;
  client: ReturnType<typeof getMatrixClientOrNull>;
}

function SubspaceCategoryHeader({
  item,
  isClosed,
  onToggle,
  onAdd,
  onMenu,
  client,
  showAvatar,
}: SubspaceCategoryHeaderProps & { showAvatar: boolean }) {
  const { t } = useTranslation();
  const withAvatar = showAvatar && !item.isRoot;
  return (
    <div
      className={withAvatar ? css.spaceCategoryHeader : css.subspaceCategoryHeader}
      data-has-notif={item.unread.unread ? 'true' : undefined}
      onClick={() => onToggle(item.categoryKey)}
      onContextMenu={onMenu}
    >
      <button
        type="button"
        className={css.subspaceToggle}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(item.categoryKey);
        }}
        aria-expanded={!isClosed}
      >
        {withAvatar && (
          <span className={css.spaceAvatar}>
            <Avatar
              name={item.name}
              id={item.roomId}
              mxcUrl={item.avatarMxc}
              client={client ?? undefined}
              size="sm"
              square
            />
            <span className={itemCss.roomTypeBadge}>
              <StackIcon size={12} weight="bold" />
            </span>
          </span>
        )}
        <span className={css.subspaceName}>
          {item.isRoot ? t('nav.rooms') : <bdi>{item.name}</bdi>}
        </span>
        <CaretDownIcon
          size={10}
          weight="bold"
          className={[css.subspaceChevron, isClosed ? css.subspaceChevronClosed : '']
            .filter(Boolean)
            .join(' ')}
        />
        <span className={css.subspaceSpacer} />
        <UnreadDot unread={item.unread} />
      </button>
      <Tooltip content={t('room.create.title')}>
        <button
          type="button"
          aria-label={t('room.create.title')}
          className={css.subspaceAddButton}
          onClick={(e) => {
            e.stopPropagation();
            onAdd(e, item);
          }}
        >
          <PlusIcon size={12} weight="bold" />
        </button>
      </Tooltip>
      {onMenu && (
        <Tooltip content={t('room.sections.options')}>
          <button
            type="button"
            aria-label={t('room.sections.options')}
            className={css.subspaceAddButton}
            onClick={(e) => {
              e.stopPropagation();
              onMenu(e);
            }}
          >
            <DotsThreeVerticalIcon size={14} weight="bold" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** A section's unread: a red dot when someone mentioned the user, else an accent dot */
function UnreadDot({ unread }: { unread: UnreadState }) {
  if (!unread.unread) return null;
  return (
    <span className={unread.mentions > 0 ? css.subspaceUnreadDotMention : css.subspaceUnreadDot} />
  );
}

function HomeCategoryHeader({
  label,
  isClosed,
  onToggle,
  unread,
  showAdd,
  addLabel,
  onAdd,
  onMenu,
}: {
  label: string;
  isClosed: boolean;
  onToggle: () => void;
  unread?: UnreadState;
  showAdd?: boolean;
  /** What the add button says; "Create room" when absent */
  addLabel?: string;
  onAdd?: (e: React.MouseEvent) => void;
  onMenu?: (e: React.MouseEvent) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={css.subspaceCategoryHeader} onClick={onToggle} onContextMenu={onMenu}>
      <button
        type="button"
        className={css.subspaceToggle}
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        aria-expanded={!isClosed}
      >
        <span className={css.subspaceName}>{label}</span>
        <CaretDownIcon
          size={10}
          weight="bold"
          className={[css.subspaceChevron, isClosed ? css.subspaceChevronClosed : '']
            .filter(Boolean)
            .join(' ')}
        />
        <span className={css.subspaceSpacer} />
        {unread && <UnreadDot unread={unread} />}
      </button>
      {showAdd && onAdd && (
        <Tooltip content={addLabel ?? t('room.create.title')}>
          <button
            type="button"
            aria-label={addLabel ?? t('room.create.title')}
            className={css.subspaceAddButton}
            onClick={(e) => {
              e.stopPropagation();
              onAdd(e);
            }}
          >
            <PlusIcon size={12} weight="bold" />
          </button>
        </Tooltip>
      )}
      {onMenu && (
        <Tooltip content={t('room.sections.options')}>
          <button
            type="button"
            aria-label={t('room.sections.options')}
            className={css.subspaceAddButton}
            onClick={(e) => {
              e.stopPropagation();
              onMenu(e);
            }}
          >
            <DotsThreeVerticalIcon size={14} weight="bold" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}

export function RoomListPanel({ onVoiceJoin }: RoomListPanelProps) {
  const { t } = useTranslation();
  const {
    roomRow: roomItemHeight,
    categoryHeader: categoryHeaderHeight,
    dmRow: dmRowHeight,
  } = useUiDensitySizes();
  const touchUi = useTouchUi();
  const [currentRoomId, setCurrentRoomId] = useAtom(currentRoomIdAtom);
  const [currentSpaceId] = useAtom(currentSpaceIdAtom);
  const [sidebarView] = useAtom(sidebarViewAtom);
  const mergeHomeAndDms = useAtomValue(mergeHomeAndDmsAtom);
  const [, setCreateRoomOpen] = useAtom(createRoomOpenAtom);
  const [, setNewDmOpen] = useAtom(newDmOpenAtom);
  const callUi = useAtomValue(callUiAtom);
  const callActions = useAtomValue(callActionsAtom);
  const [closedNavCategoriesArr, setClosedNavCategoriesArr] = useAtom(closedNavCategoriesAtom);
  const favouriteRooms = useAtomValue(favouriteRoomsAtom);
  const lowPriorityRooms = useAtomValue(lowPriorityRoomsAtom);
  const navigate = useNavigate();
  const location = useLocation();
  const onFriendsPage = location.pathname === '/friends';
  const client = getMatrixClientOrNull();
  const toast = useToast();
  const { openContextMenu, openContextMenuAt } = useContextMenu();
  const roomActions = useRoomActions();
  const [pinnedSubSpacesArr, setPinnedSubSpacesArr] = useAtom(pinnedSubSpacesAtom);
  const pinnedSubSpaces = useMemo(() => new Set(pinnedSubSpacesArr), [pinnedSubSpacesArr]);
  const [, setSpaceSettings] = useAtom(spaceSettingsRoomIdAtom);
  const sendReadReceipts = useAtomValue(sendReadReceiptsAtom);
  const showSpaceAvatars = useAtomValue(showSpaceAvatarsAtom);
  const { spaces } = useSpaces();
  const setDrawerOpen = useSetAtom(mobileDrawerOpenAtom);
  const drawerOpen = useAtomValue(mobileDrawerOpenAtom);
  const isMobile = useMediaQuery('(max-width: 768px)');
  const sidebarOverlay = useMediaQuery(PANEL_OVERLAY_QUERY);
  const [roomListWidth, setRoomListWidth] = useAtom(roomListWidthAtom);
  // Phones: a tap on a voice room shows who is in it, and a second tap joins
  const [voicePreviewId, setVoicePreviewId] = useState<string | null>(null);

  const handleNewSectionRef = useRef<() => Promise<void>>(async () => {});
  // Recent, newest and oldest show Home as one list and can't be reordered by hand
  const sortMode = useRoomSortMode();
  const timeSorted = isTimeSorted(sortMode);
  const setSortMode = useCallback(
    (mode: RoomSortMode) => {
      if (!client) return;
      saveRoomSortMode(client, mode).catch((err) =>
        toast.error(t('common.saveFailed', { error: getErrorMessage(err) }))
      );
    },
    [client, toast, t]
  );
  const currentSpaceEntry = useMemo(
    () => spaces.find((s) => s.roomId === currentSpaceId) ?? null,
    [spaces, currentSpaceId]
  );

  const allRooms = useAllRooms();
  const spaceGraph = useSpaceGraph();
  const roomsById = useAtomValue(roomsByIdAtom);

  // With direct chats listed in Home there is no separate DMs list
  const isDmView = sidebarView === 'dms' && !mergeHomeAndDms;
  const isSpaceView = sidebarView === 'space' && !!currentSpaceId;
  // Modern: the space's own list style (Mudrix), shared by everyone in it
  const modernList = useSpaceListStyle(isSpaceView ? currentSpaceId : null) === 'modern';
  const setActiveListStyle = useSetAtom(activeRoomListStyleAtom);
  useEffect(() => {
    setActiveListStyle(modernList ? 'modern' : 'matrix');
  }, [modernList, setActiveListStyle]);
  const spaceBanner = useSpaceBanner(isSpaceView ? currentSpaceId : null);
  const setCreateCategoryOpen = useSetAtom(createCategoryOpenAtom);
  const ownSpaceIds = useMemo(
    () => (isSpaceView && currentSpaceId ? [currentSpaceId] : []),
    [isSpaceView, currentSpaceId]
  );
  const canOrderCurrentSpace = useRoomsWhereCanSendState(ownSpaceIds, 'm.space.child').size > 0;

  const setNickname = useSpaceNicknamePrompt(client);
  const handleMarkSpaceAsRead = useCallback(
    (spaceId: string) => {
      markSpaceAsRead(client, sendReadReceipts, spaceId, allRooms, spaceGraph);
    },
    [client, sendReadReceipts, allRooms, spaceGraph]
  );

  const onCreateRoom = useCallback(() => {
    setCreateRoomOpen({ open: true, spaceId: null, spaceName: null });
  }, [setCreateRoomOpen]);

  const onNewDm = useCallback(() => {
    setNewDmOpen(true);
  }, [setNewDmOpen]);

  const buildSpaceMenuItems = useCallback(() => {
    if (!currentSpaceEntry) return [];
    return buildSpaceMenu(currentSpaceEntry, {
      t,
      navigate,
      rooms: allRooms,
      graph: spaceGraph,
      roomActions,
      toast,
      pinnedSubSpaces,
      setPinnedSubSpacesArr,
      setSpaceSettings,
      markSpaceAsRead: handleMarkSpaceAsRead,
      setNickname,
      sortMode,
      onSetSortMode: setSortMode,
      onCreateSection: () => void handleNewSectionRef.current(),
      onCreateCategory:
        modernList && canOrderCurrentSpace && currentSpaceId
          ? () => setCreateCategoryOpen({ open: true, parentSpaceId: currentSpaceId })
          : undefined,
    });
  }, [
    setNickname,
    sortMode,
    setSortMode,
    modernList,
    canOrderCurrentSpace,
    currentSpaceId,
    setCreateCategoryOpen,
    currentSpaceEntry,
    t,
    navigate,
    allRooms,
    spaceGraph,
    roomActions,
    toast,
    pinnedSubSpaces,
    setPinnedSubSpacesArr,
    setSpaceSettings,
    handleMarkSpaceAsRead,
  ]);

  const [dmSearchOpen, setDmSearchOpen] = useState(false);
  const dmSearchRef = useRef<HTMLInputElement>(null);
  const viewMenuButtonRef = useRef<HTMLButtonElement>(null);
  const openDmSearch = useCallback(() => {
    setDmSearchOpen(true);
    // After the menu has closed and handed focus back to its button
    requestAnimationFrame(() => dmSearchRef.current?.focus());
  }, []);
  const buildHomeMenuItems = useCallback(
    () =>
      buildHomeMenu({
        t,
        client,
        rooms: allRooms,
        graph: spaceGraph,
        sendReadReceipts,
        onCreateRoom,
        sortMode,
        onSetSortMode: setSortMode,
        onCreateSection: timeSorted ? undefined : () => void handleNewSectionRef.current(),
        includeDms: mergeHomeAndDms,
        onNewDm,
        onSearchDms: openDmSearch,
      }),
    [
      t,
      client,
      allRooms,
      spaceGraph,
      sendReadReceipts,
      onCreateRoom,
      sortMode,
      setSortMode,
      timeSorted,
      mergeHomeAndDms,
      onNewDm,
      openDmSearch,
    ]
  );

  const buildDmsMenuItems = useCallback(
    () =>
      buildDmsMenu({
        t,
        client,
        rooms: allRooms,
        graph: spaceGraph,
        sendReadReceipts,
        onNewDm,
        onSearchDms: openDmSearch,
      }),
    [t, client, allRooms, spaceGraph, sendReadReceipts, onNewDm, openDmSearch]
  );

  const spaceMenuTrigger = useContextMenuTrigger(buildSpaceMenuItems);
  const homeMenuTrigger = useContextMenuTrigger(buildHomeMenuItems);
  const dmMenuTrigger = useContextMenuTrigger(buildDmsMenuItems);

  const handleSpaceMenu = useCallback(
    (e: React.MouseEvent) => {
      if (!currentSpaceEntry) return;
      openContextMenu(e, buildSpaceMenuItems());
    },
    [currentSpaceEntry, openContextMenu, buildSpaceMenuItems]
  );

  const handleSubspaceAdd = useCallback(
    (_e: React.MouseEvent, item: HierarchySpaceItem) => {
      setCreateRoomOpen({ open: true, spaceId: item.roomId, spaceName: item.name });
    },
    [setCreateRoomOpen]
  );

  const handleHomeAdd = useCallback(
    (_e: React.MouseEvent) => {
      setCreateRoomOpen({ open: true, spaceId: null, spaceName: null });
    },
    [setCreateRoomOpen]
  );

  const handleHomeMenu = useCallback(
    (e: React.MouseEvent) => {
      openContextMenu(e, buildHomeMenuItems());
    },
    [openContextMenu, buildHomeMenuItems]
  );

  const handleDmsMenu = useCallback(
    (e: React.MouseEvent) => {
      openContextMenu(e, buildDmsMenuItems());
    },
    [openContextMenu, buildDmsMenuItems]
  );

  const closedCategories = useMemo(() => new Set(closedNavCategoriesArr), [closedNavCategoriesArr]);
  // The Archived section starts closed, so opening it is remembered separately
  const [expandedArchived, setExpandedArchived] = useState<string[]>([]);

  const toggleCategory = useCallback(
    (categoryKey: string) => {
      setClosedNavCategoriesArr((prev) => {
        const next = new Set(prev);
        if (next.has(categoryKey)) {
          next.delete(categoryKey);
        } else {
          next.add(categoryKey);
        }
        return Array.from(next);
      });
    },
    [setClosedNavCategoriesArr]
  );

  const { rooms: homeRooms, loading: homeLoading } = useRooms();
  const dms = useDms();
  const { active: homeMainRooms, archived: archivedHomeRooms } = useMemo(
    () => splitArchived(homeRooms, (entry) => entry.room.isArchived),
    [homeRooms]
  );
  // DM filter (standalone view, and merged into Home where it narrows DMs only and leaves
  // every room in place). Filtering before the archived split keeps that split — and the
  // sort, virtualisation and keyboard list built from the rows — intact.
  const [dmFilter, setDmFilter] = useState<DmFilterMode>('all');
  const [dmQuery, setDmQuery] = useState('');
  const showDmFilter = dmSearchOpen && (isDmView || (mergeHomeAndDms && !isSpaceView));
  const { friends, loaded: friendsLoaded } = useFriendsState(isSpaceView ? null : client);
  const friendRequestCount = useMemo(() => incomingFriendRequests(friends).length, [friends]);
  const loadingDmFriends = dmFilter === 'friends' && !friendsLoaded;
  const acceptedFriendIds = useMemo(
    () => new Set(friendList(friends).map((friend) => friend.userId)),
    [friends]
  );
  const dmFilterActive = isDmFilterActive(dmFilter, dmQuery);
  const filteredDms = useMemo(
    () =>
      filterDms(dms, dmFilter, dmQuery, {
        favouriteRoomIds: favouriteRooms,
        acceptedFriendIds,
      }),
    [dms, dmFilter, dmQuery, favouriteRooms, acceptedFriendIds]
  );
  const { active: filteredActiveDms, archived: filteredArchivedDms } = useMemo(
    () => splitArchived(filteredDms, (entry) => entry.room.isArchived),
    [filteredDms]
  );
  const closeDmSearch = useCallback(() => {
    setDmSearchOpen(false);
    setDmFilter('all');
    setDmQuery('');
  }, []);
  const buildDmFilterItems = useCallback(
    (): ContextMenuItem[] =>
      DM_FILTER_MODES.map((mode) => ({
        label: t(DM_FILTER_LABEL_KEYS[mode]),
        radio: true,
        checked: mode === dmFilter,
        onClick: () => setDmFilter(mode),
      })),
    [t, dmFilter]
  );
  const dmFilterMenuTrigger = useContextMenuTrigger(buildDmFilterItems);
  const openDmFilterMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      const el = e.currentTarget;
      openContextMenuAt(
        buildDmFilterItems(),
        { ...anchorFromElement(el), placement: 'bottom-end' },
        el
      );
    },
    [openContextMenuAt, buildDmFilterItems]
  );
  // The filter is scoped to the account signed in when it was set: another account
  // starts from the unfiltered list.
  const dmFilterAccountId = client?.userId() ?? null;
  const dmFilterAccountRef = useRef(dmFilterAccountId);
  useEffect(() => {
    if (dmFilterAccountRef.current === dmFilterAccountId) return;
    dmFilterAccountRef.current = dmFilterAccountId;
    closeDmSearch();
  }, [dmFilterAccountId, closeDmSearch]);
  // The bar belongs to the DM heading standalone; merged into Home it filters the DMs
  // wherever Home has put them, so it sits above the list there.
  const mergedDmFilterEmpty =
    showDmFilter && !isDmView && dmFilterActive && dms.length > 0 && filteredDms.length === 0;
  // A filtered merged Home shows a fragment: saving its order would write only the
  // visible ids (favourite/home order, section anchors) and drop the hidden DMs from
  // it, so drag-reordering stays off until the filter clears. Moving a single room
  // between groups writes no order and stays available.
  const dmFilterBlocksReorder = !isDmView && !isSpaceView && mergeHomeAndDms && dmFilterActive;

  // Modern keeps categories that are still empty, so channels can be put in them
  const rawHierarchyItems = useSpaceHierarchy(
    isSpaceView ? currentSpaceId : null,
    favouriteRooms,
    modernList
  );
  const hierarchyRoomIds = useMemo(
    () =>
      modernList ? rawHierarchyItems.flatMap((i) => (i.kind === 'room' ? [i.roomId] : [])) : [],
    [modernList, rawHierarchyItems]
  );
  const flaggedVoice = useFlaggedVoiceChannels(hierarchyRoomIds);
  const { active: hierarchyItems, archived: archivedSpaceRooms } = useMemo(() => {
    const split = splitArchivedHierarchy(rawHierarchyItems);
    return {
      active: modernList ? arrangeModernItems(split.active, flaggedVoice) : split.active,
      archived: split.archived,
    };
  }, [modernList, rawHierarchyItems, flaggedVoice]);
  const categoryParents = useMemo(
    () => (modernList ? categoryParentsOf(hierarchyItems) : new Map<string, string>()),
    [modernList, hierarchyItems]
  );

  const spaceFavKey = isSpaceView && currentSpaceId ? `${currentSpaceId}::favourites` : null;
  const spaceLowKey = isSpaceView && currentSpaceId ? `${currentSpaceId}::lowpriority` : null;
  const favouriteOrdersVersion = useFavouriteOrders();
  const roomTagNames = useRoomTagNames();
  const sections = useRoomSections();
  const sectionOrder = useRoomSectionOrder();
  const [draggingSection, setDraggingSection] = useState(false);
  const roomsHeaderId =
    isSpaceView && currentSpaceId
      ? `hdr:${currentSpaceId}::${currentSpaceId}`
      : `hdr:${HOME_ROOMS_CATEGORY}`;
  const dmsHeaderId = `hdr:${HOME_DMS_CATEGORY}`;
  const [dropGroup, setDropGroup] = useState<string | null>(null);
  const isCollapsed = useCallback(
    (key: string) => draggingSection || closedCategories.has(key),
    [draggingSection, closedCategories]
  );
  const prompt = usePrompt();
  const confirmDialog = useConfirm();
  const sectionContext = isSpaceView && currentSpaceId ? currentSpaceId : HOME_SPACE;
  const archivedKey = isDmView ? 'dms::archived' : `${sectionContext}::archived`;
  const archivedOpen = !draggingSection && expandedArchived.includes(archivedKey);
  const toggleArchived = useCallback(() => {
    setExpandedArchived((prev) =>
      prev.includes(archivedKey)
        ? prev.filter((key) => key !== archivedKey)
        : [...prev, archivedKey]
    );
  }, [archivedKey]);

  const sectionError = useCallback(
    (err: unknown) => toast.error(t('room.sections.failed', { error: getErrorMessage(err) })),
    [toast, t]
  );

  const handleNewSection = useCallback(async () => {
    if (!client) return;
    const name = (await prompt({ title: t('room.sections.newTitle') }))?.trim();
    if (name) client.createRoomSection(name, sectionContext).catch(sectionError);
  }, [client, prompt, t, sectionContext, sectionError]);
  handleNewSectionRef.current = handleNewSection;

  const visibleAnchorsRef = useRef<string[]>([]);
  const moveItems = useCallback(
    (anchor: string) => {
      const anchors = visibleAnchorsRef.current;
      const index = anchors.indexOf(anchor);
      const move = (direction: -1 | 1) => {
        if (!client || dmFilterBlocksReorder) return;
        const next = [...anchors];
        [next[index], next[index + direction]] = [next[index + direction], next[index]];
        client.setRoomSectionOrder(next).catch(sectionError);
      };
      return [
        {
          label: t('room.sections.moveUp'),
          icon: <ArrowUpIcon size={14} />,
          disabled: dmFilterBlocksReorder || index <= 0,
          onClick: () => move(-1),
        },
        {
          label: t('room.sections.moveDown'),
          icon: <ArrowDownIcon size={14} />,
          disabled: dmFilterBlocksReorder || index === -1 || index >= anchors.length - 1,
          onClick: () => move(1),
        },
      ];
    },
    [client, t, sectionError, dmFilterBlocksReorder]
  );

  const openRoomsMenu = useCallback(
    (e: React.MouseEvent) => openContextMenu(e, moveItems(ROOMS_ANCHOR)),
    [openContextMenu, moveItems]
  );

  const openDmsMenu = useCallback(
    (e: React.MouseEvent) => openContextMenu(e, moveItems(PEOPLE_ANCHOR)),
    [openContextMenu, moveItems]
  );

  const openSectionMenu = useCallback(
    (e: React.MouseEvent, section: RoomSection) => {
      if (!client) return;
      openContextMenu(e, [
        {
          label: t('common.rename'),
          icon: <PencilSimpleIcon size={14} />,
          onClick: async () => {
            const name = (
              await prompt({ title: t('room.sections.renameTitle'), defaultValue: section.name })
            )?.trim();
            if (name && name !== section.name) {
              client.renameRoomSection(section.tag, name).catch(sectionError);
            }
          },
        },
        ...moveItems(section.tag),
        { divider: true, label: '', onClick: () => {} },
        {
          label: t('room.sections.delete'),
          icon: <TrashIcon size={14} />,
          danger: true,
          onClick: async () => {
            const ok = await confirmDialog({
              title: t('room.sections.deleteTitle', { name: section.name }),
              message: t('room.sections.deleteMessage'),
              confirmLabel: t('room.sections.delete'),
              danger: true,
            });
            if (ok) client.deleteRoomSection(section.tag).catch(sectionError);
          },
        },
      ]);
    },
    [client, openContextMenu, prompt, confirmDialog, t, sectionError, moveItems]
  );

  const renderSectionHeader = (item: SectionListItem) => (
    <SortableHeaderRow
      id={`sec:${item.section.tag}`}
      draggable={!timeSorted && !dmFilterBlocksReorder}
    >
      <HomeCategoryHeader
        label={item.section.name}
        isClosed={isCollapsed(item.key)}
        onToggle={() => toggleCategory(item.key)}
        unread={item.unread}
        showAdd
        onAdd={() =>
          setCreateRoomOpen({
            open: true,
            spaceId: isSpaceView ? currentSpaceId : null,
            spaceName:
              isSpaceView && currentSpaceId
                ? (currentSpaceDetails?.name ?? currentSpaceEntry?.name ?? null)
                : null,
            sectionTag: item.section.tag,
          })
        }
        onMenu={(e) => openSectionMenu(e, item.section)}
      />
    </SortableHeaderRow>
  );

  const groupBySection = useCallback(
    <T,>(roomItems: T[], roomIdOf: (item: T) => string) => {
      const bySection = new Map<string, T[]>(sections.map((sec) => [sec.tag, []]));
      const rest: T[] = [];
      for (const item of roomItems) {
        const tag = getRoomSectionTag(roomTagNames.get(roomIdOf(item)), sections);
        if (tag) bySection.get(tag)!.push(item);
        else rest.push(item);
      }
      const visible = sections.filter(
        (sec) => bySection.get(sec.tag)!.length > 0 || sec.spaceId === sectionContext
      );
      return { bySection, rest, visible };
    },
    [roomTagNames, sections, sectionContext]
  );

  const callRoomId = callUi.roomId;
  const keepWhenClosed = useCallback(
    (roomId: string) => roomId === currentRoomId || roomId === callRoomId,
    [currentRoomId, callRoomId]
  );
  const keepVisible = useCallback(
    (roomId: string) => !draggingSection && keepWhenClosed(roomId),
    [draggingSection, keepWhenClosed]
  );

  const spaceItemsBase = useMemo((): SpaceListItem[] => {
    if (!isSpaceView || !currentSpaceId || !client) return [];
    const favSet = favouriteRooms;

    const favRooms: HierarchyRoomItem[] = [];
    const lowRooms: HierarchyRoomItem[] = [];
    const nonFav: HierarchyItem[] = [];
    const ordered = sortRunsByMode(
      hierarchyItems,
      sortMode,
      (i) => (i.kind === 'room' ? i.depth : null),
      {
        activityOf: (i) => (i.kind === 'room' ? i.entry.room.lastActivity : null),
        createdOf: (i) => (i.kind === 'room' ? i.entry.room.createdAt : null),
        nameOf: (i) => (i.kind === 'room' ? i.entry.name : i.name),
      }
    );
    for (const item of ordered) {
      if (item.kind === 'room' && favSet.has(item.roomId)) favRooms.push(item);
      else if (item.kind === 'room' && lowPriorityRooms.has(item.roomId)) lowRooms.push(item);
      else nonFav.push(item);
    }
    const grouped = groupBySection(nonFav, (i) => i.roomId);
    const sectioned = new Set([...grouped.bySection.values()].flat().map((i) => i.roomId));
    const rest = nonFav.filter((i) => i.kind !== 'room' || !sectioned.has(i.roomId));

    const sectionBlock = (above: boolean): SpaceListItem[] =>
      grouped.visible
        .filter((sec) => sec.aboveRooms === above)
        .flatMap((sec) => {
          const rooms = grouped.bySection
            .get(sec.tag)!
            .filter((i): i is HierarchyRoomItem => i.kind === 'room');
          const key = `${currentSpaceId}::${sec.tag}`;
          const closed = isCollapsed(key);
          const out: SpaceListItem[] = [
            {
              kind: 'section',
              key,
              section: sec,
              unread: sumUnread(rooms.map((r) => r.entry.unread)),
            },
          ];
          for (const room of rooms) {
            if (closed && !keepVisible(room.roomId)) continue;
            out.push({ kind: 'room', item: room, compact: closed });
          }
          return out;
        });

    const items: SpaceListItem[] = [];
    if (favRooms.length > 0 && spaceFavKey) {
      const favClosed = isCollapsed(spaceFavKey);
      items.push({
        kind: 'header',
        item: {
          kind: 'space',
          roomId: spaceFavKey,
          categoryKey: spaceFavKey,
          name: t('nav.favourites'),
          avatarMxc: null,
          unread: sumUnread(favRooms.map((r) => r.entry.unread)),
          isRoot: false,
          depth: 0,
        },
      });
      const favOrdered = timeSorted
        ? sortByMode(favRooms, sortMode, {
            activityOf: (r) => r.entry.room.lastActivity,
            createdOf: (r) => r.entry.room.createdAt,
            nameOf: (r) => r.entry.name,
          })
        : sortFavourites(
            favRooms,
            (r) => r.roomId,
            (r) => r.entry.name
          );
      for (const room of favOrdered) {
        if (favClosed && !keepVisible(room.roomId)) continue;
        items.push({ kind: 'room', item: room, compact: favClosed });
      }
    }

    items.push(...sectionBlock(true));

    const hasRootRoom = rest.some((i) => i.kind === 'room' && i.parentSpaceId === currentSpaceId);
    // The Modern style has no "Rooms" heading: the space's own channels simply start the list.
    // Favourites and sections above the rooms need it to tell where they end.
    const hideRootHeader =
      modernList && favRooms.length === 0 && !grouped.visible.some((sec) => sec.aboveRooms);
    const collected = collectSpaceItems(
      hasRootRoom ? rest : rest.filter((i) => i.kind !== 'space' || !i.isRoot),
      { isCollapsed, keepRoom: (room) => keepVisible(room.roomId), hideRootHeader, modernList }
    );
    const split = collected.findIndex((it) => it.kind === 'header' && !it.item.isRoot);
    const roomsAndHeader = split === -1 ? collected : collected.slice(0, split);
    const roomsPart = hideRootHeader
      ? roomsAndHeader.filter((it) => !(it.kind === 'header' && it.item.isRoot))
      : roomsAndHeader;
    const subspacePart = split === -1 ? [] : collected.slice(split);

    const lowBlock: SpaceListItem[] = [];
    if (lowRooms.length > 0 && spaceLowKey) {
      const lowClosed = isCollapsed(spaceLowKey);
      lowBlock.push({
        kind: 'header',
        item: {
          kind: 'space',
          roomId: spaceLowKey,
          categoryKey: spaceLowKey,
          name: t('room.lowPriority'),
          avatarMxc: null,
          unread: sumUnread(lowRooms.map((r) => r.entry.unread)),
          isRoot: false,
          depth: 0,
        },
      });
      for (const room of lowRooms) {
        if (lowClosed && !keepVisible(room.roomId)) continue;
        lowBlock.push({ kind: 'room', item: room, compact: lowClosed });
      }
    }
    const archivedBlock: SpaceListItem[] = [];
    if (archivedSpaceRooms.length > 0) {
      archivedBlock.push({ kind: 'archived', count: archivedSpaceRooms.length });
      if (archivedOpen) {
        for (const room of archivedSpaceRooms) archivedBlock.push({ kind: 'room', item: room });
      }
    }
    const all = items.concat(roomsPart, sectionBlock(false), subspacePart, lowBlock, archivedBlock);
    // An empty space keeps the heading, which is where rooms are added
    if (all.length === 0 && !hideRootHeader) {
      all.push({
        kind: 'header',
        item: {
          kind: 'space',
          roomId: currentSpaceId,
          categoryKey: `${currentSpaceId}::${currentSpaceId}`,
          name: '',
          avatarMxc: null,
          unread: NO_UNREAD,
          isRoot: true,
          depth: 0,
        },
      });
    }
    return all;
    // `favouriteOrdersVersion` stands for the orders sortFavourites reads from its store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    modernList,
    groupBySection,
    isCollapsed,
    isSpaceView,
    currentSpaceId,
    client,
    favouriteRooms,
    lowPriorityRooms,
    spaceLowKey,
    hierarchyItems,
    archivedSpaceRooms,
    archivedOpen,
    keepVisible,
    spaceFavKey,
    favouriteOrdersVersion,
    sortMode,
    timeSorted,
    t,
  ]);

  const spaceVoiceRoomIds = useMemo(
    () =>
      spaceItemsBase
        .filter((i): i is Extract<SpaceListItem, { kind: 'room' }> => i.kind === 'room')
        .filter((i) => i.item.entry.hasVoiceRoom)
        .map((i) => i.item.roomId),
    [spaceItemsBase]
  );
  const homeVoiceRoomIds = useMemo(
    () => homeRooms.filter((r) => r.hasVoiceRoom).map((r) => r.roomId),
    [homeRooms]
  );
  const dmRows = useMemo((): DmListRow[] => {
    const rows: DmListRow[] = filteredActiveDms.map((entry) => ({ kind: 'dm', entry }));
    if (filteredArchivedDms.length > 0) {
      rows.push({ kind: 'archived', count: filteredArchivedDms.length });
      if (archivedOpen) {
        for (const entry of filteredArchivedDms) rows.push({ kind: 'dm', entry });
      }
    }
    return rows;
  }, [filteredActiveDms, filteredArchivedDms, archivedOpen]);
  const voiceRoomIds = isSpaceView ? spaceVoiceRoomIds : homeVoiceRoomIds;

  const listedRoomIds = useMemo(() => {
    if (isDmView) {
      return dmRows.flatMap((row) => (row.kind === 'dm' ? [row.entry.roomId] : []));
    }
    if (isSpaceView) {
      return spaceItemsBase
        .filter((i): i is Extract<SpaceListItem, { kind: 'room' }> => i.kind === 'room')
        .map((i) => i.item.roomId);
    }
    const ids = homeRooms.map((r) => r.roomId);
    return mergeHomeAndDms ? [...ids, ...filteredDms.map((d) => d.roomId)] : ids;
  }, [isDmView, isSpaceView, spaceItemsBase, dmRows, homeRooms, mergeHomeAndDms, filteredDms]);

  const pendingCallRoomId = useAtomValue(pendingCallRoomIdAtom);
  const joiningRoomId = pendingCallRoomId ?? (callUi.phase !== 'idle' ? callUi.roomId : null);
  const myUserId = client?.userId() ?? null;
  const [leavingRoomId, setLeavingRoomId] = useAtom(leavingCallRoomIdAtom);
  const leavingStillListed = !!leavingRoomId && !!roomsById.get(leavingRoomId)?.inCall;

  useEffect(() => {
    if (leavingRoomId && !leavingStillListed) setLeavingRoomId(null);
  }, [leavingRoomId, leavingStillListed, setLeavingRoomId]);

  // Our own join and leave show right away, before the membership change syncs
  const callParticipantsByRoom = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const roomId of listedRoomIds) {
      const room = roomsById.get(roomId);
      if (!room) continue;
      let userIds = room.callParticipants;
      if (roomId === leavingRoomId && leavingStillListed) {
        userIds = userIds.filter((userId) => userId !== myUserId);
      }
      if (roomId === joiningRoomId && myUserId && room.isVoice && !userIds.includes(myUserId)) {
        userIds = [...userIds, myUserId];
      }
      if (userIds.length > 0) map.set(roomId, userIds);
    }
    return map;
  }, [listedRoomIds, roomsById, leavingRoomId, leavingStillListed, joiningRoomId, myUserId]);

  const participantCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const roomId of voiceRoomIds) {
      const count = callParticipantsByRoom.get(roomId)?.length ?? 0;
      if (count > 0) map.set(roomId, count);
    }
    return map;
  }, [callParticipantsByRoom, voiceRoomIds]);

  const getRoomEntryHeight = useCallback(
    (entry: RoomEntry, compact?: boolean) => {
      if (!entry.hasVoiceRoom) return roomItemHeight;
      const count = participantCounts.get(entry.roomId) ?? 0;
      return roomItemHeight + computeParticipantsBlockHeight(count, compact, touchUi);
    },
    [participantCounts, roomItemHeight, touchUi]
  );

  const homeItemsBase = useMemo((): HomeListItem[] => {
    if (isSpaceView || isDmView || !client) return [];
    const favSet = favouriteRooms;
    const rowId = (row: HomeRow) => row.entry.roomId;
    const rowName = (row: HomeRow) =>
      row.kind === 'room' ? row.entry.name : row.entry.partnerName;
    const roomRows = (entries: RoomEntry[]): HomeRow[] =>
      entries.map((entry) => ({ kind: 'room' as const, entry }));
    const dmRowsOf = (entries: DmEntry[]): HomeRow[] =>
      entries.map((entry) => ({ kind: 'dm' as const, entry }));
    // Home rooms arrive in the sort mode's order already; with direct chats mixed in, the
    // whole list is sorted again
    const byMode = (rows: HomeRow[]) =>
      mergeHomeAndDms
        ? sortByMode(rows, sortMode, {
            activityOf: (row) => row.entry.room.lastActivity,
            createdOf: (row) => row.entry.room.createdAt,
            nameOf: rowName,
          })
        : rows;

    const active: HomeRow[] = mergeHomeAndDms
      ? [...roomRows(homeMainRooms), ...dmRowsOf(filteredActiveDms)]
      : roomRows(homeMainRooms);
    const archived: HomeRow[] = mergeHomeAndDms
      ? [...roomRows(archivedHomeRooms), ...dmRowsOf(filteredArchivedDms)]
      : roomRows(archivedHomeRooms);

    const favRows = active.filter((row) => favSet.has(rowId(row)));
    const lowRows = active.filter(
      (row) => !favSet.has(rowId(row)) && lowPriorityRooms.has(rowId(row))
    );
    const mainRows = active.filter(
      (row) => !favSet.has(rowId(row)) && !lowPriorityRooms.has(rowId(row))
    );
    const grouped = groupBySection(mainRows, rowId);

    const items: HomeListItem[] = [];
    const unread = (rows: HomeRow[]) => sumUnread(rows.map((row) => row.entry.unread));
    const pushRows = (key: string, rows: HomeRow[]) => {
      const closed = isCollapsed(key);
      for (const row of rows) {
        if (closed && !keepVisible(rowId(row))) continue;
        items.push({ ...row, compact: closed });
      }
    };
    const pushSectionRows = (sec: RoomSection) => {
      const rows = grouped.bySection.get(sec.tag)!;
      const key = `${HOME_SPACE}::${sec.tag}`;
      items.push({ kind: 'section', key, section: sec, unread: unread(rows) });
      pushRows(key, rows);
    };
    const pushSections = (above: boolean) => {
      for (const sec of grouped.visible.filter((x) => x.aboveRooms === above)) {
        pushSectionRows(sec);
      }
    };
    let emptyRooms: HomeListItem | null = null;
    const pushSection = (itemKey: string, rows: HomeRow[]) => {
      const header: HomeListItem = {
        kind: 'header',
        itemKey,
        label:
          itemKey === HOME_FAVOURITES_CATEGORY
            ? t('nav.favourites')
            : itemKey === HOME_LOW_PRIORITY_CATEGORY
              ? t('room.lowPriority')
              : itemKey === HOME_DMS_CATEGORY
                ? t('room.dm.directMessages')
                : t('nav.rooms'),
        showAdd: itemKey === HOME_ROOMS_CATEGORY || itemKey === HOME_DMS_CATEGORY,
        unread: unread(rows),
      };
      if (itemKey === HOME_ROOMS_CATEGORY && rows.length === 0) emptyRooms = header;
      items.push(header);
      pushRows(itemKey, rows);
    };

    if (favRows.length > 0) {
      pushSection(
        HOME_FAVOURITES_CATEGORY,
        timeSorted ? byMode(favRows) : sortFavourites(favRows, rowId, rowName)
      );
    }
    if (timeSorted) {
      // One list: the user's sections only order rooms by hand
      pushSection(HOME_ROOMS_CATEGORY, byMode(mainRows));
    } else if (mergeHomeAndDms) {
      // The direct chats in no section take their place in the list order, like on Element
      const visible = new Map(grouped.visible.map((sec) => [sec.tag, sec]));
      const order = sectionOrder.length
        ? sectionOrder
        : [
            PEOPLE_ANCHOR,
            ...grouped.visible.filter((sec) => sec.aboveRooms).map((sec) => sec.tag),
            ROOMS_ANCHOR,
            ...grouped.visible.filter((sec) => !sec.aboveRooms).map((sec) => sec.tag),
          ];
      for (const anchor of order) {
        if (anchor === PEOPLE_ANCHOR) {
          const dmSectionRows = grouped.rest.filter((row) => row.kind === 'dm');
          // A filtered-out DM section leaves no empty heading behind; unfiltered keeps it.
          if (dmSectionRows.length > 0 || !dmFilterActive) {
            pushSection(HOME_DMS_CATEGORY, dmSectionRows);
          }
        } else if (anchor === ROOMS_ANCHOR) {
          pushSection(
            HOME_ROOMS_CATEGORY,
            grouped.rest.filter((row) => row.kind === 'room')
          );
        } else {
          const sec = visible.get(anchor);
          if (sec) pushSectionRows(sec);
        }
      }
    } else {
      pushSections(true);
      pushSection(HOME_ROOMS_CATEGORY, grouped.rest);
      pushSections(false);
    }
    if (lowRows.length > 0) {
      pushSection(HOME_LOW_PRIORITY_CATEGORY, timeSorted ? byMode(lowRows) : lowRows);
    }
    if (archived.length > 0) {
      items.push({ kind: 'archived', count: archived.length });
      if (archivedOpen) {
        for (const row of byMode(archived)) items.push(row);
      }
    }
    // Without any rooms the heading only stays when the list has nothing else
    return items.length > 1 ? items.filter((item) => item !== emptyRooms) : items;
    // `favouriteOrdersVersion` stands for the orders sortFavourites reads from its store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    groupBySection,
    isCollapsed,
    isSpaceView,
    isDmView,
    client,
    favouriteRooms,
    lowPriorityRooms,
    homeMainRooms,
    archivedHomeRooms,
    archivedOpen,
    keepVisible,
    favouriteOrdersVersion,
    timeSorted,
    t,
    mergeHomeAndDms,
    filteredActiveDms,
    filteredArchivedDms,
    dmFilterActive,
    sectionOrder,
    sortMode,
  ]);

  const parentSpaceIds = useMemo(
    () =>
      Array.from(
        new Set([
          ...spaceItemsBase.flatMap((it) => (it.kind === 'room' ? [it.item.parentSpaceId] : [])),
          // Modern: a category may be empty yet still take rooms and be moved
          ...(modernList ? [...categoryParents.keys(), ...categoryParents.values()] : []),
        ])
      ),
    [spaceItemsBase, modernList, categoryParents]
  );
  const parentSpaceSettings = useQueries({
    queries: parentSpaceIds.map((spaceId) => ({
      queryKey: queryKeys.roomSettings(spaceId),
      queryFn: () => client!.roomSettings(spaceId),
      enabled: !!client,
      staleTime: 30_000,
    })),
  });
  const canEditSpace = useMemo(() => {
    const userId = client?.userId() ?? '';
    const allowed = new Set<string>();
    parentSpaceIds.forEach((spaceId, i) => {
      if (canSendState(parentSpaceSettings[i]?.data, userId, 'm.space.child')) allowed.add(spaceId);
    });
    return allowed;
  }, [client, parentSpaceIds, parentSpaceSettings]);

  // Sending a person from one voice channel to another needs a space above both that the user
  // manages (the spaces known here are those of the rooms on screen).
  const manageableAbove = useCallback(
    (roomId: string) => manageableAncestors(spaceGraph, canEditSpace, roomId),
    [spaceGraph, canEditSpace]
  );
  const canMoveVoiceUsersFrom = useCallback(
    (roomId: string) => manageableAbove(roomId).size > 0,
    [manageableAbove]
  );
  const canMoveParticipant = useCallback(
    (fromRoomId: string, toRoomId: string) => {
      const above = manageableAbove(toRoomId);
      return [...manageableAbove(fromRoomId)].some((id) => above.has(id));
    },
    [manageableAbove]
  );
  const handleMoveParticipant = useCallback(
    (userId: string, fromRoomId: string, toRoomId: string) => {
      if (!client) return;
      moveVoiceUser(client, fromRoomId, userId, toRoomId).catch((err: unknown) =>
        toast.error(t('room.moveFailed', { error: getErrorMessage(err) }))
      );
    },
    [client, toast, t]
  );

  const spaceReorderRows = useCallback(
    (items: SpaceListItem[]): ReorderRow[] => {
      const rows: ReorderRow[] = [];
      let headerKey: string | null = null;
      // Modern with no "Rooms" heading: the rooms before the first heading are the space's own
      let group: string | null = modernList && currentSpaceId ? `cat:${currentSpaceId}` : null;
      for (const it of items) {
        if (it.kind === 'archived') {
          headerKey = null;
          group = null;
          continue;
        }
        // Archived rows belong to no reorderable group
        if (it.kind === 'room' && it.item.entry.room.isArchived) continue;
        if (it.kind === 'header') {
          headerKey = it.item.categoryKey;
          // Modern: each category is a group of its own, so a room dropped on another category's
          // row moves there
          group =
            headerKey === spaceFavKey
              ? 'fav'
              : headerKey === spaceLowKey
                ? 'low'
                : modernList
                  ? `cat:${it.item.roomId}`
                  : it.item.isRoot
                    ? 'rooms'
                    : 'subspaces';
          const parent = categoryParents.get(it.item.roomId);
          rows.push({
            id: `hdr:${headerKey}`,
            kind: 'header',
            group,
            section: null,
            anchor: it.item.isRoot ? ROOMS_ANCHOR : undefined,
            category:
              modernList && parent && canEditSpace.has(parent)
                ? { id: it.item.roomId, parent }
                : undefined,
            label: it.item.name,
          });
          continue;
        }
        if (it.kind === 'section') {
          headerKey = SECTION_ROWS;
          group = `section:${it.section.tag}`;
          rows.push({
            id: `sec:${it.section.tag}`,
            kind: 'header',
            group,
            section: null,
            anchor: it.section.tag,
            label: it.section.name,
          });
          continue;
        }
        if (headerKey === SECTION_ROWS) {
          rows.push({
            id: it.item.roomId,
            kind: 'room',
            group,
            section: null,
            label: it.item.entry.name,
            voice: it.item.entry.hasVoiceRoom,
          });
          continue;
        }
        const isFavourite = headerKey !== null && headerKey === spaceFavKey;
        const closed = headerKey !== null && closedCategories.has(headerKey);
        const isLow = headerKey !== null && headerKey === spaceLowKey;
        const allowed =
          !closed && !isLow && (isFavourite || canEditSpace.has(it.item.parentSpaceId));
        rows.push({
          id: it.item.roomId,
          kind: 'room',
          group,
          section: allowed ? (isFavourite ? 'fav' : `space:${it.item.parentSpaceId}`) : null,
          label: it.item.entry.name,
          voice: it.item.entry.hasVoiceRoom,
        });
      }
      return rows;
    },
    [
      canEditSpace,
      spaceFavKey,
      spaceLowKey,
      closedCategories,
      modernList,
      categoryParents,
      currentSpaceId,
    ]
  );

  const homeReorderRows = useCallback(
    (items: HomeListItem[]): ReorderRow[] => {
      const rows: ReorderRow[] = [];
      let headerKey: string | null = null;
      let group: string | null = null;
      for (const it of items) {
        if (it.kind === 'archived') {
          headerKey = null;
          group = null;
          continue;
        }
        // Archived rows belong to no reorderable group
        if ((it.kind === 'room' || it.kind === 'dm') && it.entry.room.isArchived) continue;
        if (it.kind === 'header') {
          headerKey = it.itemKey;
          group =
            headerKey === HOME_FAVOURITES_CATEGORY
              ? 'fav'
              : headerKey === HOME_LOW_PRIORITY_CATEGORY
                ? 'low'
                : headerKey === HOME_DMS_CATEGORY
                  ? 'dms'
                  : 'rooms';
          rows.push({
            id: `hdr:${headerKey}`,
            kind: 'header',
            group,
            section: null,
            anchor:
              headerKey === HOME_ROOMS_CATEGORY
                ? ROOMS_ANCHOR
                : headerKey === HOME_DMS_CATEGORY
                  ? PEOPLE_ANCHOR
                  : undefined,
            label: it.label,
          });
          continue;
        }
        if (it.kind === 'section') {
          headerKey = SECTION_ROWS;
          group = `section:${it.section.tag}`;
          rows.push({
            id: `sec:${it.section.tag}`,
            kind: 'header',
            group,
            section: null,
            anchor: it.section.tag,
            label: it.section.name,
          });
          continue;
        }
        // A room can't be dropped among the direct chats, nor a direct chat among the rooms
        const blockedGroup = it.kind === 'dm' ? 'rooms' : 'dms';
        const label = it.kind === 'dm' ? it.entry.partnerName : it.entry.name;
        const voice = it.kind === 'room' && it.entry.hasVoiceRoom;
        if (headerKey === SECTION_ROWS) {
          rows.push({
            id: it.entry.roomId,
            kind: 'room',
            group,
            section: null,
            label,
            voice,
            blockedGroup,
          });
          continue;
        }
        const closed = headerKey !== null && closedCategories.has(headerKey);
        rows.push({
          id: it.entry.roomId,
          kind: 'room',
          group,
          // The direct chats in no section keep their activity order; a filtered
          // fragment (see dmFilterBlocksReorder) is not reorderable either.
          section:
            dmFilterBlocksReorder ||
            closed ||
            headerKey === HOME_LOW_PRIORITY_CATEGORY ||
            headerKey === HOME_DMS_CATEGORY
              ? null
              : headerKey === HOME_FAVOURITES_CATEGORY
                ? 'fav'
                : 'home',
          label,
          voice,
          blockedGroup,
        });
      }
      return rows;
    },
    [closedCategories, dmFilterBlocksReorder]
  );

  const [pendingOrder, setPendingOrder] = useState<{ section: string; ids: string[] } | null>(null);
  const pendingSectionIds = useCallback(
    (rows: ReorderRow[]) =>
      new Set(
        rows.filter((r) => pendingOrder && r.section === pendingOrder.section).map((r) => r.id)
      ),
    [pendingOrder]
  );
  const spaceItems = useMemo(
    () =>
      applyPendingOrder(
        spaceItemsBase,
        pendingSectionIds(spaceReorderRows(spaceItemsBase)),
        pendingOrder?.ids ?? null,
        (it) => (it.kind === 'room' ? it.item.roomId : null)
      ),
    [spaceItemsBase, spaceReorderRows, pendingOrder, pendingSectionIds]
  );
  const homeItems = useMemo(
    () =>
      applyPendingOrder(
        homeItemsBase,
        pendingSectionIds(homeReorderRows(homeItemsBase)),
        pendingOrder?.ids ?? null,
        (it) => (it.kind === 'room' || it.kind === 'dm' ? it.entry.roomId : null)
      ),
    [homeItemsBase, homeReorderRows, pendingOrder, pendingSectionIds]
  );
  const reorderRows = useMemo(
    () =>
      timeSorted
        ? []
        : isSpaceView
          ? spaceReorderRows(spaceItems)
          : !isDmView
            ? homeReorderRows(homeItems)
            : [],
    [timeSorted, isSpaceView, isDmView, spaceItems, homeItems, spaceReorderRows, homeReorderRows]
  );
  // The categories the user may move (Modern), by space id
  const categoryRowOf = useMemo(
    () =>
      new Map(
        reorderRows.flatMap((r) =>
          r.kind === 'header' && r.category ? [[r.category.id, r.category] as const] : []
        )
      ),
    [reorderRows]
  );
  visibleAnchorsRef.current = reorderRows.reduce<string[]>((list, row) => {
    if (row.kind !== 'header') return list;
    if (row.anchor && !list.includes(row.anchor)) list.push(row.anchor);
    return list;
  }, []);

  useEffect(() => {
    if (!pendingOrder) return;
    const base = isSpaceView ? spaceReorderRows(spaceItemsBase) : homeReorderRows(homeItemsBase);
    const synced = base.filter((r) => r.section === pendingOrder.section).map((r) => r.id);
    if (synced.join('|') === pendingOrder.ids.join('|')) {
      setPendingOrder(null);
      return;
    }
    const timer = setTimeout(() => setPendingOrder(null), 8000);
    return () => clearTimeout(timer);
  }, [pendingOrder, isSpaceView, spaceItemsBase, homeItemsBase, spaceReorderRows, homeReorderRows]);

  const handleReorder = useCallback(
    (section: string, orderedIds: string[], movedId: string) => {
      if (!client) return;
      // Defence in depth for dmFilterBlocksReorder: a fragment's ids must never be
      // saved as a whole section's order (space sections are not DM-filtered).
      if (dmFilterBlocksReorder && (section === 'fav' || section === 'home')) return;
      setPendingOrder({ section, ids: orderedIds });
      let save: Promise<void>;
      if (section === 'fav') {
        save = saveFavouriteOrder(client, orderedIds);
      } else if (section === 'home') {
        save = saveHomeOrder(client, orderedIds);
      } else {
        const spaceId = section.slice('space:'.length);
        if (childrenOf(spaceGraph, spaceId).length === 0) return;
        save = client.reorderSpaceChildren(spaceId, orderedIds, movedId);
      }
      save.catch((err: unknown) => {
        setPendingOrder(null);
        toast.error(t('nav.reorderFailed', { error: getErrorMessage(err) }));
      });
    },
    [client, spaceGraph, toast, t, dmFilterBlocksReorder]
  );

  const handleMoveRoom = useCallback(
    (roomId: string, group: string) => {
      if (!client) return;
      let save: Promise<unknown>;
      // Low priority is its own group: leaving it for another one takes the tag off first
      const leaveLow = (): Promise<void> =>
        lowPriorityRooms.has(roomId) ? client.setLowPriority(roomId, false) : Promise.resolve();
      if (group === 'low') {
        save = client.setRoomSection(roomId, null).then(() => client.setLowPriority(roomId, true));
      } else if (group === 'fav') {
        save = client.setRoomSection(roomId, null).then(() => client.setFavourite(roomId, true));
      } else if (group === 'rooms' || group === 'subspaces' || group === 'dms') {
        save = leaveLow().then(() => client.setRoomSection(roomId, null));
      } else if (group.startsWith('section:')) {
        save = leaveLow().then(() => client.setRoomSection(roomId, group.slice('section:'.length)));
      } else if (group.startsWith('cat:')) {
        // Modern: dropped in another category (or the space itself). Both ends must be ones the
        // user may change; a room that is not in the list yet has nowhere to move from.
        const target = group.slice('cat:'.length);
        const from = hierarchyItems.find(
          (it): it is HierarchyRoomItem => it.kind === 'room' && it.roomId === roomId
        )?.parentSpaceId;
        if (!from || from === target || !canEditSpace.has(from) || !canEditSpace.has(target))
          return;
        save = moveRoomToCategory(client, spaceGraph, roomId, from, target).catch((err: unknown) =>
          toast.error(t('room.moveFailed', { error: getErrorMessage(err) }))
        );
      } else {
        return;
      }
      save.catch(sectionError);
    },
    [client, sectionError, hierarchyItems, canEditSpace, spaceGraph, toast, t, lowPriorityRooms]
  );

  // Modern style: a room's menu moves it up or down among the rooms of its category, or to another
  // category (the same changes dragging makes).
  const { movable, categoriesOf } = useMemo(() => {
    const movableRooms = new Map<string, { section: string; ids: string[]; index: number }>();
    const targets = new Map<string, { id: string; name: string }[]>();
    if (!modernList || !isSpaceView) return { movable: movableRooms, categoriesOf: targets };
    const bySection = new Map<string, string[]>();
    for (const row of reorderRows) {
      if (row.kind !== 'room' || !row.section?.startsWith('space:')) continue;
      bySection.set(row.section, [...(bySection.get(row.section) ?? []), row.id]);
    }
    for (const [section, ids] of bySection) {
      ids.forEach((id, index) => movableRooms.set(id, { section, ids, index }));
    }
    // The space's own level has no heading here but is still somewhere a room can go.
    const headers = hierarchyItems.filter((it): it is HierarchySpaceItem => it.kind === 'space');
    for (const it of spaceItems) {
      if (it.kind !== 'room' || !movableRooms.has(it.item.roomId)) continue;
      targets.set(
        it.item.roomId,
        headers
          .filter((h) => h.roomId !== it.item.parentSpaceId && canEditSpace.has(h.roomId))
          .map((h) => ({ id: h.roomId, name: h.isRoot ? t('room.noCategory') : h.name }))
      );
    }
    return { movable: movableRooms, categoriesOf: targets };
  }, [modernList, isSpaceView, reorderRows, hierarchyItems, spaceItems, canEditSpace, t]);

  const moveRoom = useCallback(
    (roomId: string, direction: -1 | 1) => {
      const at = movable.get(roomId);
      if (!at) return;
      const next = [...at.ids];
      const to = at.index + direction;
      if (to < 0 || to >= next.length) return;
      [next[at.index], next[to]] = [next[to], next[at.index]];
      handleReorder(at.section, next, roomId);
    },
    [movable, handleReorder]
  );

  const moveToCategory = useCallback(
    (roomId: string, targetSpaceId: string) => handleMoveRoom(roomId, `cat:${targetSpaceId}`),
    [handleMoveRoom]
  );

  const handleReorderCategories = useCallback(
    (parentId: string, orderedIds: string[], movedId: string) => {
      if (!client) return;
      const node = spaceGraph.find((s) => s.spaceId === parentId);
      saveSpaceChildrenOrder(client, node, orderedIds, movedId).catch((err: unknown) =>
        toast.error(t('nav.reorderFailed', { error: getErrorMessage(err) }))
      );
    },
    [client, spaceGraph, toast, t]
  );

  // Modern: a category's menu moves it among the categories of the same space
  const openCategoryMenu = useCallback(
    (e: React.MouseEvent, category: HierarchySpaceItem) => {
      const parent = categoryParents.get(category.roomId);
      if (!client || !parent || !canEditSpace.has(parent)) return;
      const siblings = [...categoryParents].filter(([, p]) => p === parent).map(([id]) => id);
      const index = siblings.indexOf(category.roomId);
      const move = (delta: -1 | 1) => {
        const next = [...siblings];
        [next[index], next[index + delta]] = [next[index + delta], next[index]];
        handleReorderCategories(parent, next, category.roomId);
      };
      openContextMenu(e, [
        {
          label: t('room.moveUp'),
          icon: <ArrowUpIcon size={14} />,
          disabled: index <= 0,
          onClick: () => move(-1),
        },
        {
          label: t('room.moveDown'),
          icon: <ArrowDownIcon size={14} />,
          disabled: index === -1 || index >= siblings.length - 1,
          onClick: () => move(1),
        },
      ]);
    },
    [client, categoryParents, canEditSpace, openContextMenu, handleReorderCategories, t]
  );

  const handleReorderSections = useCallback(
    (anchors: string[]) => {
      // A filtered fragment may be missing the PEOPLE anchor; writing it would drop
      // the DM section's place in the saved order.
      if (dmFilterBlocksReorder) return;
      if (client) client.setRoomSectionOrder(anchors).catch(sectionError);
    },
    [client, sectionError, dmFilterBlocksReorder]
  );

  const renderDropBlock = (virtualizer: {
    measurementsCache: { start: number; end: number }[];
  }) => {
    if (!dropGroup) return null;
    const first = reorderRows.findIndex((r) => r.group === dropGroup);
    const last =
      reorderRows.length - 1 - [...reorderRows].reverse().findIndex((r) => r.group === dropGroup);
    const top = virtualizer.measurementsCache[first]?.start;
    const bottom = virtualizer.measurementsCache[last]?.end;
    if (first === -1 || top === undefined || bottom === undefined) return null;
    return <div className={reorderCss.dropBlock} style={{ top, height: bottom - top }} />;
  };

  const renderReorderOverlay = (roomId: string) => {
    if (roomId === roomsHeaderId) {
      return <HomeCategoryHeader label={t('nav.rooms')} isClosed={false} onToggle={noop} />;
    }
    if (roomId === dmsHeaderId) {
      return (
        <HomeCategoryHeader label={t('room.dm.directMessages')} isClosed={false} onToggle={noop} />
      );
    }
    const dmRow = !isSpaceView
      ? homeItems.find(
          (it): it is Extract<HomeListItem, { kind: 'dm' }> =>
            it.kind === 'dm' && it.entry.roomId === roomId
        )
      : undefined;
    if (dmRow) {
      return (
        <DmListItem
          entry={dmRow.entry}
          isActive={currentRoomId === roomId}
          hasActiveCall={callParticipantsByRoom.has(roomId)}
          isInCall={callUi.roomId === roomId}
          onSelect={noop}
        />
      );
    }
    if (roomId.startsWith('sec:')) {
      const tag = roomId.slice('sec:'.length);
      const name = sections.find((sec) => sec.tag === tag)?.name ?? '';
      return <HomeCategoryHeader label={name} isClosed={false} onToggle={noop} />;
    }
    const entry = isSpaceView
      ? spaceItems.find(
          (it): it is Extract<SpaceListItem, { kind: 'room' }> =>
            it.kind === 'room' && it.item.roomId === roomId
        )?.item.entry
      : homeItems.find(
          (it): it is Extract<HomeListItem, { kind: 'room' }> =>
            it.kind === 'room' && it.entry.roomId === roomId
        )?.entry;
    if (!entry) return null;
    return (
      <RoomListItem
        entry={entry}
        isActive={currentRoomId === roomId}
        hasActiveCall={callParticipantsByRoom.has(roomId) && !entry.hasVoiceRoom}
        isInCall={callUi.roomId === roomId}
        voiceMembers={callParticipantsByRoom.get(roomId)}
        onSelect={noop}
        onOpenChat={noop}
        onOpenChatOnly={noop}
      />
    );
  };

  const currentSpaceDetails = useRoomDetails(isSpaceView ? currentSpaceId : null);

  const roomListRef = useRef<HTMLDivElement>(null);
  const bottomDockRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = bottomDockRef.current;
    if (!el) return;
    const root = document.documentElement;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const margin = parseFloat(style.marginTop) + parseFloat(style.marginBottom);
      root.style.setProperty('--bottom-dock-inset', `${Math.ceil(rect.height + margin + 8)}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--bottom-dock-inset');
    };
  }, []);

  const spaceVirtualizer = useVirtualizer({
    count: spaceItems.length,
    getScrollElement: () => roomListRef.current,
    estimateSize: (index) => {
      const item = spaceItems[index];
      // A sub-space header with its avatar is as tall as a room row
      if (
        showSpaceAvatars &&
        !modernList &&
        item.kind === 'header' &&
        !item.item.isRoot &&
        item.item.categoryKey !== spaceFavKey
      ) {
        return roomItemHeight;
      }
      if (item.kind !== 'room') return categoryHeaderHeight;
      return getRoomEntryHeight(item.item.entry, item.compact);
    },
    getItemKey: (index) => {
      const item = spaceItems[index];
      if (item.kind === 'archived') return 'archived-header';
      if (item.kind === 'section') return `section-${item.key}`;
      return item.kind === 'header'
        ? `header-${item.item.categoryKey}`
        : `room-${item.item.roomId}`;
    },
    overscan: LIST_OVERSCAN,
    enabled: isSpaceView,
  });

  const homeVirtualizer = useVirtualizer({
    count: homeItems.length,
    getScrollElement: () => roomListRef.current,
    estimateSize: (index) => {
      const item = homeItems[index];
      if (item.kind === 'room') return getRoomEntryHeight(item.entry, item.compact);
      return item.kind === 'dm' ? dmRowHeight : categoryHeaderHeight;
    },
    getItemKey: (index) => {
      const item = homeItems[index];
      if (item.kind === 'archived') return 'archived-header';
      if (item.kind === 'section') return `section-${item.key}`;
      return item.kind === 'header' ? `header-${item.itemKey}` : item.entry.roomId;
    },
    overscan: LIST_OVERSCAN,
    enabled: !isDmView && !isSpaceView,
  });

  const dmVirtualizer = useVirtualizer({
    count: dmRows.length,
    getScrollElement: () => roomListRef.current,
    // DM rows share a card height; the Archived heading is a category header
    estimateSize: (index) =>
      dmRows[index].kind === 'archived' ? categoryHeaderHeight : dmRowHeight,
    getItemKey: (index) => {
      const row = dmRows[index];
      return row.kind === 'archived' ? 'archived-header' : row.entry.roomId;
    },
    overscan: LIST_OVERSCAN,
    enabled: isDmView,
  });

  useEffect(() => {
    spaceVirtualizer.measure();
    homeVirtualizer.measure();
    dmVirtualizer.measure();
  }, [
    roomItemHeight,
    categoryHeaderHeight,
    dmRowHeight,
    spaceVirtualizer,
    homeVirtualizer,
    dmVirtualizer,
  ]);

  useEffect(() => {
    if (isSpaceView) spaceVirtualizer.measure();
  }, [participantCounts, spaceItems, showSpaceAvatars, modernList, spaceVirtualizer, isSpaceView]);

  // Where each list was left, so coming back to a space (or Home / DMs) shows it where it was
  // instead of jumping to the top. The lists are virtualised, so the offset is only put back once
  // there are rows to scroll.
  const listKey = isDmView ? 'dms' : isSpaceView ? `space:${currentSpaceId ?? ''}` : 'home';
  const savedScroll = useRef(new Map<string, number>());
  const scrollKeyRef = useRef(listKey);
  const pendingRestore = useRef<string | null>(listKey);

  useEffect(() => {
    const el = roomListRef.current;
    if (!el) return undefined;
    const remember = () => savedScroll.current.set(scrollKeyRef.current, el.scrollTop);
    el.addEventListener('scroll', remember, { passive: true });
    return () => el.removeEventListener('scroll', remember);
  }, []);

  const listRowCount = isDmView
    ? dmRows.length
    : isSpaceView
      ? spaceItems.length
      : homeItems.length;

  useLayoutEffect(() => {
    const el = roomListRef.current;
    // Switch the key before the browser clamps the old offset to the new list's height.
    if (scrollKeyRef.current !== listKey) {
      scrollKeyRef.current = listKey;
      pendingRestore.current = listKey;
    }
    if (!el || pendingRestore.current !== listKey || listRowCount === 0) return;
    el.scrollTop = savedScroll.current.get(listKey) ?? 0;
    pendingRestore.current = null;
  }, [listKey, listRowCount]);

  // Reveal the selected row once per room navigation, after the restore above
  // has had its say: cold deep links and lists still loading keep the reveal
  // pending, a closed drawer makes it wait until it can be seen, and a room
  // that is not in the active view yet reveals when that view arrives.
  // `align: 'auto'` leaves a row that is already in view where it is.
  const [roomReveal] = useState(() => new RoomRevealCoordinator());
  const homeRevealRows = useMemo(
    (): RevealRow[] =>
      homeItems.map((it) =>
        it.kind === 'room' || it.kind === 'dm'
          ? { roomId: it.entry.roomId, compact: it.compact }
          : { roomId: null }
      ),
    [homeItems]
  );
  const spaceRevealRows = useMemo(
    (): RevealRow[] =>
      spaceItems.map((it) =>
        it.kind === 'room' ? { roomId: it.item.roomId, compact: it.compact } : { roomId: null }
      ),
    [spaceItems]
  );
  const dmRevealRows = useMemo(
    (): RevealRow[] =>
      dmRows.map((row) => (row.kind === 'dm' ? { roomId: row.entry.roomId } : { roomId: null })),
    [dmRows]
  );
  const revealRows = isDmView ? dmRevealRows : isSpaceView ? spaceRevealRows : homeRevealRows;
  const activeRevealVirtualizer = isDmView
    ? dmVirtualizer
    : isSpaceView
      ? spaceVirtualizer
      : homeVirtualizer;
  const urlRoomId = roomIdFromRoomPath(location.pathname);
  const navigationKey = location.key;
  const revealPossible = !sidebarOverlay || drawerOpen;
  // The context this URL is meant to show may not be the committed one yet:
  // the location (and its key) updates before ClientLayout's route sync, and
  // a deep link's space remap waits for the async space graph. Until the
  // committed sidebar context is the intended one, a row found here could
  // belong to the wrong list — two spaces can even share the room — so the
  // reveal waits instead of scrolling, and consuming, in that list.
  const navState = location.state as {
    sidebarView?: RevealSidebarView;
    currentSpaceId?: string | null;
  } | null;
  const intendedContext = intendedSidebarContext({
    pathname: location.pathname,
    stateSidebar: navState?.sidebarView,
    stateSpaceId: navState?.currentSpaceId,
    committed: { view: sidebarView, spaceId: currentSpaceId },
    graph: spaceGraph,
    mergeHomeAndDms,
  });
  const sidebarContextMatches =
    intendedContext.view === sidebarView && intendedContext.spaceId === currentSpaceId;
  // One reveal per route-resolved context under a navigation: while the
  // graph is still out the intended context can be a provisional Home that
  // the room list (published before the graph) briefly shows the room in;
  // when ClientLayout remaps to the room's space under the same navigation
  // key, the coordinator re-arms for that context. Manual sidebar switches
  // navigate (a new key), so they do not re-arm this navigation.
  const revealContextKey = `${sidebarView}:${currentSpaceId ?? ''}`;
  const revealDeps = [
    currentRoomId,
    urlRoomId,
    navigationKey,
    revealRows,
    revealPossible,
    activeRevealVirtualizer,
    roomReveal,
    sidebarContextMatches,
    intendedContext.view,
    intendedContext.spaceId,
    revealContextKey,
  ];

  // First pass, before paint and after the restore above has set the real
  // scroll offset: an already visible row is left alone (the virtualizer's
  // cached offset may not have caught up with the restore yet), a tall row
  // already aligned at its top is left alone, and any other row is scrolled
  // to (`align: 'auto'`, or its top for a tall row). Nothing is consumed here.
  useLayoutEffect(() => {
    // ClientLayout syncs the room atom from the URL in its own layout effect,
    // which runs after this one: until the atom agrees with the URL there is
    // nothing to reveal for the new navigation yet.
    if (currentRoomId !== urlRoomId || !sidebarContextMatches) return;
    roomReveal.syncNavigation(currentRoomId, navigationKey, revealContextKey);
    const reveal = roomReveal.peekReveal(revealRows, revealPossible);
    if (!reveal) return;
    const el = roomListRef.current;
    const item = activeRevealVirtualizer.measurementsCache[reveal.index];
    if (el && item && isRowFullyVisible(item, el.scrollTop, el.clientHeight)) return;
    if (
      el &&
      item &&
      revealAlignFor(item, el.clientHeight) === 'start' &&
      Math.abs(item.start - el.scrollTop) <= 1
    ) {
      return;
    }
    activeRevealVirtualizer.scrollToIndex(reveal.index, {
      align: el && item ? revealAlignFor(item, el.clientHeight) : 'auto',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, revealDeps);

  // Second pass, after paint: the reveal is consumed only inside the
  // animation-frame verification below, never synchronously in this effect,
  // so a cleanup before the frame (a StrictMode replay, a context or rows
  // change) cancels it and the replayed pass reschedules instead of having
  // already consumed a reveal whose scroll may not survive. A restore that
  // reset the scroll in between likewise leaves it pending for the next pass.
  useEffect(() => {
    if (currentRoomId !== urlRoomId || !sidebarContextMatches) return;
    roomReveal.syncNavigation(currentRoomId, navigationKey, revealContextKey);
    const reveal = roomReveal.peekReveal(revealRows, revealPossible);
    if (!reveal) return;
    let rafId = 0;
    let cancelled = false;
    const scrollTargetVisible = () => {
      const el = roomListRef.current;
      const item = activeRevealVirtualizer.measurementsCache[reveal.index];
      return (
        !!el &&
        !!item &&
        revealRows[reveal.index]?.roomId === reveal.roomId &&
        isRowRevealVisible(item, el.scrollTop, el.clientHeight)
      );
    };
    const scrollReveal = () => {
      const el = roomListRef.current;
      const item = activeRevealVirtualizer.measurementsCache[reveal.index];
      activeRevealVirtualizer.scrollToIndex(reveal.index, {
        align: el && item ? revealAlignFor(item, el.clientHeight) : 'auto',
      });
    };
    const verify = (attempt: number) => {
      if (cancelled) return;
      if (scrollTargetVisible()) {
        roomReveal.commitReveal(reveal);
        return;
      }
      if (attempt >= 1) return;
      scrollReveal();
      rafId = requestAnimationFrame(() => verify(attempt + 1));
    };
    if (!scrollTargetVisible()) scrollReveal();
    rafId = requestAnimationFrame(() => verify(0));
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, revealDeps);

  useEffect(() => {
    if (!isSpaceView && !isDmView) homeVirtualizer.measure();
  }, [participantCounts, homeItems, homeVirtualizer, isSpaceView, isDmView]);

  const selectRoom = useCallback(
    (roomId: string, isDm = false) => {
      const room = roomsById.get(roomId);
      const navigateToRoom = () => {
        setCurrentRoomId(roomId);
        setDrawerOpen(false);
        navigate(`/${isDm ? 'dm' : 'r'}/${encodeURIComponent(roomId)}`, {
          state: { sidebarView, currentSpaceId },
        });
      };
      const isVoice = !isDm && !!room && isVoiceRoom(room);
      if (isVoice) {
        if (callUi.roomId === roomId) {
          navigateToRoom();
          callActions?.setPresentation('room');
          return;
        }
        if (isMobile) setVoicePreviewId(roomId);
        else onVoiceJoin(roomId);
        return;
      }
      navigateToRoom();
    },
    [
      setCurrentRoomId,
      navigate,
      sidebarView,
      currentSpaceId,
      roomsById,
      callUi.roomId,
      callActions,
      onVoiceJoin,
      setDrawerOpen,
      isMobile,
    ]
  );

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (isTextFieldTarget(e)) return;
      let ids: string[];
      let dmIds = new Set<string>();
      let virtualizer: { scrollToIndex: (index: number, opts?: { align?: 'auto' }) => void };
      if (isDmView) {
        ids = dmRows.map((row) => (row.kind === 'dm' ? row.entry.roomId : ''));
        virtualizer = dmVirtualizer;
      } else if (isSpaceView) {
        ids = spaceItems.map((it) => (it.kind === 'room' ? it.item.roomId : ''));
        virtualizer = spaceVirtualizer;
      } else {
        ids = homeItems.map((it) =>
          it.kind === 'room' || it.kind === 'dm' ? it.entry.roomId : ''
        );
        dmIds = new Set(homeItems.flatMap((it) => (it.kind === 'dm' ? [it.entry.roomId] : [])));
        virtualizer = homeVirtualizer;
      }
      const roomIndexes = ids.flatMap((id, index) => (id ? [index] : []));
      if (roomIndexes.length === 0) return;
      e.preventDefault();
      const down = e.key === 'ArrowDown';
      const current = roomIndexes.findIndex((index) => ids[index] === currentRoomId);
      const nextPos =
        current === -1
          ? down
            ? 0
            : roomIndexes.length - 1
          : (current + (down ? 1 : -1) + roomIndexes.length) % roomIndexes.length;
      const index = roomIndexes[nextPos];
      const roomId = ids[index];
      setCurrentRoomId(roomId);
      navigate(`/${isDmView || dmIds.has(roomId) ? 'dm' : 'r'}/${encodeURIComponent(roomId)}`, {
        state: { sidebarView, currentSpaceId },
      });
      virtualizer.scrollToIndex(index, { align: 'auto' });
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    isDmView,
    isSpaceView,
    dmRows,
    spaceItems,
    homeItems,
    dmVirtualizer,
    spaceVirtualizer,
    homeVirtualizer,
    currentRoomId,
    setCurrentRoomId,
    navigate,
    sidebarView,
    currentSpaceId,
  ]);

  const openRoomChat = useSetAtom(openRoomChatAtom);

  const openChatOnly = useCallback(
    (roomId: string) => {
      setCurrentRoomId(roomId);
      setDrawerOpen(false);
      navigate(`/r/${encodeURIComponent(roomId)}`, {
        state: { sidebarView, currentSpaceId },
      });
      openRoomChat(roomId);
    },
    [setCurrentRoomId, navigate, sidebarView, currentSpaceId, setDrawerOpen, openRoomChat]
  );

  const openVoiceChat = useCallback(
    (roomId: string) => {
      setCurrentRoomId(roomId);
      setDrawerOpen(false);
      navigate(`/r/${encodeURIComponent(roomId)}`, {
        state: { sidebarView, currentSpaceId },
      });
      if (client && callUi.roomId !== roomId) {
        const room = roomsById.get(roomId);
        if (room && !room.isInvite && isVoiceRoom(room)) onVoiceJoin(roomId);
      }
    },
    [
      setCurrentRoomId,
      navigate,
      sidebarView,
      currentSpaceId,
      client,
      roomsById,
      callUi.roomId,
      onVoiceJoin,
      setDrawerOpen,
    ]
  );

  const isSpaceContext = sidebarView === 'space' && !!currentSpaceId;
  const headerLabel = isDmView
    ? t('room.dm.directMessages')
    : isSpaceContext
      ? (currentSpaceDetails?.name ?? currentSpaceEntry?.name ?? t('nav.home'))
      : t('nav.home');

  const renderSkeletonList = () => (
    <div ref={roomListRef} className={css.roomList}>
      <div className={css.skeletonList}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className={css.skeletonRow}>
            <div className={css.skeletonAvatar} />
            <div className={css.skeletonLines}>
              <div className={css.skeletonLine} />
              <div className={css.skeletonLineShort} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );

  const renderSpaceList = () => {
    if (homeLoading && !spaceItems.some((it) => it.kind === 'room')) return renderSkeletonList();
    return (
      <div ref={roomListRef} className={css.roomList}>
        <RoomReorderProvider
          rows={reorderRows}
          onReorder={handleReorder}
          onMoveRoom={handleMoveRoom}
          onReorderSections={handleReorderSections}
          onReorderCategories={handleReorderCategories}
          canMoveParticipant={canMoveParticipant}
          onMoveParticipant={handleMoveParticipant}
          onActiveChange={(id) =>
            setDraggingSection(!!id && (id.startsWith('sec:') || id === roomsHeaderId))
          }
          onDropGroupChange={setDropGroup}
          renderOverlay={renderReorderOverlay}
        >
          <div style={{ height: spaceVirtualizer.getTotalSize(), position: 'relative' }}>
            {renderDropBlock(spaceVirtualizer)}
            {spaceVirtualizer.getVirtualItems().map((virtualRow) => {
              const item = spaceItems[virtualRow.index];
              return (
                <div
                  key={virtualRow.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    boxSizing: 'border-box',
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                    // A sub-space inside a sub-space, and its rooms, step in once per level
                    paddingInlineStart:
                      (item.kind === 'header' || item.kind === 'room') && item.indent
                        ? `${item.indent * SPACE_INDENT_STEP}px`
                        : undefined,
                  }}
                >
                  {item.kind === 'section' ? (
                    renderSectionHeader(item)
                  ) : item.kind === 'archived' ? (
                    <HomeCategoryHeader
                      label={`${t('room.archived')} (${item.count})`}
                      isClosed={!archivedOpen}
                      onToggle={toggleArchived}
                    />
                  ) : item.kind === 'header' ? (
                    <SortableHeaderRow
                      id={`hdr:${item.item.categoryKey}`}
                      draggable={
                        !timeSorted &&
                        (item.item.isRoot ||
                          (modernList && categoryRowOf.get(item.item.roomId) !== undefined))
                      }
                      droppable={modernList && canEditSpace.has(item.item.roomId)}
                    >
                      {spaceFavKey && item.item.categoryKey === spaceFavKey ? (
                        <HomeCategoryHeader
                          label={item.item.name}
                          isClosed={isCollapsed(spaceFavKey)}
                          onToggle={() => toggleCategory(spaceFavKey)}
                          unread={item.item.unread}
                        />
                      ) : (
                        <SubspaceCategoryHeader
                          item={item.item}
                          isClosed={isCollapsed(item.item.categoryKey)}
                          onToggle={toggleCategory}
                          onAdd={handleSubspaceAdd}
                          onMenu={
                            item.item.isRoot
                              ? openRoomsMenu
                              : modernList && categoryRowOf.get(item.item.roomId)
                                ? (e) => openCategoryMenu(e, item.item)
                                : undefined
                          }
                          client={client}
                          showAvatar={showSpaceAvatars && !modernList}
                        />
                      )}
                    </SortableHeaderRow>
                  ) : (
                    <SortableRoomRow
                      roomId={item.item.roomId}
                      disabled={timeSorted || item.item.entry.room.isArchived}
                    >
                      <RoomListItem
                        entry={item.item.entry}
                        isActive={currentRoomId === item.item.roomId}
                        hasActiveCall={
                          callParticipantsByRoom.has(item.item.roomId) &&
                          !item.item.entry.hasVoiceRoom
                        }
                        isInCall={callUi.roomId === item.item.roomId}
                        voiceMembers={callParticipantsByRoom.get(item.item.roomId)}
                        canMoveVoiceUsers={canMoveVoiceUsersFrom(item.item.roomId)}
                        canMoveUp={(movable.get(item.item.roomId)?.index ?? 0) > 0}
                        canMoveDown={
                          (movable.get(item.item.roomId)?.index ?? 0) <
                          (movable.get(item.item.roomId)?.ids.length ?? 0) - 1
                        }
                        onMove={movable.has(item.item.roomId) ? moveRoom : undefined}
                        categoryTargets={categoriesOf.get(item.item.roomId)}
                        onMoveToCategory={
                          categoriesOf.has(item.item.roomId) ? moveToCategory : undefined
                        }
                        compactVoice={item.compact}
                        onSelect={selectRoom}
                        onOpenChat={openVoiceChat}
                        onOpenChatOnly={openChatOnly}
                      />
                    </SortableRoomRow>
                  )}
                </div>
              );
            })}
          </div>
        </RoomReorderProvider>
      </div>
    );
  };

  const renderHomeList = () => {
    if (homeLoading && homeRooms.length === 0 && (!mergeHomeAndDms || dms.length === 0)) {
      return renderSkeletonList();
    }
    return (
      <div ref={roomListRef} className={css.roomList}>
        <RoomReorderProvider
          rows={reorderRows}
          onReorder={handleReorder}
          onMoveRoom={handleMoveRoom}
          onReorderSections={handleReorderSections}
          canMoveParticipant={canMoveParticipant}
          onMoveParticipant={handleMoveParticipant}
          onActiveChange={(id) =>
            setDraggingSection(
              !!id && (id.startsWith('sec:') || id === roomsHeaderId || id === dmsHeaderId)
            )
          }
          onDropGroupChange={setDropGroup}
          renderOverlay={renderReorderOverlay}
        >
          <div style={{ height: homeVirtualizer.getTotalSize(), position: 'relative' }}>
            {renderDropBlock(homeVirtualizer)}
            {homeVirtualizer.getVirtualItems().map((virtualRow) => {
              const item = homeItems[virtualRow.index];
              return (
                <div
                  key={virtualRow.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  {item.kind === 'section' ? (
                    renderSectionHeader(item)
                  ) : item.kind === 'archived' ? (
                    <HomeCategoryHeader
                      label={`${t('room.archived')} (${item.count})`}
                      isClosed={!archivedOpen}
                      onToggle={toggleArchived}
                    />
                  ) : item.kind === 'header' ? (
                    <SortableHeaderRow
                      id={`hdr:${item.itemKey}`}
                      draggable={
                        !timeSorted &&
                        !dmFilterBlocksReorder &&
                        (item.itemKey === HOME_ROOMS_CATEGORY || item.itemKey === HOME_DMS_CATEGORY)
                      }
                    >
                      <HomeCategoryHeader
                        label={item.label}
                        isClosed={isCollapsed(item.itemKey)}
                        onToggle={() => toggleCategory(item.itemKey)}
                        unread={item.unread}
                        showAdd={item.showAdd}
                        addLabel={
                          item.itemKey === HOME_DMS_CATEGORY ? t('room.dm.newDm') : undefined
                        }
                        onAdd={item.itemKey === HOME_DMS_CATEGORY ? onNewDm : handleHomeAdd}
                        onMenu={
                          timeSorted
                            ? undefined
                            : item.itemKey === HOME_ROOMS_CATEGORY
                              ? openRoomsMenu
                              : item.itemKey === HOME_DMS_CATEGORY
                                ? openDmsMenu
                                : undefined
                        }
                      />
                    </SortableHeaderRow>
                  ) : item.kind === 'dm' ? (
                    <SortableRoomRow
                      roomId={item.entry.roomId}
                      disabled={timeSorted || item.entry.room.isArchived}
                    >
                      <DmListItem
                        entry={item.entry}
                        isActive={currentRoomId === item.entry.roomId}
                        hasActiveCall={callParticipantsByRoom.has(item.entry.roomId)}
                        isInCall={callUi.roomId === item.entry.roomId}
                        organize
                        onSelect={selectRoom}
                      />
                    </SortableRoomRow>
                  ) : (
                    <SortableRoomRow
                      roomId={item.entry.roomId}
                      disabled={timeSorted || item.entry.room.isArchived}
                    >
                      <RoomListItem
                        entry={item.entry}
                        isActive={currentRoomId === item.entry.roomId}
                        hasActiveCall={
                          callParticipantsByRoom.has(item.entry.roomId) && !item.entry.hasVoiceRoom
                        }
                        isInCall={callUi.roomId === item.entry.roomId}
                        voiceMembers={callParticipantsByRoom.get(item.entry.roomId)}
                        canMoveVoiceUsers={canMoveVoiceUsersFrom(item.entry.roomId)}
                        compactVoice={item.compact}
                        onSelect={selectRoom}
                        onOpenChat={openVoiceChat}
                        onOpenChatOnly={openChatOnly}
                      />
                    </SortableRoomRow>
                  )}
                </div>
              );
            })}
          </div>
        </RoomReorderProvider>
      </div>
    );
  };

  const renderDmList = () => {
    if (homeLoading && dms.length === 0) return renderSkeletonList();
    if (dmRows.length === 0) {
      return (
        <div ref={roomListRef} className={css.roomList}>
          <div className={css.emptyList}>
            {loadingDmFriends
              ? t('common.loading')
              : dmFilterActive && dms.length > 0
                ? t('nav.noMatches')
                : t('nav.noDms')}
          </div>
        </div>
      );
    }
    return (
      <div ref={roomListRef} className={css.roomList}>
        <div style={{ height: dmVirtualizer.getTotalSize(), position: 'relative' }}>
          {dmVirtualizer.getVirtualItems().map((virtualRow) => {
            const row = dmRows[virtualRow.index];
            return (
              <div
                key={virtualRow.key}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  height: `${virtualRow.size}px`,
                  transform: `translateY(${virtualRow.start}px)`,
                }}
              >
                {row.kind === 'archived' ? (
                  <HomeCategoryHeader
                    label={`${t('room.archived')} (${row.count})`}
                    isClosed={!archivedOpen}
                    onToggle={toggleArchived}
                  />
                ) : (
                  <DmListItem
                    entry={row.entry}
                    isActive={currentRoomId === row.entry.roomId}
                    hasActiveCall={callParticipantsByRoom.has(row.entry.roomId)}
                    isInCall={callUi.roomId === row.entry.roomId}
                    onSelect={selectRoom}
                  />
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div
      className={css.roomListPanel}
      style={sidebarOverlay ? undefined : { width: `${roomListWidth}px` }}
    >
      {!sidebarOverlay && (
        <PanelResizer
          edge="end"
          width={roomListWidth}
          onWidthChange={setRoomListWidth}
          defaultWidth={ROOM_LIST_WIDTH_DEFAULT}
          min={ROOM_LIST_WIDTH_MIN}
          max={ROOM_LIST_WIDTH_MAX}
        />
      )}
      {isSpaceView && spaceBanner && (
        <SpaceBannerView client={client} banner={spaceBanner} className={bannerCss.headerBanner} />
      )}
      <header className={css.roomHeader}>
        <Tooltip content={headerLabel}>
          <h2 className={css.roomHeaderTitle}>
            <span className={css.roomHeaderLabel}>{headerLabel}</span>
          </h2>
        </Tooltip>
        <div className={css.roomHeaderActions}>
          {sidebarView === 'space' && currentSpaceEntry ? (
            <IconButton
              size="sm"
              tooltip={t('common.menu')}
              aria-label={t('common.menu')}
              onClick={handleSpaceMenu}
              {...spaceMenuTrigger}
            >
              <DotsThreeVerticalIcon size={16} weight="bold" />
            </IconButton>
          ) : isDmView ? (
            <IconButton
              size="sm"
              ref={viewMenuButtonRef}
              tooltip={t('common.menu')}
              aria-label={t('common.menu')}
              onClick={handleDmsMenu}
              {...dmMenuTrigger}
            >
              <DotsThreeVerticalIcon size={16} weight="bold" />
            </IconButton>
          ) : (
            <IconButton
              size="sm"
              ref={viewMenuButtonRef}
              tooltip={t('common.menu')}
              aria-label={t('common.menu')}
              onClick={handleHomeMenu}
              {...homeMenuTrigger}
            >
              <DotsThreeVerticalIcon size={16} weight="bold" />
            </IconButton>
          )}
        </div>
      </header>

      {isSpaceView && <SpaceUpgradeNotice spaceId={currentSpaceId} />}

      {!isSpaceView && !isDmView && (
        <div className={css.homeLinks}>
          <button
            type="button"
            className={location.pathname === '/' ? css.homeLinkActive : css.homeLink}
            aria-current={location.pathname === '/' ? 'page' : undefined}
            onClick={() => {
              setDrawerOpen(false);
              navigate('/', { state: { sidebarView: 'home', currentSpaceId: null } });
            }}
          >
            <HouseIcon size={18} weight={location.pathname === '/' ? 'fill' : 'regular'} />
            <span className={css.homeLinkLabel}>{t('nav.home')}</span>
          </button>
          <button
            type="button"
            className={onFriendsPage ? css.homeLinkActive : css.homeLink}
            aria-current={onFriendsPage ? 'page' : undefined}
            onClick={() => {
              setDrawerOpen(false);
              navigate('/friends', { state: { sidebarView: 'home', currentSpaceId: null } });
            }}
          >
            <UsersIcon size={18} weight={onFriendsPage ? 'fill' : 'regular'} />
            <span className={css.homeLinkLabel}>{t('friends.title')}</span>
            {friendRequestCount > 0 && (
              <span
                className={css.homeLinkBadge}
                aria-label={`${t('friends.requestsHeading')}: ${friendRequestCount}`}
              >
                {friendRequestCount > 99 ? '99+' : friendRequestCount}
              </span>
            )}
          </button>
        </div>
      )}

      {showDmFilter && (
        <div className={css.dmFilterBar}>
          <div className={css.dmFilterRow}>
            <div className={css.dmFilterField}>
              <MagnifyingGlassIcon size={14} className={css.dmFilterSearchIcon} aria-hidden />
              <input
                ref={dmSearchRef}
                type="search"
                className={css.dmFilterSearch}
                value={dmQuery}
                onChange={(e) => setDmQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
                  e.preventDefault();
                  e.stopPropagation();
                  closeDmSearch();
                  viewMenuButtonRef.current?.focus();
                }}
                placeholder={t('room.dm.directMessages')}
                aria-label={t('room.dm.directMessages')}
              />
              <button
                type="button"
                className={css.dmFilterClear}
                aria-label={t('common.close')}
                title={t('common.close')}
                onClick={() => {
                  closeDmSearch();
                  viewMenuButtonRef.current?.focus();
                }}
              >
                <XIcon size={12} weight="bold" />
              </button>
            </div>
            <button
              type="button"
              className={dmFilter === 'all' ? css.dmFilterButton : css.dmFilterButtonActive}
              aria-label={dmFilter === 'all' ? t('explore.filterLabel') : undefined}
              title={t('explore.filterLabel')}
              aria-haspopup="menu"
              onClick={openDmFilterMenu}
              {...dmFilterMenuTrigger}
            >
              <FunnelIcon size={16} weight={dmFilter === 'all' ? 'regular' : 'fill'} />
              {dmFilter !== 'all' && (
                <span className={css.dmFilterButtonLabel}>{t(DM_FILTER_LABEL_KEYS[dmFilter])}</span>
              )}
            </button>
          </div>
          {mergedDmFilterEmpty && (
            <p className={css.dmFilterEmpty}>
              {loadingDmFriends ? t('common.loading') : t('nav.noMatches')}
            </p>
          )}
        </div>
      )}

      {isDmView ? renderDmList() : isSpaceView ? renderSpaceList() : renderHomeList()}

      <div ref={bottomDockRef} className={css.bottomDock}>
        <CallBar />
        <UserPanel />
      </div>
      {voicePreviewId && client && (
        <VoiceJoinSheet
          client={client}
          roomId={voicePreviewId}
          onClose={() => setVoicePreviewId(null)}
          onJoin={() => {
            onVoiceJoin(voicePreviewId);
            setVoicePreviewId(null);
          }}
        />
      )}
    </div>
  );
}
