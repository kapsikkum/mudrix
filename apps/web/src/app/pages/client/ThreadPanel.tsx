import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import type { TimelineEntry, MudrixClient } from '@mudrix/core';
import {
  CaretDownIcon,
  XIcon,
  ArrowsInSimpleIcon,
  ArrowsOutSimpleIcon,
  ChatDotsIcon,
  UploadIcon,
} from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { formatUserId } from '@/util/matrix';
import { useToast } from '@/app/hooks/useToast';
import { useConfirm } from '@/app/hooks/useConfirm';
import { scrollBehavior } from '@/app/hooks/useReducedMotion';
import { threadUnreadsKey } from '@/app/hooks/useHasUnreadThreads';
import { getErrorMessage } from '@/util/error';
import { useMembers, useRoomDetails, useTimeline } from '@/app/data';
import { Composer } from '@/app/features/timeline';
import { Message } from '@/app/features/timeline/message/Message';
import { MessageSkeleton, MessageSkeletonList } from '@/app/features/timeline/MessageSkeleton';
import { useFileDrop } from '@/app/features/timeline/useFileDrop';
import {
  chatDropZone,
  scrollToBottomAnchor,
  scrollToBottomBtn,
} from '@/app/features/timeline/Timeline.css';
import { entryEventId, personaColorId } from '@/app/features/timeline/message/entry';
import {
  threadLastSeenAtom,
  editMessageAtom,
  emojiPickerAtom,
  sendReadReceiptsAtom,
  reportMessageAtom,
  toggleUserProfileAtom,
  threadPanelWidthAtom,
  threadPanelExpandedAtom,
  THREAD_PANEL_WIDTH_MIN,
  THREAD_PANEL_WIDTH_MAX,
  THREAD_PANEL_WIDTH_DEFAULT,
  composerDraftKey,
} from '@/app/store/atoms';
import { OutgoingMessages } from '@/app/features/timeline/composer/OutgoingMessages';
import { useOutbox } from '@/app/features/timeline/composer/outbox';
import { useMessageLayout } from '@/app/hooks/useMessageLayout';
import type { ReceiptUser } from '@/app/hooks/useRoomReceipts';
import { useWidgets } from '@/app/hooks/useWidgets';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { useSwipeDownDismiss } from '@/app/hooks/useSwipeDownDismiss';
import { SIDE_PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import { PanelResizer } from '@/app/components/PanelResizer/PanelResizer';
import { buildItems, timelineDisplay, useBuildContext } from '@/app/hooks/useTimeline';
import type { TimelineItem } from '@/app/hooks/useTimeline';
import { useMessageHover } from '@/app/features/timeline/useMessageHover';
import { decideReadReceipt, isServerEventId } from '@/app/features/timeline/readReceipt';
import { isAppFocused, isAppVisible, onAppActivityChange } from '@/bridge/windowActivity';
import {
  editStateFor,
  findPublishedEntry,
  publishTimelineEntries,
} from '@/app/features/timeline/message/editNavigation';
import { ImagePacksProvider } from '@/app/hooks/useImagePacks';
import * as css from './ThreadPanel.css';
import { useUsernameColor } from '@/app/hooks/useUsernameColor';
import { useRoleNameColor } from '@/app/features/space/spaceRoles';
import { ArrowLeftIcon } from '@/app/components/icons/directional';

/** Replies rendered at a time; scrolling up shows the next ones */
const WINDOW = 40;
/** How close to the top of the replies older ones show (and load) */
const LOAD_OLDER_MARGIN = 400;
/** Pages in a row that may load without adding a reply before the panel stops refilling */
const MAX_EMPTY_REFILLS = 5;
const OLDER_SKELETON_LINES = [45, 65];
/** How close to the bottom counts as reading the newest reply; matches the room timeline. */
const AT_BOTTOM_PX = 4;
const FLASH_MS = 1600;
/** How far up, and for how long, before the jump to latest button shows; as in the room timeline */
const JUMP_BUTTON_PX = 100;
const JUMP_BUTTON_DELAY_MS = 1000;
/** How long a message the core found may take to show up in the list */
const JUMP_TIMEOUT_MS = 5000;

type EventEntry = Extract<TimelineEntry, { kind: 'event' }>;

const itemKeyOf = (item: TimelineItem) => item.event.eventId ?? item.event.itemKey;

interface ThreadPanelProps {
  client: MudrixClient;
  roomId: string;
  rootEventId: string;
  className?: string;
  /** A quoted message that isn't part of the thread */
  onJumpToRoomEvent: (eventId: string) => void;
  onClose: () => void;
  onBack?: () => void;
}

export function ThreadPanel({
  client,
  roomId,
  rootEventId,
  className,
  onJumpToRoomEvent,
  onClose,
  onBack,
}: ThreadPanelProps) {
  const { t, i18n } = useTranslation();
  // Files dropped on the thread go to the thread's composer, not the room's.
  const canPost = useRoomDetails(roomId)?.permissions.sendMessages !== false;
  const [droppedFile, setDroppedFile] = useState<File[] | null>(null);
  const clearDroppedFile = useCallback(() => setDroppedFile(null), []);
  const { isDragging, dropProps } = useFileDrop(
    useCallback(
      (files: File[]) => {
        if (canPost) setDroppedFile(files);
      },
      [canPost]
    )
  );
  const colorFor = useUsernameColor();
  const toast = useToast();
  const sendReadReceipts = useAtomValue(sendReadReceiptsAtom);
  const confirmDialog = useConfirm();
  const [, setEditMessage] = useAtom(editMessageAtom);
  const [, setEmojiPicker] = useAtom(emojiPickerAtom);

  const hover = useMessageHover();
  const [replyTo, setReplyTo] = useState<EventEntry | null>(null);
  const rootId = rootEventId;
  const setThreadLastSeen = useSetAtom(threadLastSeenAtom);
  const setReport = useSetAtom(reportMessageAtom);
  const toggleProfile = useSetAtom(toggleUserProfileAtom);
  const roleColorFor = useRoleNameColor(roomId);
  const [threadPanelWidth, setThreadPanelWidth] = useAtom(threadPanelWidthAtom);
  const [expanded, setExpanded] = useAtom(threadPanelExpandedAtom);
  // Phones and touch tablets: a bottom sheet that a drag down closes.
  const overlay = useMediaQuery(SIDE_PANEL_OVERLAY_QUERY);
  const isDesktop = useMediaQuery('(min-width: 769px)') && !overlay;
  const sheetRef = useRef<HTMLElement>(null);
  const replyListRef = useRef<HTMLDivElement>(null);
  useSwipeDownDismiss({ enabled: overlay, sheetRef, onClose });

  const buildContext = useBuildContext(client, roomId);
  const display = useMemo(
    () => timelineDisplay(buildContext.groupImages !== false, buildContext.hide),
    [buildContext.groupImages, buildContext.hide]
  );
  const { entries, atStart, loading, loadOlder, timeline } = useTimeline(
    client,
    roomId,
    { type: 'thread', rootEventId },
    true,
    display
  );
  useEffect(() => publishTimelineEntries(roomId, rootId, entries), [roomId, rootId, entries]);
  const { data: members } = useMembers(roomId);
  const layout = useMessageLayout();
  // The oldest reply shown, so replies loading above it don't move the window
  const [firstShown, setFirstShown] = useState<string | null>(null);

  useEffect(() => {
    setReplyTo(null);
    setFirstShown(null);
  }, [roomId, rootEventId]);

  // The newest replies show as soon as they are there; older ones load while scrolling up
  const loaded = entries.length > 0 || atStart || (timeline !== null && !loading);

  // Until the thread reaches back to its root, show the root the room timeline already has
  const borrowedRoot = useMemo(() => {
    if (
      atStart ||
      entries.some((entry) => entry.kind === 'event' && entryEventId(entry) === rootId)
    )
      return null;
    return findPublishedEntry(roomId, rootId);
  }, [atStart, entries, roomId, rootId]);

  const allItems = useMemo<TimelineItem[]>(
    () =>
      buildItems(
        borrowedRoot ? [borrowedRoot, ...entries] : entries,
        buildContext,
        t,
        i18n.language
      ),
    [borrowedRoot, entries, buildContext, t, i18n.language]
  );
  const rootFirst = allItems[0]?.event.eventId === rootId;
  const minStart = rootFirst ? 1 : 0;
  const pinnedStart = firstShown
    ? allItems.findIndex((item) => itemKeyOf(item) === firstShown)
    : -1;
  const start = pinnedStart >= 0 ? pinnedStart : Math.max(allItems.length - WINDOW, minStart);
  const hiddenOlder = start - minStart;
  const items = useMemo(
    () => (rootFirst ? [allItems[0], ...allItems.slice(start)] : allItems.slice(start)),
    [allItems, rootFirst, start]
  );
  useEffect(() => {
    if (firstShown === null && allItems[start]) setFirstShown(itemKeyOf(allItems[start]));
  }, [firstShown, allItems, start]);
  const rootItem = allItems.find((item) => item.event.eventId === rootId);
  const loadedReplies = allItems.filter((item) => item !== rootItem && !item.isRedacted).length;
  const replyCount = Math.max(loadedReplies, rootItem?.event.thread?.replies ?? 0);
  const olderMissing = hiddenOlder > 0 || !atStart;

  const { stickerWidget } = useWidgets(client, roomId);

  const queryClient = useQueryClient();
  const markRead = useCallback(
    (entry: EventEntry) => {
      setThreadLastSeen((prev) => ({ ...prev, [rootId]: String(entry.timestamp) }));
      timeline
        ?.markAsRead(!sendReadReceipts)
        .then(() => queryClient.invalidateQueries({ queryKey: threadUnreadsKey(roomId) }))
        .catch(() => {});
    },
    [timeline, rootId, sendReadReceipts, setThreadLastSeen, queryClient, roomId]
  );

  const lastReadRef = useRef<{ eventId: string; at: number } | null>(null);

  /** Marks the thread read only when its newest reply is really on screen. */
  const markReadIfVisible = useCallback(() => {
    const el = replyListRef.current;
    // A mounted panel can still be covered or off screen; never mark from a hidden one.
    if (!el || el.getClientRects().length === 0) return;
    const lastItem = items[items.length - 1];
    if (!lastItem) return;
    const eventId = lastItem.event.eventId ?? null;
    const lastSent = lastReadRef.current;
    const decision = decideReadReceipt({
      focused: isAppFocused(),
      visible: isAppVisible(),
      atBottom: el.scrollHeight - el.scrollTop - el.clientHeight <= AT_BOTTOM_PX,
      // Threads load older pages above the newest reply, so the view always reaches its end.
      atLiveEnd: true,
      latestEventId: eventId,
      lastSentEventId: lastSent?.eventId ?? null,
      lastSentAt: lastSent?.at ?? null,
      // The thread's own unread count is not tracked here; a new server event is enough.
      roomUnread: false,
      now: Date.now(),
    });
    if (!decision.send || !eventId || !isServerEventId(eventId)) return;
    lastReadRef.current = { eventId, at: Date.now() };
    markRead(lastItem.event);
  }, [items, markRead]);

  useEffect(() => {
    markReadIfVisible();
  }, [markReadIfVisible]);

  // Scrolling to the bottom is itself the signal that the newest reply was read.
  useEffect(() => {
    const el = replyListRef.current;
    if (!el) return undefined;
    const onScroll = () => markReadIfVisible();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [markReadIfVisible, loaded]);

  // Reading resumes when the app comes back to the foreground while the panel sits at the bottom.
  useEffect(() => {
    const onWake = () => {
      if (isAppVisible()) markReadIfVisible();
    };
    return onAppActivityChange(onWake);
  }, [markReadIfVisible]);

  const memberById = useMemo(() => new Map((members ?? []).map((m) => [m.userId, m])), [members]);

  const starter =
    !olderMissing && items[0]?.event.eventId === rootId
      ? items.find((item) => item.event.eventId !== rootId)
      : undefined;
  // A starter sent with a persona keeps the persona's name, as in the timeline
  const starterName = starter
    ? starter.personaAccountName
      ? starter.senderName
      : (memberById.get(starter.senderId)?.displayName ?? starter.senderName)
    : null;
  const starterColor = starter
    ? (roleColorFor(starter.senderId, memberById.get(starter.senderId)?.powerLevel ?? 0) ??
      colorFor(personaColorId(starter.event.persona, starter.senderId)))
    : undefined;

  const receiptUsersOf = useCallback(
    (entry: EventEntry): ReceiptUser[] =>
      entry.readBy
        .filter((r) => r.userId !== client.userId())
        .map((r) => {
          const member = memberById.get(r.userId);
          return {
            userId: r.userId,
            displayName: member?.displayName ?? formatUserId(r.userId),
            avatarUrl: member?.avatarUrl ?? null,
            ts: r.timestamp ?? 0,
          };
        }),
    [client, memberById]
  );

  const handleEdit = useCallback(
    (event: EventEntry) => {
      if (event.sendState === 'failed') {
        toast.info(t('timeline.editNotSent'));
        return;
      }
      setEditMessage(editStateFor(event, roomId, rootId || null));
    },
    [roomId, rootId, setEditMessage, toast, t]
  );

  const handleDelete = useCallback(
    (event: EventEntry) => {
      confirmDialog({
        title: t('timeline.deleteMessage'),
        confirmLabel: t('common.delete'),
        message: t('timeline.deleteMessageConfirm'),
        danger: true,
      }).then(async (ok) => {
        if (!ok || !timeline) return;
        try {
          await timeline.redact(event.itemKey);
        } catch (err) {
          toast.error(t('timeline.deleteFailed', { error: getErrorMessage(err) }));
        }
      });
    },
    [timeline, confirmDialog, toast, t]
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
        console.error('[ThreadPanel] resend failed', err);
        toast.error(t('timeline.sendFailed', { error: getErrorMessage(err) }));
      });
    },
    [timeline, toast, t]
  );

  const handleCancel = useCallback(
    (event: EventEntry) => {
      timeline?.redact(event.itemKey).catch((err) => {
        console.error('[ThreadPanel] cancelling the send failed', err);
      });
    },
    [timeline]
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
          try {
            const reactionKey = mxcUrl ?? emoji;
            await timeline?.toggleReaction(event.itemKey, reactionKey);
          } catch (err) {
            toast.error(t('timeline.reactFailedShort', { error: getErrorMessage(err) }));
          }
        },
      });
    },
    [client, roomId, timeline, setEmojiPicker, toast, t]
  );

  const outgoing = useOutbox(composerDraftKey(roomId, rootId));
  const stickToBottomRef = useRef(true);
  const keepFromBottomRef = useRef<number | null>(null);
  const emptyRefillsRef = useRef({ length: 0, count: 0 });
  const [jump, setJump] = useState<{ eventId: string; smooth: boolean } | null>(null);
  const [flashEventId, setFlashEventId] = useState<string | null>(null);
  // Older replies load right below the root, so they wait while it is being read
  const heldAtRootRef = useRef(false);
  const jumpRequestRef = useRef(0);
  const endRef = useRef<HTMLSpanElement>(null);
  const jumpButtonRef = useRef<HTMLButtonElement>(null);
  const [showJumpButton, setShowJumpButton] = useState(false);
  // From pressing the button until scrolling up again
  const [followLatest, setFollowLatest] = useState(false);
  const lastTopRef = useRef(0);

  const showOlder = useCallback(() => {
    const el = replyListRef.current;
    if (!el || jump || flashEventId) return;
    if (hiddenOlder === 0 && (atStart || loading)) return;
    if (hiddenOlder > 0) {
      keepFromBottomRef.current = el.scrollHeight - el.scrollTop;
      setFirstShown(itemKeyOf(allItems[Math.max(start - WINDOW, minStart)]));
    }
    if (hiddenOlder < WINDOW && !atStart && !loading) void loadOlder();
  }, [jump, flashEventId, hiddenOlder, atStart, loading, loadOlder, allItems, start, minStart]);

  useEffect(() => {
    stickToBottomRef.current = true;
    keepFromBottomRef.current = null;
    emptyRefillsRef.current = { length: 0, count: 0 };
    heldAtRootRef.current = false;
    setJump(null);
    setFlashEventId(null);
    setFollowLatest(false);
  }, [roomId, rootEventId]);

  // Stays at the newest reply, and keeps what is being read in place as older replies show
  useLayoutEffect(() => {
    const el = replyListRef.current;
    if (!el) return;
    if (keepFromBottomRef.current !== null) {
      el.scrollTop = el.scrollHeight - keepFromBottomRef.current;
      keepFromBottomRef.current = null;
    } else if (stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [items, loaded, outgoing.length]);

  useEffect(() => {
    const root = replyListRef.current;
    const end = endRef.current;
    if (!root || !end) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver(
      (changes) => {
        clearTimeout(timer);
        if (!changes[changes.length - 1].isIntersecting) {
          timer = setTimeout(() => setShowJumpButton(true), JUMP_BUTTON_DELAY_MS);
          return;
        }
        // The button goes away: keyboard focus moves on to the newest reply instead of getting lost
        if (jumpButtonRef.current?.matches(':focus-visible')) {
          const rows = root.querySelectorAll<HTMLElement>('[data-event-id] > [tabindex="0"]');
          rows[rows.length - 1]?.focus({ preventScroll: true });
        }
        setShowJumpButton(false);
      },
      { root, rootMargin: `${JUMP_BUTTON_PX}px` }
    );
    observer.observe(end);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      setShowJumpButton(false);
    };
  }, [loaded, roomId, rootEventId]);

  const handleJumpToLatest = useCallback(() => {
    const el = replyListRef.current;
    if (!el) return;
    // A jump to an older message that is still loading must not pull the view back up
    jumpRequestRef.current += 1;
    setJump(null);
    keepFromBottomRef.current = null;
    stickToBottomRef.current = true;
    setFollowLatest(true);
    el.scrollTop = el.scrollHeight;
  }, []);

  // Pictures and previews that load after the jump push the newest reply down
  useEffect(() => {
    const el = replyListRef.current;
    if (!el || !followLatest) return undefined;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) el.scrollTop = el.scrollHeight;
    });
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [followLatest, items, outgoing.length]);

  const timelineRef = useRef(timeline);
  // Empty once the thread is closed, so a jump still loading then goes nowhere
  useEffect(() => {
    timelineRef.current = timeline;
    return () => {
      timelineRef.current = null;
    };
  }, [timeline]);
  const handleJumpToEvent = useCallback(
    async (eventId: string) => {
      const request = ++jumpRequestRef.current;
      if (allItems.some((item) => item.event.eventId === eventId)) {
        setJump({ eventId, smooth: true });
        return;
      }
      if (!timeline) return;
      const inThread = await timeline.showInThread(eventId).catch(() => null);
      if (timelineRef.current !== timeline || jumpRequestRef.current !== request) return;
      if (inThread === null) toast.error(t('timeline.messageNotFound'));
      else if (inThread) setJump({ eventId, smooth: false });
      else onJumpToRoomEvent(eventId);
    },
    [allItems, timeline, onJumpToRoomEvent, toast, t]
  );

  useLayoutEffect(() => {
    if (!jump) return undefined;
    const index = allItems.findIndex((item) => item.event.eventId === jump.eventId);
    if (index < 0) {
      const timer = setTimeout(() => {
        setJump(null);
        toast.error(t('timeline.messageNotFound'));
      }, JUMP_TIMEOUT_MS);
      return () => clearTimeout(timer);
    }
    if (index >= minStart && index < start) {
      setFirstShown(itemKeyOf(allItems[Math.max(index - WINDOW / 2, minStart)]));
      setJump({ ...jump, smooth: false });
      return undefined;
    }
    stickToBottomRef.current = false;
    heldAtRootRef.current = jump.eventId === rootId;
    replyListRef.current
      ?.querySelector(`[data-event-id="${CSS.escape(jump.eventId)}"]`)
      ?.scrollIntoView({ behavior: jump.smooth ? scrollBehavior() : 'instant', block: 'center' });
    setFlashEventId(jump.eventId);
    setJump(null);
    return undefined;
  }, [jump, allItems, minStart, start, rootId, toast, t]);

  useEffect(() => {
    if (!flashEventId) return undefined;
    const timer = setTimeout(() => setFlashEventId(null), FLASH_MS);
    return () => clearTimeout(timer);
  }, [flashEventId]);

  // A short thread view can't scroll, so older replies keep loading until it fills
  useEffect(() => {
    const el = replyListRef.current;
    if (!el || !loaded || loading || !olderMissing || heldAtRootRef.current) return;
    const refills = emptyRefillsRef.current;
    refills.count = allItems.length > refills.length ? 0 : refills.count + 1;
    refills.length = allItems.length;
    if (refills.count > MAX_EMPTY_REFILLS) return;
    if (el.scrollTop < LOAD_OLDER_MARGIN) showOlder();
  }, [loaded, loading, olderMissing, allItems.length, showOlder]);

  const onReplyListScroll = useCallback(() => {
    const el = replyListRef.current;
    if (!el) return;
    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const scrolledUp = el.scrollTop < lastTopRef.current && fromBottom > AT_BOTTOM_PX;
    lastTopRef.current = el.scrollTop;
    if (scrolledUp) setFollowLatest(false);
    // Rows can grow before the jump's own scroll event arrives; that is not scrolling up
    stickToBottomRef.current = fromBottom < 40 || (followLatest && !scrolledUp);
    if (flashEventId) return;
    heldAtRootRef.current = false;
    if (el.scrollTop < LOAD_OLDER_MARGIN) {
      emptyRefillsRef.current.count = 0;
      showOlder();
    }
  }, [flashEventId, followLatest, showOlder]);

  return (
    <aside
      ref={sheetRef}
      data-chat-pane="thread"
      data-swipe-back="panel"
      data-swipe-drawer={overlay ? undefined : 'right'}
      data-no-swipe={overlay ? true : undefined}
      className={`${css.threadPanel}${className ? ` ${className}` : ''}${expanded ? ` ${css.threadPanelExpanded}` : ''}`}
      aria-label={t('timeline.threadPanel')}
      style={isDesktop && !expanded ? { width: `${threadPanelWidth}px` } : undefined}
      {...dropProps}
    >
      {isDragging && canPost && (
        <div className={chatDropZone}>
          <UploadIcon size={32} />
          <span>{t('timeline.dropToUploadThread')}</span>
        </div>
      )}
      {isDesktop && !expanded && (
        <PanelResizer
          width={threadPanelWidth}
          onWidthChange={setThreadPanelWidth}
          defaultWidth={THREAD_PANEL_WIDTH_DEFAULT}
          min={THREAD_PANEL_WIDTH_MIN}
          max={THREAD_PANEL_WIDTH_MAX}
        />
      )}
      <div className={css.threadPanelHeader}>
        {onBack ? (
          <button
            type="button"
            className={css.threadPanelBack}
            onClick={onBack}
            aria-label={t('common.back')}
          >
            <ArrowLeftIcon size={16} />
          </button>
        ) : null}
        <h2 className={css.threadPanelLabel}>{t('timeline.threadPanel')}</h2>
        <span className={css.threadPanelDivider} />
        <span className={css.threadPanelTitle}>
          {t('timeline.threadReplies', { count: replyCount })}
        </span>
        {isDesktop && (
          <Tooltip content={expanded ? t('common.collapse') : t('common.expand')}>
            <button
              type="button"
              className={css.threadPanelClose}
              onClick={() => setExpanded((prev) => !prev)}
              aria-label={expanded ? t('common.collapse') : t('common.expand')}
            >
              {expanded ? <ArrowsInSimpleIcon size={16} /> : <ArrowsOutSimpleIcon size={16} />}
            </button>
          </Tooltip>
        )}
        <Tooltip content={t('common.close')}>
          <button
            type="button"
            className={css.threadPanelClose}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <XIcon size={16} />
          </button>
        </Tooltip>
      </div>

      {!loaded ? (
        <div className={css.threadLoading}>
          <MessageSkeletonList count={3} startGroup={2} label={t('common.loading')} initial />
        </div>
      ) : (
        <ImagePacksProvider client={client} roomId={roomId}>
          <div ref={replyListRef} className={css.threadReplyList} onScroll={onReplyListScroll}>
            {starter && starterName && (
              <div className={css.threadStartedBy}>
                <ChatDotsIcon size={14} />
                <span>
                  <Trans
                    i18nKey="timeline.threadStartedBy"
                    values={{ name: starterName }}
                    components={{
                      name: (
                        <button
                          type="button"
                          className={css.threadStartedByName}
                          style={{ color: starterColor }}
                          onClick={(e) => {
                            const rect = e.currentTarget.getBoundingClientRect();
                            toggleProfile({
                              userId: starter.senderId,
                              roomId,
                              anchorRect: {
                                top: rect.top,
                                left: rect.left,
                                width: rect.width,
                                height: rect.height,
                              },
                              triggerElement: e.currentTarget,
                            });
                          }}
                        />
                      ),
                    }}
                  />
                </span>
              </div>
            )}
            {olderMissing && !rootFirst && <MessageSkeleton lines={OLDER_SKELETON_LINES} />}
            {items.map((item) => {
              const eventId = item.event.eventId ?? item.event.itemKey;
              return (
                <div key={eventId} data-event-id={eventId}>
                  {item.showDateSep && <div className={css.dateSeparator}>{item.dateSepLabel}</div>}
                  {olderMissing && rootFirst && item === items[1] && (
                    <MessageSkeleton lines={OLDER_SKELETON_LINES} />
                  )}
                  <Message
                    roomId={roomId}
                    threadId={rootId}
                    timeline={timeline}
                    event={item.event}
                    isOwn={item.isOwn}
                    senderId={item.senderId}
                    senderName={item.senderName}
                    senderAvatar={item.senderAvatar}
                    isGrouped={layout !== 'compact' && item.isGrouped}
                    variant={layout}
                    isSystemMessage={item.isSystemMessage}
                    isEdited={item.isEdited}
                    isRedacted={item.isRedacted}
                    isPinned={item.isPinned}
                    canEdit={item.canEdit}
                    canRedact={item.canRedact}
                    canPin={item.canPin}
                    canReact={item.canReact}
                    canReply={item.canReply}
                    isDecrypting={item.isDecrypting}
                    isUndecryptable={item.isUndecryptable}
                    isSending={item.isSending}
                    isFailed={item.isFailed}
                    sendError={item.sendError}
                    client={client}
                    receiptUsers={receiptUsersOf(item.event)}
                    onReply={setReplyTo}
                    onEdit={handleEdit}
                    onDelete={handleDelete}
                    onReport={handleReport}
                    onReact={handleReact}
                    onResend={handleResend}
                    onCancel={handleCancel}
                    hideThreadBadge
                    isFlashing={flashEventId === eventId}
                    onJumpToEvent={handleJumpToEvent}
                    hover={hover}
                  />
                </div>
              );
            })}
            <OutgoingMessages
              messages={outgoing}
              after={items.at(-1)}
              client={client}
              roomId={roomId}
            />
            {replyCount === 0 && outgoing.length === 0 && (
              <div className={css.threadEmpty}>{t('timeline.threadEmpty')}</div>
            )}
            <span ref={endRef} />
          </div>
          <div className={scrollToBottomAnchor}>
            {showJumpButton && (
              <Tooltip content={t('timeline.jumpToLatest')} placement="left">
                <button
                  ref={jumpButtonRef}
                  type="button"
                  className={scrollToBottomBtn}
                  onClick={handleJumpToLatest}
                  aria-label={t('timeline.jumpToLatest')}
                >
                  <CaretDownIcon size={18} />
                </button>
              </Tooltip>
            )}
          </div>
        </ImagePacksProvider>
      )}

      <Composer
        client={client}
        roomId={roomId}
        threadId={rootId}
        replyTo={replyTo}
        onClearReply={() => setReplyTo(null)}
        stickerWidget={stickerWidget}
        className={css.threadComposerBg}
        onSent={() => {}}
        droppedFile={droppedFile}
        onDroppedFileConsumed={clearDroppedFile}
      />
    </aside>
  );
}
