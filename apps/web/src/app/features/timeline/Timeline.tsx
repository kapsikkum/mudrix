import {
  useRef,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useLayoutEffect,
  type ComponentProps,
} from 'react';
import { useNavigate } from 'react-router-dom';
import type { MudrixClient } from '@mudrix/core';
import {
  ArrowUpIcon,
  CaretDownIcon,
  UploadIcon,
  ChatTeardropTextIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { formatUserId, getRoomDisplayName, isDmRoom } from '@/util/matrix';
import { distanceFromBottom, distanceFromTop, scrollToBottom } from '@/util/dom';
import {
  useRoom,
  useRoomDetails,
  useRoomSettings,
  useTimeline as useLiveTimeline,
} from '@/app/data';
import { shortcutKey } from '@/app/features/keyboardShortcuts/keyEvents';
import {
  editMessageAtom,
  emojiPickerAtom,
  mediaPanelOpenAtom,
  threadsPanelViewAtom,
  optimisticRedactedIdsAtom,
  optimisticEditBodiesAtom,
  reportMessageAtom,
  callUiAtom,
  callActionsAtom,
  isInCallAtom,
  roomSearchAtom,
  roomSearchResultsAtom,
  roomMessageSearcherAtom,
  globalSearchOpenAtom,
  pendingEventJumpAtom,
  composerDraftKey,
} from '@/app/store/atoms';
import { OutgoingMessages } from './composer/OutgoingMessages';
import { useOutbox } from './composer/outbox';
import { useMessageLayout } from '@/app/hooks/useMessageLayout';
import type { RoomMessageMatch } from '@/app/store/atoms';
import { useRoomReceipts } from '@/app/hooks/useRoomReceipts';
import { placeReceipts } from './placeReceipts';
import type { ReceiptUser } from '@/app/hooks/useRoomReceipts';
import { sendReadReceiptsAtom } from '@/app/store/atoms/settings';
import { markRoomAsRead } from '@/app/pages/client/markAsRead';
import { useTimeline, itemContainsEvent, buildItems } from '@/app/hooks/useTimeline';
import type { TimelineItem } from '@/app/hooks/useTimeline';
import { isServerEventId, roomHasUnread } from './readReceipt';
import { useDividerLeaves } from './useDividerLeaves';
import { useTimelineReadReceipts } from './useTimelineReadReceipts';
import { isAppVisible } from '@/bridge/windowActivity';
import { itemMatchesQuery, useSearch } from '@/app/hooks/useSearch';
import { useToast } from '@/app/hooks/useToast';
import { useConfirm } from '@/app/hooks/useConfirm';
import { useWidgets } from '@/app/hooks/useWidgets';
import { useVirtualPaginator } from '@/app/hooks/useVirtualPaginator';
import { MessageSkeletonList } from './MessageSkeleton';
import { ROW_KEY_ATTR, useTimelineScrollAnchor } from './useTimelineScrollAnchor';
import { TimelinePinState } from './scrollPin';
import { SearchResults } from './SearchResults';
import { useRoomServerSearch } from '@/app/hooks/useRoomServerSearch';
import * as searchCss from './SearchResults.css';
import {
  UndecryptableCollapse,
  UndecryptableFold,
  UndecryptableHistoryNotice,
} from './message/UndecryptableMessage';
import {
  UNDECRYPTABLE_RUN_THRESHOLD,
  computeUndecryptableRuns,
  expandedUndecryptableRoomsAtom,
} from './message/undecryptable';
import { useMessageHover } from './useMessageHover';
import {
  getIntersectionObserverEntry,
  useIntersectionObserver,
} from '@/app/hooks/useIntersectionObserver';
import { DecryptionGate, Message } from './message';
import { toggleReaction } from './message/reactions';
import { editStateFor, publishTimelineEntries } from './message/editNavigation';
import {
  TimelineEntriesContext,
  entryBody,
  entryEventId,
  rowEvents,
  type EventEntry,
} from './message/entry';
import { useLoadedMembers } from './message/members';
import { RoomMediaViewerProvider } from './message/RoomMediaViewer';
import { MemberSummaryCollapse, MemberSummaryLine } from './message/memberSummary';
import { LiveLocationBar } from './message/LiveLocation';
import { Composer } from './composer';
import { RoomHeader } from './RoomHeader';
import { getErrorMessage } from '@/util/error';
import { AudioPlaybacks, AudioPlaybacksContext } from '@/app/hooks/useAudioPlayback';
import { ImagePacksProvider } from '@/app/hooks/useImagePacks';
import { Tooltip } from '@/app/components/Tooltip';
import * as css from './Timeline.css';
import { useFileDrop } from './useFileDrop';
import { createDropDeduplicator } from '@/util/fileDrop';
import { scrollBehavior } from '@/app/hooks/useReducedMotion';

interface Props {
  client: MudrixClient;
  roomId: string;
  hideHeader?: boolean;
}

const EMPTY_RECEIPTS: ReceiptUser[] = [];
const PAGINATION_LIMIT = 80;
/** Pages in a row that may load without adding a message before the timeline stops refilling */
const MAX_EMPTY_REFILLS = 5;
/** How close to the bottom of older messages scrolling loads newer ones */
const AT_SCROLL_END_PX = 16;
const INITIAL_SKELETON_ROWS = 14;
const BACK_SKELETON_ROWS = 4;
const FRONT_SKELETON_ROWS = 4;
/** Least time between two pages of unreadable history loaded by scrolling up at the top. */
const MANUAL_BACKFILL_INTERVAL_MS = 1500;
const EMPTY_SEARCH_ITEMS: TimelineItem[] = [];
const NO_EXPANDED_GROUPS: ReadonlySet<string> = new Set();

type LinePosition = 'above' | 'visible' | 'below' | null;

function UnreadDivider({
  onDismiss,
  onPassed,
  onPosition,
  leaving,
  label,
  dismissLabel,
}: {
  onDismiss: () => void;
  onPassed: () => void;
  onPosition: (position: LinePosition) => void;
  leaving: boolean;
  label: string;
  dismissLabel: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const hasBeenVisibleRef = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        const above = entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0);
        onPosition(entry.isIntersecting ? 'visible' : above ? 'above' : 'below');
        if (entry.isIntersecting) {
          hasBeenVisibleRef.current = true;
        } else if (hasBeenVisibleRef.current && above) {
          // Divider has scrolled above the viewport - dismiss
          onPassed();
        }
      },
      { root: el.closest(`.${css.timelineContainer}`), threshold: 0 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [onPassed, onPosition]);
  useEffect(() => () => onPosition(null), [onPosition]);

  return (
    <div ref={ref} className={`${css.unreadDivider} ${leaving ? css.unreadDividerLeaving : ''}`}>
      <div className={css.unreadDividerLines} />
      <span className={css.unreadDividerLabel}>{label}</span>
      <div className={css.unreadDividerRight}>
        <div className={css.unreadDividerLines} />
        <button
          type="button"
          className={css.unreadDividerDismiss}
          onClick={onDismiss}
          aria-label={dismissLabel}
        >
          <XIcon size={12} weight="bold" />
        </button>
      </div>
    </div>
  );
}

const LIVE_KIND = { type: 'main' } as const;

export function Timeline({ client, roomId, hideHeader }: Props) {
  const { t, i18n } = useTranslation();
  const layout = useMessageLayout();
  const toast = useToast();

  const confirmDialog = useConfirm();
  const [, setEditMessage] = useAtom(editMessageAtom);
  const [, setEmojiPicker] = useAtom(emojiPickerAtom);
  const setThreadsPanelView = useSetAtom(threadsPanelViewAtom);
  const setMediaPanelOpen = useSetAtom(mediaPanelOpenAtom);
  const openAllMedia = useCallback(() => setMediaPanelOpen(true), [setMediaPanelOpen]);
  const setReport = useSetAtom(reportMessageAtom);

  const [optimisticRedactedIds, setOptimisticRedactedIds] = useAtom(optimisticRedactedIdsAtom);
  const optimisticEditBodies = useAtomValue(optimisticEditBodiesAtom);

  const pinStateRef = useRef(new TimelinePinState());

  const [expandedGroups, setExpandedGroups] = useState<{
    roomId: string;
    ids: ReadonlySet<string>;
  }>({ roomId, ids: new Set() });
  const expandedMemberGroups =
    expandedGroups.roomId === roomId ? expandedGroups.ids : NO_EXPANDED_GROUPS;
  const setMemberGroupExpanded = useCallback(
    (groupId: string, expand: boolean) => {
      setExpandedGroups((prev) => {
        const ids = new Set(prev.roomId === roomId ? prev.ids : []);
        if (expand) ids.add(groupId);
        else ids.delete(groupId);
        return { roomId, ids };
      });
    },
    [roomId]
  );

  const {
    timeline,
    entries,
    items,
    events,
    buildContext,
    range,
    eventsLength,
    liveTimelineLinked,
    canPaginateForward,
    jumped,
    openAtIndex,
    canPaginateBack,
    rangeAtStart,
    rangeAtEnd,
    isPaginating,
    backfillPaused,
    timelineResetEpoch,
    firstUnreadEventId,
    readUpToEventId,
    clearUnreadDivider,
    unreadStart,
    setRange,
    handlePaginate,
    getEventAtIndex,
    getEventIndex,
    loadEventTimeline,
    setInitialTimeline,
  } = useTimeline(client, roomId, {
    onScrollbackError: (retry) => {
      toast.error(t('timeline.loadFailed'), {
        actionLabel: t('common.retry'),
        onClick: retry,
      });
    },
    optimisticRedactedIds,
    optimisticEditBodies,
    expandedMemberGroups,
    isAtBottom: () => pinStateRef.current.pinned,
    isAtScrollEnd: () => {
      const el = scrollRef.current;
      return !!el && distanceFromBottom(el) <= AT_SCROLL_END_PX;
    },
  });

  // After a jump the window shows older messages; sending and arrow-up editing stay on the
  // live timeline. Around the read marker the room's own timeline sends, and goes live doing so.
  const live = useLiveTimeline(client, roomId, LIVE_KIND, !liveTimelineLinked);
  const liveEntries = liveTimelineLinked ? entries : live.entries;
  const sendTimeline = jumped ? live.timeline : timeline;
  useEffect(() => publishTimelineEntries(roomId, null, liveEntries), [roomId, liveEntries]);

  const entriesById = useMemo(() => {
    const map = new Map<string, EventEntry>();
    // Images grouped into a grid stay findable by their own id (replies, deletes)
    for (const event of events) {
      for (const shown of rowEvents(event)) map.set(entryEventId(shown), shown);
    }
    return map;
  }, [events]);
  const eventsRef = useRef(entriesById);
  eventsRef.current = entriesById;

  const { stickerWidget } = useWidgets(client, roomId);
  const [audioPlaybacks] = useState(() => new AudioPlaybacks());
  useEffect(() => () => audioPlaybacks.stopAll(), [audioPlaybacks, roomId]);
  useEffect(
    () =>
      audioPlaybacks.stopDeleted(
        (id) => optimisticRedactedIds.has(id) || entriesById.get(id)?.content.type === 'redacted'
      ),
    [audioPlaybacks, entriesById, optimisticRedactedIds]
  );

  const callActions = useAtomValue(callActionsAtom);
  const callUi = useAtomValue(callUiAtom);
  const isInCall = useAtomValue(isInCallAtom);
  const callActiveInRoom = callUi.roomId === roomId && isInCall;

  const room = useRoom(roomId);
  const myUserId = client.userId();
  const othersInCall = !!room?.callParticipants.some((userId) => userId !== myUserId);
  const inCallElsewhere = !!room?.inCallElsewhere;

  const handleStartCall = useCallback(
    async (targetRoomId: string, ring: boolean) => {
      if (isInCall && callUi.roomId === targetRoomId) {
        return;
      }
      await callActions?.start(targetRoomId, { voiceOnly: true, presentation: 'room', ring });
    },
    [isInCall, callUi.roomId, callActions]
  );

  const receiptMap = useRoomReceipts(client, roomId, entries);
  const members = useLoadedMembers(roomId);

  const isInvite = room?.isInvite === true;

  const isDm = isDmRoom(room);
  const dmPartnerId = isDm ? (room?.dmUserId ?? null) : null;
  const dmPartnerName = dmPartnerId
    ? (members.get(dmPartnerId)?.displayName ?? formatUserId(dmPartnerId))
    : null;

  const { data: roomSettings } = useRoomSettings(roomId);
  const tombstoneReplacementRoomId = roomSettings?.tombstone?.replacementRoom ?? null;
  const predecessorRoomId = roomSettings?.predecessor ?? null;

  const navigate = useNavigate();

  const [joiningReplacement, setJoiningReplacement] = useState(false);
  const replacedRoom = useRoom(tombstoneReplacementRoomId);
  const isInReplacement = !!replacedRoom && !replacedRoom.isInvite;

  const handleJoinReplacement = useCallback(async () => {
    if (!tombstoneReplacementRoomId) return;
    setJoiningReplacement(true);
    try {
      const joined = await client.joinUpgradedRoom(roomId);
      navigate(`/r/${encodeURIComponent(joined)}`);
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setJoiningReplacement(false);
    }
  }, [tombstoneReplacementRoomId, roomId, client, navigate, toast]);

  const handleOpenReplacement = useCallback(() => {
    if (!tombstoneReplacementRoomId) return;
    navigate(`/r/${encodeURIComponent(tombstoneReplacementRoomId)}`);
  }, [tombstoneReplacementRoomId, navigate]);

  const handleOpenPredecessor = useCallback(() => {
    if (!predecessorRoomId) return;
    navigate(`/r/${encodeURIComponent(predecessorRoomId)}`);
  }, [predecessorRoomId, navigate]);

  const getSearchItems = useMemo(() => {
    let cache: TimelineItem[] | null = null;
    return () => {
      if (!client || !roomId) return EMPTY_SEARCH_ITEMS;
      cache ??= buildItems(
        events,
        buildContext,
        t,
        i18n.language,
        optimisticRedactedIds,
        optimisticEditBodies,
        { prevEvent: undefined }
      );
      return cache;
    };
  }, [
    i18n.language,
    t,
    optimisticRedactedIds,
    optimisticEditBodies,
    events,
    client,
    roomId,
    buildContext,
  ]);
  const roomSearchOpen = useAtomValue(roomSearchAtom)?.roomId === roomId;
  const searchItems = useMemo(
    () => (roomSearchOpen ? getSearchItems() : EMPTY_SEARCH_ITEMS),
    [roomSearchOpen, getSearchItems]
  );

  const {
    search,
    filteredItems,
    activeItemIndex,
    setQuery,
    goToNext,
    goToPrev,
    clear: clearSearch,
    isSearching,
  } = useSearch(searchItems);

  // Unencrypted rooms are searched on the homeserver, which can page through every message;
  // encrypted ones can only be matched against what this device has loaded.
  const serverSearchEnabled = isSearching && room?.isEncrypted === false;
  const serverSearch = useRoomServerSearch(client, roomId, search.query, serverSearchEnabled);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const atBottomAnchorRef = useRef<HTMLElement>(null);
  const [atBottom, setAtBottom] = useState(true);
  const atLiveEndRef = useRef(liveTimelineLinked && rangeAtEnd);
  atLiveEndRef.current = liveTimelineLinked && rangeAtEnd;
  const handlePaginateRef = useRef(handlePaginate);
  handlePaginateRef.current = handlePaginate;

  const reserveRef = useRef<HTMLDivElement>(null);
  const showHistoryNotice = !isSearching && backfillPaused && canPaginateBack && rangeAtStart;
  const hasOlder = !isSearching && !showHistoryNotice && (canPaginateBack || !rangeAtStart);

  // Keeps the view steady while messages load and row heights settle after first paint (images and
  // previews loading, replies fetched, decryption finishing). The container turns native scroll
  // anchoring off, so this does it.
  const { registerRow, markPinned, releasePin, isPinned } = useTimelineScrollAnchor(
    scrollRef,
    useCallback(() => atLiveEndRef.current, []),
    !isInvite,
    bodyRef,
    pinStateRef.current,
    reserveRef,
    hasOlder && eventsLength > 0
  );
  const showScrollBtn = !atBottom && !isSearching;

  const scrollToBottomRef = useRef({
    count: 0,
    smooth: true,
  });
  const forceScrollToBottomRef = useRef({
    count: 0,
    smooth: false,
  });

  const { getItems, scrollToItem, observeBackAnchor, observeFrontAnchor, checkAnchors } =
    useVirtualPaginator({
      count: eventsLength,
      limit: PAGINATION_LIMIT,
      range,
      onRangeChange: setRange,
      getScrollElement: useCallback(() => scrollRef.current, []),
      getItemElement: useCallback(
        (index: number) =>
          (scrollRef.current?.querySelector(`[data-message-item="${index}"]`) as HTMLElement) ??
          undefined,
        []
      ),
      onEnd: useCallback(
        (back: boolean) => {
          handlePaginate(back);
        },
        [handlePaginate]
      ),
    });

  // A page of thread replies or hidden events can add nothing to the screen, leaving the end
  // anchor in view without a scroll to notice it: keep loading until messages show, a few times
  const refillRef = useRef({ roomId, length: 0, empty: 0 });
  useEffect(() => {
    const refill = refillRef.current;
    if (refill.roomId !== roomId) Object.assign(refill, { roomId, length: 0, empty: 0 });
    if (isPaginating) {
      refill.length = eventsLength;
      return undefined;
    }
    refill.empty = eventsLength > refill.length ? 0 : refill.empty + 1;
    refill.length = eventsLength;
    if (refill.empty > MAX_EMPTY_REFILLS) return undefined;
    const frame = requestAnimationFrame(checkAnchors);
    return () => cancelAnimationFrame(frame);
  }, [roomId, isPaginating, eventsLength, checkAnchors]);

  const latestEventId = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) {
      // A grid's newest image is its last one, not the first that carries the grid
      const shown = rowEvents(events[i]);
      for (let j = shown.length - 1; j >= 0; j--) {
        const id = shown[j].eventId;
        // A local echo has no server id yet; a receipt for it is refused, and the previous event
        // is the newest one the server can be read up to.
        if (isServerEventId(id)) return id;
      }
    }
    return null;
  }, [events]);
  const [unreadSeen, setUnreadSeen] = useState(false);
  const { leaving: dividerLeaving, noteRead } = useDividerLeaves({
    roomId,
    dividerId: firstUnreadEventId,
    seen: unreadSeen,
    onGone: clearUnreadDivider,
  });
  const sendReadReceiptIfDue = useTimelineReadReceipts({
    client,
    roomId,
    timeline: liveTimelineLinked ? timeline : null,
    latestEventId,
    roomUnread: roomHasUnread(room),
    getScrollElement: useCallback(() => scrollRef.current, []),
    isAtLiveEnd: useCallback(() => atLiveEndRef.current, []),
    onRead: noteRead,
  });

  useEffect(() => {
    // The receipt hook decides from the live scroll geometry whether the newest event is on
    // screen, so a stale intersection flag cannot swallow the receipt for a new message.
    if (items.length > 0) sendReadReceiptIfDue();
  }, [items, sendReadReceiptIfDue]);

  const tryAutoMarkAsRead = useCallback(() => {
    requestAnimationFrame(() => sendReadReceiptIfDue());
  }, [sendReadReceiptIfDue]);

  const atBottomDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const debounceSetAtBottom = useCallback((entry: IntersectionObserverEntry) => {
    if (entry.isIntersecting) {
      if (atBottomDebounceRef.current !== null) {
        clearTimeout(atBottomDebounceRef.current);
        atBottomDebounceRef.current = null;
      }
      return;
    }
    if (atBottomDebounceRef.current !== null) return;
    atBottomDebounceRef.current = setTimeout(() => {
      atBottomDebounceRef.current = null;
      setAtBottom(false);
    }, 1000);
  }, []);

  useIntersectionObserver(
    useCallback(
      (entries: IntersectionObserverEntry[]) => {
        const target = atBottomAnchorRef.current;
        if (!target) return;
        const targetEntry = getIntersectionObserverEntry(target, entries);
        if (targetEntry) {
          debounceSetAtBottom(targetEntry);
          if (targetEntry.isIntersecting && atLiveEndRef.current) {
            setAtBottom(true);
            if (isAppVisible()) {
              tryAutoMarkAsRead();
            }
          }
        }
      },
      [debounceSetAtBottom, tryAutoMarkAsRead]
    ),
    useCallback(
      () => ({
        root: scrollRef.current,
        rootMargin: '100px',
      }),
      []
    ),
    useCallback(() => atBottomAnchorRef.current, [])
  );

  const [flashEventId, setFlashEventId] = useState<string | null>(null);

  const [focusItem, setFocusItem] = useState<{ index: number; scrollTo: boolean } | undefined>();

  const jumpInTimeline = useCallback(
    async (eventId: string, flash: boolean = true) => {
      releasePin();
      const absIndex = getEventIndex(eventId);
      if (typeof absIndex === 'number') {
        scrollToItem(absIndex, {
          behavior: scrollBehavior() === 'smooth' ? 'smooth' : 'auto',
          align: 'center',
          stopInView: true,
        });
        if (flash) {
          setFlashEventId(eventId);
          setTimeout(() => setFlashEventId(null), 1600);
        }
        return;
      }
      setAtBottom(false);
      loadEventTimeline(
        eventId,
        (idx) => {
          setAtBottom(false);
          setFocusItem({ index: idx, scrollTo: true });
          if (flash) {
            setFlashEventId(eventId);
            setTimeout(() => setFlashEventId(null), 1600);
          }
        },
        () => {}
      );
    },
    [getEventIndex, scrollToItem, loadEventTimeline, releasePin]
  );

  const [pendingJump, setPendingJump] = useAtom(pendingEventJumpAtom);
  const [roomSearch, setRoomSearch] = useAtom(roomSearchAtom);

  /** From the list of matches it goes back to the whole chat first */
  const handleJumpToEvent = useCallback(
    async (eventId: string, flash?: boolean) => {
      if (isSearching) {
        setRoomSearch(null);
        setPendingJump({ roomId, eventId });
        return;
      }
      await jumpInTimeline(eventId, flash);
    },
    [isSearching, setRoomSearch, setPendingJump, roomId, jumpInTimeline]
  );

  useEffect(() => {
    if (!pendingJump || pendingJump.roomId !== roomId) return;
    const timer = setTimeout(() => {
      setPendingJump(null);
      void handleJumpToEvent(pendingJump.eventId);
    }, 0);
    return () => clearTimeout(timer);
  }, [pendingJump, roomId, handleJumpToEvent, setPendingJump]);

  useLayoutEffect(() => {
    if (focusItem?.scrollTo) {
      scrollToItem(focusItem.index, {
        behavior: 'instant',
        align: 'center',
        stopInView: true,
      });
    }
    const timer = setTimeout(() => {
      setFocusItem((current) => (current === focusItem ? undefined : current));
    }, 2000);
    return () => clearTimeout(timer);
  }, [focusItem, scrollToItem]);

  const [unreadLine, setUnreadLine] = useState<LinePosition>(null);
  useEffect(() => () => setUnreadSeen(false), [roomId]);
  const handleUnreadLine = useCallback((position: LinePosition) => {
    setUnreadLine(position);
    if (position === 'visible') setUnreadSeen(true);
  }, []);
  const unreadIndex = unreadStart?.eventId ? getEventIndex(unreadStart.eventId) : undefined;
  const unreadAbove = unreadLine
    ? unreadLine === 'above'
    : unreadIndex !== undefined
      ? unreadIndex < range.start
      : events.length > 0 && events[0].timestamp > (unreadStart?.timestamp ?? 0);
  const showUnreadBar = !!unreadStart && !unreadSeen && !isSearching && unreadAbove;

  const handleJumpToUnread = useCallback(async () => {
    // The open timeline still knows where the unread messages started; one opened now would not
    const eventId =
      unreadStart?.eventId ?? (await timeline?.showUnread().catch(() => null)) ?? null;
    if (eventId) await handleJumpToEvent(eventId, false);
    else toast.error(t('timeline.loadFailed'));
  }, [timeline, unreadStart, handleJumpToEvent, toast, t]);

  const sendReadReceipts = useAtomValue(sendReadReceiptsAtom);
  const handleDismissUnread = useCallback(() => {
    setUnreadSeen(true);
    void markRoomAsRead(client, roomId, sendReadReceipts);
  }, [client, roomId, sendReadReceipts]);

  const handleJumpToLatest = useCallback(() => {
    setInitialTimeline();
    forceScrollToBottomRef.current.count += 1;
    forceScrollToBottomRef.current.smooth = false;
  }, [setInitialTimeline]);

  const handleSearchClose = useCallback(() => {
    clearSearch();
    handleJumpToLatest();
  }, [clearSearch, handleJumpToLatest]);

  const handleSearchResultJump = useCallback(
    (result: { eventId: string }) => {
      clearSearch();
      // Let the regular timeline render again before scrolling/loading around the event.
      setTimeout(() => void jumpInTimeline(result.eventId), 50);
    },
    [clearSearch, jumpInTimeline]
  );

  const setRoomSearchResults = useSetAtom(roomSearchResultsAtom);
  const setGlobalSearchOpen = useSetAtom(globalSearchOpenAtom);
  const searchQueryForRoom = roomSearch?.roomId === roomId ? roomSearch.query : null;
  const searchOpenRef = useRef(false);
  useEffect(() => {
    if (searchQueryForRoom !== null) {
      searchOpenRef.current = true;
      setQuery(searchQueryForRoom);
    } else if (searchOpenRef.current) {
      searchOpenRef.current = false;
      handleSearchClose();
    }
  }, [searchQueryForRoom, setQuery, handleSearchClose]);

  useEffect(() => {
    if (searchQueryForRoom === null) return;
    setRoomSearchResults({
      roomId,
      matchCount: serverSearchEnabled
        ? serverSearch.hits.length
        : isSearching
          ? search.matchIndices.length
          : 0,
      activeMatch: serverSearchEnabled ? 0 : search.activeMatch,
      next: goToNext,
      prev: goToPrev,
      showNav: !serverSearchEnabled,
    });
  }, [
    searchQueryForRoom,
    roomId,
    isSearching,
    serverSearchEnabled,
    serverSearch.hits.length,
    search.matchIndices.length,
    search.activeMatch,
    goToNext,
    goToPrev,
    setRoomSearchResults,
  ]);

  const setMessageSearcher = useSetAtom(roomMessageSearcherAtom);
  useEffect(() => {
    setMessageSearcher({
      roomId,
      find: (query, limit) => {
        const matches: RoomMessageMatch[] = [];
        let total = 0;
        const allItems = getSearchItems();
        for (let i = allItems.length - 1; i >= 0; i--) {
          const item = allItems[i];
          if (!itemMatchesQuery(item, query)) continue;
          total++;
          if (matches.length < limit) {
            matches.push({
              eventId: item.eventId,
              sender: item.senderId,
              senderName: item.senderName,
              senderAvatar: item.senderAvatar,
              personaAccountName: item.personaAccountName,
              body: entryBody(item.event),
              ts: item.event.timestamp,
            });
          }
        }
        return { matches, total };
      },
      jumpTo: (eventId) => void handleJumpToEvent(eventId),
    });
  }, [roomId, getSearchItems, handleJumpToEvent, setMessageSearcher]);
  useEffect(
    () => () => setMessageSearcher((prev) => (prev?.roomId === roomId ? null : prev)),
    [roomId, setMessageSearcher]
  );

  useEffect(
    () => () => {
      setRoomSearch((prev) => (prev?.roomId === roomId ? null : prev));
      setRoomSearchResults((prev) => (prev?.roomId === roomId ? null : prev));
    },
    [roomId, setRoomSearch, setRoomSearchResults]
  );

  const epoch = timelineResetEpoch;
  const initialScrollDoneRef = useRef(false);
  useLayoutEffect(() => {
    if (initialScrollDoneRef.current) return;
    if (epoch === 0) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl) return;
    if (eventsLength === 0) return;
    initialScrollDoneRef.current = true;
    // The core says where to open: at the first unread message when enough of them wait, else at
    // the bottom
    if (openAtIndex !== null) {
      const readIndex = readUpToEventId ? getEventIndex(readUpToEventId) : undefined;
      const absIndex = readIndex ?? (openAtIndex === -1 ? undefined : openAtIndex);
      if (typeof absIndex === 'number') {
        releasePin();
        scrollToItem(absIndex, {
          behavior: 'instant',
          align: 'start',
          stopInView: true,
        });
        return;
      }
    }
    markPinned();
    scrollToBottom(scrollEl, 'instant');
  }, [
    epoch,
    eventsLength,
    openAtIndex,
    readUpToEventId,
    scrollToItem,
    getEventIndex,
    markPinned,
    releasePin,
  ]);

  // Reading on past the messages around the read marker reaches the live timeline: show its
  // newest messages
  const showsLiveRef = useRef(liveTimelineLinked);
  useEffect(() => {
    const wasLive = showsLiveRef.current;
    showsLiveRef.current = liveTimelineLinked;
    if (liveTimelineLinked && !wasLive && !jumped) handleJumpToLatest();
  }, [liveTimelineLinked, jumped, handleJumpToLatest]);

  // At the very bottom of older messages the end anchor can stay in view, so scrolling there
  // loads newer ones too
  const hasEvents = eventsLength > 0;
  useEffect(() => {
    const scrollEl = scrollRef.current;
    if (!scrollEl || !hasEvents) return;
    const onScroll = () => {
      if (atLiveEndRef.current) return;
      if (distanceFromBottom(scrollEl) <= AT_SCROLL_END_PX) void handlePaginateRef.current(false);
    };
    scrollEl.addEventListener('scroll', onScroll, { passive: true });
    return () => scrollEl.removeEventListener('scroll', onScroll);
  }, [hasEvents]);

  const scrollToBottomCount = scrollToBottomRef.current.count;
  const forceScrollToBottom = forceScrollToBottomRef.current.count > 0;
  useLayoutEffect(() => {
    if (forceScrollToBottom) {
      const forceSmooth = forceScrollToBottomRef.current.smooth;
      forceScrollToBottomRef.current.count = 0;
      const scrollEl = scrollRef.current;
      if (scrollEl) {
        markPinned(forceSmooth);
        scrollToBottom(scrollEl, forceSmooth ? 'smooth' : 'instant');
      }
      return;
    }
    if (scrollToBottomCount > 0) {
      if (!isPinned() || !atLiveEndRef.current) return;
      const scrollEl = scrollRef.current;
      if (scrollEl) {
        markPinned(scrollToBottomRef.current.smooth);
        scrollToBottom(scrollEl, scrollToBottomRef.current.smooth ? 'smooth' : 'instant');
      }
    }
  }, [forceScrollToBottom, scrollToBottomCount, items, markPinned, isPinned]);

  const liveIdsRef = useRef(new Set<string>());
  const lastEventRef = useRef<string | null>(null);
  const liveArrival = useMemo(() => {
    const prevLast = lastEventRef.current;
    // An image added to the grid at the bottom arrives inside it, not as a row of its own
    const lastRow = events[events.length - 1];
    const lastShown = lastRow ? rowEvents(lastRow) : [];
    const newest = lastShown[lastShown.length - 1];
    const last = newest?.id ?? null;
    lastEventRef.current = last;
    if (!prevLast || !last || !newest || prevLast === last) return null;
    const prevIndex = events.findIndex((e) => rowEvents(e).some((shown) => shown.id === prevLast));
    if (prevIndex === -1) return null;
    for (let i = prevIndex + 1; i < events.length; i++) liveIdsRef.current.add(events[i].id);
    return newest;
  }, [events]);

  useLayoutEffect(() => {
    if (!liveArrival) return;
    // What you send is always shown, also when you had scrolled up
    const justSent = liveArrival.isOwn && liveArrival.eventId === null;
    if (justSent && !atLiveEndRef.current) {
      handleJumpToLatest();
      return;
    }
    if (justSent) markPinned();
    if (isPinned() && atLiveEndRef.current) {
      if (isAppVisible()) {
        requestAnimationFrame(() => sendReadReceiptIfDue());
      }
      const scrollEl = scrollRef.current;
      if (scrollEl) scrollToBottom(scrollEl, 'instant');
    }
  }, [liveArrival, sendReadReceiptIfDue, isPinned, markPinned, handleJumpToLatest]);

  // Files on their way count as sent: go to them too, once per message
  const outgoing = useOutbox(composerDraftKey(roomId));
  const newestOutgoing = outgoing.at(-1)?.id ?? null;
  const shownOutgoingRef = useRef(newestOutgoing);
  useLayoutEffect(() => {
    if (newestOutgoing === shownOutgoingRef.current) return;
    shownOutgoingRef.current = newestOutgoing;
    if (!newestOutgoing) return;
    if (!atLiveEndRef.current) {
      handleJumpToLatest();
      return;
    }
    markPinned();
    if (scrollRef.current) scrollToBottom(scrollRef.current, 'instant');
  }, [newestOutgoing, markPinned, handleJumpToLatest]);

  // Regaining focus and becoming visible again are handled by useTimelineReadReceipts, so a
  // receipt is sent even when the message arrived while the tab was in the background.

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && shortcutKey(e) === 'f') {
        e.preventDefault();
        setGlobalSearchOpen(false);
        setRoomSearch((prev) => ({
          roomId,
          query: prev?.roomId === roomId ? prev.query : '',
          openedAt: Date.now(),
        }));
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [roomId, setRoomSearch, setGlobalSearchOpen]);

  const canPost = useRoomDetails(roomId)?.permissions.sendMessages !== false;
  const [droppedFile, setDroppedFile] = useState<File[] | null>(null);
  // One attachment per drop gesture. The DOM drop and the native drop below report the
  // same files on Linux; the deduplicator holds the DOM files once a native drag is
  // announced and lets the native paths win (see `createDropDeduplicator`).
  const dropDedupRef = useRef(createDropDeduplicator());
  const { isDragging, setDragging, dropProps } = useFileDrop(
    useCallback(
      (files: File[]) => {
        if (canPost && dropDedupRef.current.domDrop(files) === 'emit') setDroppedFile(files);
      },
      [canPost]
    )
  );
  const clearDroppedFile = useCallback(() => setDroppedFile(null), []);

  // Linux desktop: the shell reads the dropped files' native paths itself (CEF
  // reports them, folders included; the shell keeps only readable files). The
  // zone keeps its DOM `dropProps` alongside the native listener below, but the
  // deduplicator emits only one source per gesture: a native drag holds/replaces the
  // DOM files (folders filtered by the shell, held DOM discarded on a folder-only
  // native result), while a backend whose runtime never reports native drops (an
  // unpatched native-Wayland build) attaches through the DOM files alone. See
  // `wayland-drag-drop.patch` in the desktop app.
  useEffect(() => {
    const readPaths = window.desktopAPI?.readFilePaths;
    if (!readPaths) return undefined;
    const dedup = dropDedupRef.current;
    let cancelled = false;
    let stop: (() => void) | undefined;
    void import('@tauri-apps/api/webview')
      .then(({ getCurrentWebview }) =>
        getCurrentWebview().onDragDropEvent((event) => {
          const payload = event.payload;
          if (payload.type === 'enter') {
            dedup.nativeEnter();
            setDragging(true);
          } else if (payload.type === 'leave') {
            dedup.nativeLeave();
            setDragging(false);
          } else if (payload.type === 'drop') {
            dedup.nativeDrop();
            setDragging(false);
            if (payload.paths.length === 0 || !canPost) {
              dedup.nativeResolved([]);
              return;
            }
            void readPaths(payload.paths)
              .then((files) => {
                if (cancelled) return;
                const emit = dedup.nativeResolved(files);
                if (emit) setDroppedFile(emit);
              })
              .catch((error) => {
                if (cancelled) return;
                toast.error(getErrorMessage(error));
                // Fall back to the held DOM files (folder-filtered by `droppedFiles`).
                const fallback = dedup.nativeFailed();
                if (fallback && canPost) setDroppedFile(fallback);
              });
          }
        })
      )
      .then((unlisten) => {
        if (cancelled) unlisten();
        else stop = unlisten;
      })
      .catch(() => {
        // The optional native drag bridge failing to load must not reject the session; browser file
        // drops keep working through `dropProps`.
        if (import.meta.env.DEV) console.warn('Native drag and drop is unavailable');
      });
    return () => {
      cancelled = true;
      dedup.reset();
      stop?.();
    };
  }, [toast, canPost, setDragging]);

  const hover = useMessageHover();

  const [replyTo, setReplyTo] = useState<EventEntry | null>(null);
  const clearReply = useCallback(() => setReplyTo(null), []);

  // Showing the reply strip grows the composer and shrinks the timeline, which can push the
  // replied-to message up under the header. Once that layout has settled, reveal it again
  // (its scroll-margin keeps it clear of the edges).
  useEffect(() => {
    if (!replyTo) return;
    const eventId = entryEventId(replyTo);
    if (!eventId) return;
    const raf = requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector(`[data-event-id="${CSS.escape(eventId)}"]`);
      el?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
    });
    return () => cancelAnimationFrame(raf);
  }, [replyTo]);

  const handleEdit = useCallback(
    (event: EventEntry) => {
      if (event.sendState === 'failed') {
        toast.info(t('timeline.editNotSent'));
        return;
      }
      setEditMessage(editStateFor(event, roomId));
    },
    [roomId, setEditMessage, toast, t]
  );

  const handleDelete = useCallback(
    (event: EventEntry) => {
      const eventId = entryEventId(event);
      confirmDialog({
        title: t('timeline.deleteMessage'),
        confirmLabel: t('common.delete'),
        message: t('timeline.deleteMessageConfirm'),
        danger: true,
      }).then((ok) => {
        if (!ok || !timeline) return;
        setOptimisticRedactedIds((prev) => new Set([...prev, eventId]));

        const clearOptimisticRedacted = () => {
          setOptimisticRedactedIds((prev) => {
            if (!prev.has(eventId)) return prev;
            const next = new Set(prev);
            next.delete(eventId);
            return next;
          });
        };

        timeline.redact(event.itemKey).then(
          () => {
            // Keep the event hidden until the redaction is reflected locally,
            // then drop the optimistic entry so the set doesn't grow unbounded.
            const deadline = Date.now() + 3000;
            const poll = () => {
              const current = eventsRef.current.get(eventId);
              const redacted = !current || current.content.type === 'redacted';
              if (redacted || Date.now() >= deadline) {
                clearOptimisticRedacted();
              } else {
                setTimeout(poll, 200);
              }
            };
            poll();
          },
          (err) => {
            clearOptimisticRedacted();
            toast.error(t('timeline.deleteFailed', { error: getErrorMessage(err) }));
          }
        );
      });
    },
    [timeline, confirmDialog, setOptimisticRedactedIds, toast, t]
  );

  const handleReport = useCallback(
    (event: EventEntry) => {
      const eventId = event.eventId;
      if (!eventId) return;
      new Promise<string | null>((resolve) => {
        setReport({
          open: true,
          roomId,
          eventId,
          senderId: event.sender,
          resolve,
        });
      }).then((reason) => {
        if (reason === null) return;
        client
          .reportEvent(roomId, eventId, reason)
          .catch((err) => toast.error(t('timeline.reportFailed', { error: getErrorMessage(err) })));
      });
    },
    [client, roomId, setReport, toast, t]
  );

  const handleResend = useCallback(
    (event: EventEntry) => {
      timeline?.retrySend(event.itemKey).catch((err) => {
        console.error('[Timeline] resend failed', err);
        toast.error(t('timeline.sendFailed', { error: getErrorMessage(err) }));
      });
    },
    [timeline, toast, t]
  );

  const handleCancel = useCallback(
    (event: EventEntry) => {
      timeline?.redact(event.itemKey).catch((err) => {
        console.error('[Timeline] cancelling the send failed', err);
      });
    },
    [timeline]
  );

  const handleThreadClick = useCallback(
    (event: EventEntry) => {
      if (!event.eventId) return;
      setThreadsPanelView({ type: 'thread', rootEventId: event.eventId });
    },
    [setThreadsPanelView]
  );

  const handleReact = useCallback(
    (event: EventEntry, anchorEl?: HTMLElement) => {
      let anchorRect: { x: number; y: number; width: number; height: number } | null = null;
      if (anchorEl) {
        const r = anchorEl.getBoundingClientRect();
        anchorRect = { x: r.left, y: r.top, width: r.width, height: r.height };
      }
      setEmojiPicker({
        anchor: anchorEl ?? null,
        anchorRect,
        client,
        roomId,
        onPick: async (emoji: string, mxcUrl?: string) => {
          if (!timeline) return;
          try {
            const reactionKey = mxcUrl ?? emoji;
            await toggleReaction(timeline, event, reactionKey);
          } catch (err) {
            toast.error(t('timeline.reactFailedShort', { error: getErrorMessage(err) }));
          }
        },
      });
    },
    [client, roomId, timeline, setEmojiPicker, toast, t]
  );

  // Runs of unreadable messages fold into one row, unless this room was told to show them all.
  const expandedUndecryptableRooms = useAtomValue(expandedUndecryptableRoomsAtom);
  const undecryptableRuns = useMemo(() => computeUndecryptableRuns(items), [items]);
  const showAllUndecryptable = expandedUndecryptableRooms.has(roomId);

  // Older history stopped loading by itself because it was all messages this device cannot read:
  // say so once at the top instead of a skeleton that keeps fetching.
  // First load of a room: nothing to show yet, so reserve a realistic conversation instead of a
  // blank list.
  const showInitialSkeleton = !isSearching && eventsLength === 0 && isPaginating;
  const historyNoticeReason = useMemo(() => {
    const first = events.find((e) => e.content.type === 'unableToDecrypt');
    return first?.content.type === 'unableToDecrypt' ? first.content.reason : null;
  }, [events]);
  const loadOlderManually = useCallback(() => {
    void handlePaginate(true, { manual: true });
  }, [handlePaginate]);

  // While paused, scrolling up at the very top (wheel, swipe, PageUp/Home/ArrowUp) still loads one
  // more page per gesture, at most every MANUAL_BACKFILL_INTERVAL_MS. The time lives in a ref: the
  // notice briefly unmounts while a page lands, which must not reset the limit.
  const lastManualBackfillRef = useRef(0);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !showHistoryNotice) return undefined;
    let touchY: number | null = null;
    const loadIfAtTop = () => {
      if (distanceFromTop(el) > 8) return;
      const now = Date.now();
      if (now - lastManualBackfillRef.current < MANUAL_BACKFILL_INTERVAL_MS) return;
      lastManualBackfillRef.current = now;
      loadOlderManually();
    };
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) loadIfAtTop();
    };
    const onTouchStart = (e: TouchEvent) => {
      touchY = e.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (e: TouchEvent) => {
      const y = e.touches[0]?.clientY;
      if (touchY === null || y === undefined || y - touchY < 40) return;
      touchY = y;
      loadIfAtTop();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'PageUp' || e.key === 'Home' || e.key === 'ArrowUp') loadIfAtTop();
    };
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('keydown', onKeyDown);
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('keydown', onKeyDown);
    };
  }, [showHistoryNotice, loadOlderManually]);

  const itemByEventId = useMemo(() => {
    const map = new Map<string, TimelineItem>();
    for (const item of items) map.set(item.eventId, item);
    return map;
  }, [items]);

  // Where each reader has got to: their actual read receipt. Sending a message is not proof that
  // someone read what came before it, so it must not move their marker: that showed avatars under
  // messages the person had never opened. A reader's marker never sits on their own messages, so
  // the last step moves it back to the last message from someone else.
  const effectiveReceiptMap = useMemo(
    () =>
      placeReceipts(
        items.map((it) => ({
          eventId: it.eventId,
          senderId: it.senderId,
          isSystemMessage: it.isSystemMessage,
          coveredEventIds: it.galleryEvents?.map((e) => entryEventId(e)),
        })),
        receiptMap
      ),
    [items, receiptMap]
  );

  // Your latest message that has actually been sent: the bubble layout marks it Sent until read.
  const lastOwnEventId = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const it = items[i];
      if (it.isOwn && !it.isSending && !it.isFailed) return it.eventId || null;
    }
    return null;
  }, [items]);

  const renderMessage = (timelineItem: TimelineItem, opts: { index?: number } = {}) => {
    const eventId = timelineItem.eventId;
    const isActiveMatch =
      isSearching && activeItemIndex !== null && searchItems[activeItemIndex]?.eventId === eventId;
    const showUnreadDivider =
      !isSearching && !!firstUnreadEventId && itemContainsEvent(timelineItem, firstUnreadEventId);
    const run = isSearching ? undefined : undecryptableRuns.get(eventId);
    const inLongRun = !!run && run.count >= UNDECRYPTABLE_RUN_THRESHOLD;
    const foldedRun = inLongRun && !showAllUndecryptable ? run : undefined;
    const unfoldedRun = inLongRun && showAllUndecryptable ? run : undefined;
    const isLive = liveIdsRef.current.has(timelineItem.event.id);
    const isFlashing = flashEventId !== null && itemContainsEvent(timelineItem, flashEventId);
    const memberSummary =
      !isSearching && timelineItem.event.memberGroup === timelineItem.event.id
        ? timelineItem.event.memberSummary
        : null;
    const memberGroupExpanded = expandedMemberGroups.has(timelineItem.event.id);

    // A gallery's receipts all sit on its first image: the core groups them with it
    const receiptUsers = effectiveReceiptMap.get(eventId) ?? EMPTY_RECEIPTS;

    const animateIn = isLive && !timelineItem.isOwn;
    const itemClass = isActiveMatch ? css.searchMatchActive : animateIn ? css.msgLive : undefined;

    const messageProps = {
      event: timelineItem.event,
      roomId,
      timeline,
      isOwn: timelineItem.isOwn,
      senderId: timelineItem.senderId,
      senderName: timelineItem.senderName,
      senderAvatar: timelineItem.senderAvatar,
      personaAccountName: timelineItem.personaAccountName,
      isGrouped: isSearching || layout === 'compact' ? false : timelineItem.isGrouped,
      isLastOwn: !!eventId && eventId === lastOwnEventId,
      variant: layout,
      isSystemMessage: timelineItem.isSystemMessage,
      isEdited: timelineItem.isEdited,
      isRedacted: timelineItem.isRedacted,
      isPinned: timelineItem.isPinned,
      canEdit: timelineItem.canEdit,
      canRedact: timelineItem.canRedact,
      canPin: timelineItem.canPin,
      canReact: timelineItem.canReact,
      canReply: timelineItem.canReply,
      isDecrypting: timelineItem.isDecrypting,
      isUndecryptable: timelineItem.isUndecryptable,
      isSending: timelineItem.isSending,
      isFailed: timelineItem.isFailed,
      sendError: timelineItem.sendError,
      optimisticBody: timelineItem.optimisticBody,
      galleryEvents: timelineItem.galleryEvents,
      client,
      searchQuery: isSearching ? search.query : '',
      receiptUsers,
      reactionVersion: timelineItem.reactionVersion,
      isFlashing,
      hover,
      onReply: setReplyTo,
      onEdit: handleEdit,
      onDelete: handleDelete,
      onReport: handleReport,
      onReact: handleReact,
      onThreadClick: handleThreadClick,
      onJumpToEvent: handleJumpToEvent,
      onResend: handleResend,
      onCancel: handleCancel,
    } as ComponentProps<typeof Message>;

    return (
      <div
        key={timelineItem.event.id}
        ref={registerRow}
        {...{ [ROW_KEY_ATTR]: timelineItem.event.id }}
        data-event-id={eventId}
        {...(typeof opts.index === 'number' ? { 'data-message-item': String(opts.index) } : {})}
        className={[css.timelineRow, itemClass].filter(Boolean).join(' ')}
      >
        <div
          className={css.dateSeparator}
          style={{ display: timelineItem.showDateSep || isSearching ? undefined : 'none' }}
        >
          {timelineItem.dateSepLabel}
        </div>
        {showUnreadDivider && (
          <UnreadDivider
            onDismiss={() => {
              clearUnreadDivider();
              handleDismissUnread();
            }}
            onPassed={clearUnreadDivider}
            onPosition={handleUnreadLine}
            leaving={dividerLeaving}
            label={t('timeline.unreadMessages')}
            dismissLabel={t('common.markRead')}
          />
        )}
        {foldedRun && !foldedRun.isFirst ? null : foldedRun ? (
          <UndecryptableFold
            client={client}
            roomId={roomId}
            count={foldedRun.count}
            reason={
              timelineItem.event.content.type === 'unableToDecrypt'
                ? timelineItem.event.content.reason
                : null
            }
          />
        ) : memberSummary && !memberGroupExpanded ? (
          <MemberSummaryLine
            summary={memberSummary}
            client={client}
            roomId={roomId}
            onExpand={() => setMemberGroupExpanded(timelineItem.event.id, true)}
          />
        ) : (
          <>
            {memberSummary && (
              <MemberSummaryCollapse
                onCollapse={() => setMemberGroupExpanded(timelineItem.event.id, false)}
              />
            )}
            {unfoldedRun?.isFirst && (
              <div className={css.undecryptableCollapseRow}>
                <UndecryptableCollapse roomId={roomId} />
              </div>
            )}
            <DecryptionGate event={timelineItem.event}>
              {() => <Message {...messageProps} />}
            </DecryptionGate>
          </>
        )}
      </div>
    );
  };

  const eventRenderer = (item: number) => {
    const evt = getEventAtIndex(item);
    if (!evt) return null;
    const timelineItem = itemByEventId.get(entryEventId(evt));
    if (!timelineItem || timelineItem.event !== evt) return null;
    return renderMessage(timelineItem, { index: item });
  };

  // Scroll to the active search match.
  useEffect(() => {
    if (!isSearching || activeItemIndex === null) return;
    releasePin();
    const activeId = searchItems[activeItemIndex]?.eventId;
    if (!activeId) return;
    const el = scrollRef.current?.querySelector(`[data-event-id="${activeId}"]`);
    el?.scrollIntoView({ block: 'center', behavior: scrollBehavior() });
  }, [isSearching, activeItemIndex, searchItems, releasePin]);

  useEffect(
    () => () => {
      if (atBottomDebounceRef.current !== null) {
        clearTimeout(atBottomDebounceRef.current);
        atBottomDebounceRef.current = null;
      }
    },
    []
  );

  if (isInvite) return null;

  return (
    <ImagePacksProvider client={client} roomId={roomId}>
      <TimelineEntriesContext.Provider value={entriesById}>
        <RoomMediaViewerProvider
          client={client}
          roomId={roomId}
          onJumpToEvent={handleJumpToEvent}
          onOpenAllMedia={openAllMedia}
          events={events}
          buildContext={buildContext}
          redactedIds={optimisticRedactedIds}
          canPaginateBack={canPaginateBack}
          canPaginateForward={canPaginateForward}
          isPaginating={isPaginating}
          paginate={handlePaginate}
        >
          <div
            data-chat-pane="main"
            style={{ display: 'flex', height: '100%', overflow: 'hidden', position: 'relative' }}
          >
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                position: 'relative',
              }}
              {...dropProps}
            >
              {isDragging && canPost && (
                <div className={css.chatDropZone}>
                  <UploadIcon size={32} />
                  <span>
                    {isDm && dmPartnerName
                      ? t('timeline.dropToSendDm', { name: dmPartnerName })
                      : t('timeline.dropToUploadRoom', {
                          name: getRoomDisplayName(room) ?? roomId,
                        })}
                  </span>
                </div>
              )}

              {tombstoneReplacementRoomId && (
                <div className={css.tombstoneBanner}>
                  <span className={css.tombstoneBannerText}>{t('timeline.roomUpgraded')}</span>
                  {isInReplacement ? (
                    <button
                      type="button"
                      className={css.tombstoneBannerBtn}
                      onClick={handleOpenReplacement}
                    >
                      {t('timeline.viewNewRoom')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={css.tombstoneBannerBtn}
                      onClick={handleJoinReplacement}
                      disabled={joiningReplacement}
                    >
                      {joiningReplacement ? t('explore.joining') : t('common.join')}
                    </button>
                  )}
                </div>
              )}

              {!hideHeader && (
                <RoomHeader
                  client={client}
                  roomId={roomId}
                  onJumpToEvent={handleJumpToEvent}
                  onStartCall={handleStartCall}
                  callActive={callActiveInRoom}
                  othersInCall={othersInCall}
                  inCallElsewhere={inCallElsewhere}
                />
              )}

              <LiveLocationBar timeline={timeline} />

              {isSearching && !serverSearchEnabled && filteredItems.length > 0 && (
                <div className={css.searchBanner} role="status">
                  {t('room.header.searchBanner', {
                    count: filteredItems.length,
                    query: search.query,
                  })}
                </div>
              )}

              {isSearching && room?.isEncrypted && (
                <div className={searchCss.encryptedNote} role="status">
                  {t('room.header.searchEncryptedNote')}
                </div>
              )}

              <div className={css.unreadBarAnchor}>
                {showUnreadBar && (
                  <div className={css.unreadBar}>
                    <Tooltip content={t('timeline.jumpToUnread')} placement="bottom">
                      <button
                        type="button"
                        className={css.unreadBarJump}
                        onClick={() => void handleJumpToUnread()}
                      >
                        <ArrowUpIcon size={14} weight="bold" />
                        {unreadStart.count > 0
                          ? t(unreadStart.more ? 'timeline.newMessagesOver' : 'inbox.newMessages', {
                              count: unreadStart.count,
                            })
                          : t('timeline.unreadMessages')}
                      </button>
                    </Tooltip>
                    <Tooltip content={t('common.markRead')} placement="bottom">
                      <button
                        type="button"
                        className={css.unreadBarDismiss}
                        onClick={handleDismissUnread}
                        aria-label={t('common.markRead')}
                      >
                        <XIcon size={14} weight="bold" />
                      </button>
                    </Tooltip>
                  </div>
                )}
              </div>

              <div ref={scrollRef} className={css.timelineContainer}>
                <div ref={bodyRef} className={css.timelineBody}>
                  {!isSearching && !canPaginateBack && rangeAtStart && getItems().length > 0 && (
                    <div className={css.timelineIntro}>
                      {predecessorRoomId && (
                        <div className={css.predecessorNotice}>
                          <span>{t('timeline.roomUpgradedFrom')}</span>
                          <button
                            type="button"
                            className={css.predecessorNoticeBtn}
                            onClick={handleOpenPredecessor}
                          >
                            {t('timeline.viewOldRoom')}
                          </button>
                        </div>
                      )}
                      <div className={css.timelineStart}>
                        <div className={css.timelineStartIcon}>
                          <ChatTeardropTextIcon size={22} weight="duotone" />
                        </div>
                        <span className={css.timelineStartTitle}>
                          {isDm && dmPartnerName
                            ? t('timeline.startOfDm', { name: dmPartnerName })
                            : t('timeline.startOfConversation')}
                        </span>
                      </div>
                    </div>
                  )}

                  {showHistoryNotice && (
                    <UndecryptableHistoryNotice
                      client={client}
                      roomId={roomId}
                      reason={historyNoticeReason}
                      loading={isPaginating}
                      onLoadOlder={loadOlderManually}
                    />
                  )}

                  {hasOlder && (
                    <div
                      ref={observeBackAnchor}
                      className={`${css.timelinePlaceholder} ${showInitialSkeleton ? css.timelinePlaceholderInitial : ''}`}
                    >
                      {showInitialSkeleton ? (
                        <MessageSkeletonList
                          count={INITIAL_SKELETON_ROWS}
                          label={t('common.loading')}
                          initial
                        />
                      ) : (
                        <MessageSkeletonList count={BACK_SKELETON_ROWS} startGroup={3} still />
                      )}
                    </div>
                  )}

                  <AudioPlaybacksContext.Provider value={audioPlaybacks}>
                    {serverSearchEnabled ? (
                      <SearchResults
                        roomId={roomId}
                        query={search.query}
                        status={serverSearch.status}
                        results={serverSearch.hits}
                        loadingMore={serverSearch.loadingMore}
                        next={serverSearch.next}
                        error={serverSearch.error}
                        onLoadMore={serverSearch.loadMore}
                        onJump={handleSearchResultJump}
                      />
                    ) : isSearching ? (
                      filteredItems.map((timelineItem) => renderMessage(timelineItem))
                    ) : (
                      getItems().map(eventRenderer)
                    )}
                  </AudioPlaybacksContext.Provider>

                  {!isSearching && liveTimelineLinked && rangeAtEnd && (
                    <OutgoingMessages
                      messages={outgoing}
                      after={items.at(-1)}
                      client={client}
                      roomId={roomId}
                    />
                  )}

                  {!isSearching && (!liveTimelineLinked || !rangeAtEnd) && (
                    // Without the rows, once the newest message is loaded, it still leads back to live
                    <div ref={observeFrontAnchor} className={css.timelinePlaceholder}>
                      {(canPaginateForward || !rangeAtEnd) && (
                        <MessageSkeletonList count={FRONT_SKELETON_ROWS} still />
                      )}
                    </div>
                  )}

                  <span ref={atBottomAnchorRef} />
                </div>
                <div ref={reserveRef} className={css.timelineReserve} aria-hidden="true" />
              </div>

              {isSearching && !serverSearchEnabled && filteredItems.length === 0 && (
                <div className={css.searchEmpty}>
                  {t('room.header.searchEmpty', { query: search.query })}
                </div>
              )}

              <div className={css.scrollToBottomAnchor}>
                {showScrollBtn && (
                  <Tooltip content={t('timeline.jumpToLatest')} placement="left">
                    <button
                      type="button"
                      className={css.scrollToBottomBtn}
                      onClick={handleJumpToLatest}
                      aria-label={t('timeline.jumpToLatest')}
                    >
                      <CaretDownIcon size={18} />
                    </button>
                  </Tooltip>
                )}
              </div>

              {!isSearching && (
                <Composer
                  client={client}
                  roomId={roomId}
                  timeline={sendTimeline}
                  replyTo={replyTo}
                  onClearReply={clearReply}
                  stickerWidget={stickerWidget}
                  droppedFile={droppedFile}
                  onDroppedFileConsumed={clearDroppedFile}
                />
              )}
            </div>
          </div>
        </RoomMediaViewerProvider>
      </TimelineEntriesContext.Provider>
    </ImagePacksProvider>
  );
}
