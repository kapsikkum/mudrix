import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import type { ThreadInfo, MudrixClient } from '@mudrix/core';
import { prefetchThreadOnHover } from '@/app/features/timeline/prefetchThread';
import { threadUnreadsKey, useThreadUnreads } from '@/app/hooks/useHasUnreadThreads';
import { anchorFromElement, useContextMenu } from '@/app/hooks/useContextMenu';
import {
  ChatDotsIcon,
  XIcon,
  LockIcon,
  EnvelopeSimpleOpenIcon,
  SortAscendingIcon,
  ArrowsInSimpleIcon,
  ArrowsOutSimpleIcon,
} from '@phosphor-icons/react';
import { Avatar } from '@/app/components/Avatar';
import { Tooltip } from '@/app/components/Tooltip';
import { Button } from '@/app/components/Button';
import { MessageSkeletonList } from '@/app/features/timeline/MessageSkeleton';
import { formatUserId } from '@/util/matrix';
import { useMembers, useRoom, useRoomDetails } from '@/app/data';
import {
  threadFilterAtom,
  threadSortAtom,
  threadLastSeenAtom,
  sendReadReceiptsAtom,
  threadPanelWidthAtom,
  threadPanelExpandedAtom,
  THREAD_PANEL_WIDTH_MIN,
  THREAD_PANEL_WIDTH_MAX,
  THREAD_PANEL_WIDTH_DEFAULT,
} from '@/app/store/atoms';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { useSwipeDownDismiss } from '@/app/hooks/useSwipeDownDismiss';
import { isRowActivationKey } from '@/app/features/keyboardShortcuts/keyEvents';
import { SIDE_PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import { PanelResizer } from '@/app/components/PanelResizer/PanelResizer';
import {
  applyFirstPage,
  applyFirstPageError,
  applyNextPage,
  applyNextPageError,
  emptyThreadListView,
  threadListKey,
  viewFor,
  wantsMorePages,
  type ThreadListView,
} from './threadListView';
import {
  AddThreadReaction,
  ThreadReactions,
  useThreadReact,
  useThreadReactionUpdates,
} from './ThreadReactions';
import { computeRoomPermissions } from '@/app/features/timeline/message/permissions';
import * as css from './ThreadListPanel.css';
import * as panelCss from './SidePanel.css';
import { useUsernameColor } from '@/app/hooks/useUsernameColor';
import { personaAvatar, personaColorId } from '@/app/features/timeline/message/entry';
import { useRoleNameColor } from '@/app/features/space/spaceRoles';

interface ThreadListPanelProps {
  client: MudrixClient;
  roomId: string;
  className?: string;
  onSelectThread: (rootEventId: string) => void;
  onClose: () => void;
}

function latestTs(th: ThreadInfo): number {
  return th.latestTimestamp ?? th.timestamp;
}

function relativeTime(ts: number, locale: string): string {
  const diff = Date.now() - ts;
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins}m`;
  if (hours < 24) return `${hours}h`;
  if (days < 7) return `${days}d`;
  return new Date(ts).toLocaleDateString(locale);
}

export function ThreadListPanel({
  client,
  roomId,
  className,
  onSelectThread,
  onClose,
}: ThreadListPanelProps) {
  const { t, i18n } = useTranslation();
  const colorFor = useUsernameColor();
  const roleColorFor = useRoleNameColor(roomId);
  const [filter, setFilter] = useAtom(threadFilterAtom);
  const [sort, setSort] = useAtom(threadSortAtom);
  const setThreadLastSeen = useSetAtom(threadLastSeenAtom);
  const sendReadReceipts = useAtomValue(sendReadReceiptsAtom);
  const queryClient = useQueryClient();
  const { openContextMenuAt } = useContextMenu();
  const threadUnreads = useThreadUnreads(roomId);
  const { canReact } = computeRoomPermissions(useRoomDetails(roomId));
  const react = useThreadReact(client, roomId);
  useThreadReactionUpdates(client, roomId);
  const [threadPanelWidth, setThreadPanelWidth] = useAtom(threadPanelWidthAtom);
  const [expanded, setExpanded] = useAtom(threadPanelExpandedAtom);
  // Phones and touch tablets: a bottom sheet that a drag down closes.
  const overlay = useMediaQuery(SIDE_PANEL_OVERLAY_QUERY);
  const isDesktop = useMediaQuery('(min-width: 769px)') && !overlay;
  const sheetRef = useRef<HTMLElement>(null);
  useSwipeDownDismiss({ enabled: overlay, sheetRef, onClose });
  const viewKey = threadListKey(roomId, filter);
  const [storedView, setStoredView] = useState<ThreadListView>(() => emptyThreadListView(viewKey));
  const view = viewFor(storedView, viewKey);
  const { threads: allThreads, status } = view;
  const [retryTick, setRetryTick] = useState(0);
  const paginatingRef = useRef<string | null>(null);
  const { data: members } = useMembers(roomId);
  const lastActivity = useRoom(roomId)?.lastActivity;

  const memberById = useMemo(() => new Map((members ?? []).map((m) => [m.userId, m])), [members]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const page = await client.threads(roomId, filter === 'my', null);
        if (cancelled) return;
        setStoredView((prev) => applyFirstPage(prev, viewKey, page));
      } catch (err) {
        console.error('[ThreadListPanel] failed to fetch thread list', err);
        if (!cancelled) setStoredView((prev) => applyFirstPageError(prev, viewKey));
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [client, roomId, filter, viewKey, lastActivity, retryTick]);

  const next = view.next;
  const loadMore = useCallback(async () => {
    if (!next || paginatingRef.current === viewKey) return;
    paginatingRef.current = viewKey;
    try {
      const page = await client.threads(roomId, filter === 'my', next);
      setStoredView((prev) => applyNextPage(prev, viewKey, next, page));
    } catch (err) {
      console.error('[ThreadListPanel] failed to paginate thread list', err);
      setStoredView((prev) => applyNextPageError(prev, viewKey, next));
    } finally {
      if (paginatingRef.current === viewKey) paginatingRef.current = null;
    }
  }, [client, roomId, filter, viewKey, next]);

  // Loads ahead one page after the other; closing the panel or switching the filter stops it.
  const loadingAhead = wantsMorePages(view, sort);
  useEffect(() => {
    if (loadingAhead) void loadMore();
  }, [loadingAhead, loadMore]);

  const threads = useMemo(() => {
    const sortTs = sort === 'newest' ? (th: ThreadInfo) => th.timestamp : latestTs;
    return [...allThreads].sort((a, b) => sortTs(b) - sortTs(a));
  }, [allThreads, sort]);

  const hasAnyUnread = allThreads.some((th) => threadUnreads.has(th.rootEventId));

  const sendThreadReceipt = useCallback(
    (rootEventId: string) => {
      client
        .timelineOf(roomId, { type: 'thread', rootEventId })
        .then((timeline) => timeline.markAsRead(!sendReadReceipts))
        .then(() => queryClient.invalidateQueries({ queryKey: threadUnreadsKey(roomId) }))
        .catch(() => {});
    },
    [client, roomId, sendReadReceipts, queryClient]
  );

  const markThreadRead = useCallback(
    (th: ThreadInfo) => {
      setThreadLastSeen((prev) => ({ ...prev, [th.rootEventId]: String(latestTs(th)) }));
      sendThreadReceipt(th.rootEventId);
    },
    [sendThreadReceipt, setThreadLastSeen]
  );

  const markAllRead = useCallback(() => {
    const unreadRoots = allThreads.filter((th) => threadUnreads.has(th.rootEventId));
    if (unreadRoots.length === 0) return;
    setThreadLastSeen((prev) => {
      const next = { ...prev };
      for (const th of unreadRoots) next[th.rootEventId] = String(latestTs(th));
      return next;
    });
    for (const th of unreadRoots) sendThreadReceipt(th.rootEventId);
  }, [allThreads, threadUnreads, sendThreadReceipt, setThreadLastSeen]);

  const openSortChoices = (el: HTMLElement) =>
    openContextMenuAt(
      [
        {
          label: t('timeline.threadsSortActivity'),
          checked: sort === 'activity',
          onClick: () => setSort('activity'),
        },
        {
          label: t('timeline.threadsSortNewest'),
          checked: sort === 'newest',
          onClick: () => setSort('newest'),
        },
      ],
      anchorFromElement(el),
      el
    );

  return (
    <aside
      ref={sheetRef}
      data-swipe-back="panel"
      data-swipe-drawer={overlay ? undefined : 'right'}
      data-no-swipe={overlay ? true : undefined}
      className={`${panelCss.sidePanel}${className ? ` ${className}` : ''}${expanded ? ` ${panelCss.sidePanelExpanded}` : ''}`}
      aria-label={t('timeline.threads')}
      style={isDesktop && !expanded ? { width: `${threadPanelWidth}px` } : undefined}
    >
      {isDesktop && !expanded && (
        <PanelResizer
          width={threadPanelWidth}
          onWidthChange={setThreadPanelWidth}
          defaultWidth={THREAD_PANEL_WIDTH_DEFAULT}
          min={THREAD_PANEL_WIDTH_MIN}
          max={THREAD_PANEL_WIDTH_MAX}
        />
      )}
      <div className={panelCss.sidePanelHeader}>
        <h2 className={panelCss.sidePanelTitle}>{t('timeline.threads')}</h2>
        {hasAnyUnread && (
          <Tooltip content={t('common.markAllRead')}>
            <button
              type="button"
              className={css.headerAction}
              onClick={markAllRead}
              aria-label={t('common.markAllRead')}
            >
              <EnvelopeSimpleOpenIcon size={16} />
            </button>
          </Tooltip>
        )}
        <Tooltip content={t('roomList.sort')}>
          <button
            type="button"
            className={css.headerAction}
            onClick={(e) => openSortChoices(e.currentTarget)}
            aria-label={t('roomList.sort')}
            aria-haspopup="menu"
          >
            <SortAscendingIcon size={16} />
          </button>
        </Tooltip>
        {isDesktop && (
          <Tooltip content={expanded ? t('common.collapse') : t('common.expand')}>
            <button
              type="button"
              className={panelCss.sidePanelClose}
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
            className={panelCss.sidePanelClose}
            onClick={onClose}
            aria-label={t('common.close')}
          >
            <XIcon size={16} />
          </button>
        </Tooltip>
      </div>

      <div className={css.threadTabs} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'all'}
          className={filter === 'all' ? css.threadTabActive : css.threadTab}
          onClick={() => setFilter('all')}
        >
          {t('timeline.threadsAll')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === 'my'}
          className={filter === 'my' ? css.threadTabActive : css.threadTab}
          onClick={() => setFilter('my')}
        >
          {t('timeline.threadsMy')}
        </button>
      </div>

      <div
        className={css.threadListBody}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 48) {
            loadMore();
          }
        }}
      >
        {(threads.length === 0 && status === 'loading') || loadingAhead ? (
          <MessageSkeletonList count={3} label={t('common.loading')} initial />
        ) : threads.length === 0 && status === 'error' ? (
          <div className={css.threadListError}>
            {t('timeline.threadListLoadFailed')}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setStoredView((prev) => ({ ...viewFor(prev, viewKey), status: 'loading' }));
                setRetryTick((n) => n + 1);
              }}
            >
              {t('common.retry')}
            </Button>
          </div>
        ) : threads.length === 0 ? (
          <div className={css.threadListEmpty}>
            {filter === 'my' ? t('timeline.threadListEmptyMy') : t('timeline.threadListEmpty')}
          </div>
        ) : (
          threads.map((thread) => {
            const rootId = thread.rootEventId;
            const senderId = thread.sender;
            const member = memberById.get(senderId);
            const persona = thread.persona;
            const senderName =
              persona?.displayName ?? member?.displayName ?? formatUserId(senderId);
            const senderAvatar = personaAvatar(persona, member?.avatarUrl);
            const colorId = personaColorId(persona, senderId);
            const rootIsUndecryptable = false;
            const shownTitle = thread.title || t('timeline.threadPanel');
            const unread = threadUnreads.get(rootId);
            const lastTs = sort === 'newest' ? thread.timestamp : latestTs(thread);
            const latestSenderId = thread.latestSender;
            const latestName = latestSenderId
              ? (thread.latestPersona?.displayName ??
                memberById.get(latestSenderId)?.displayName ??
                formatUserId(latestSenderId))
              : null;

            return (
              <div
                key={rootId}
                className={css.threadListItem}
                role="button"
                tabIndex={0}
                onClick={() => onSelectThread(rootId)}
                {...prefetchThreadOnHover(client, roomId, rootId)}
                onKeyDown={(e) => {
                  if (isRowActivationKey(e)) {
                    e.preventDefault();
                    onSelectThread(rootId);
                  }
                }}
              >
                <div className={css.threadItemAvatar}>
                  <Avatar
                    name={senderName}
                    id={senderId}
                    mxcUrl={senderAvatar}
                    client={client}
                    size="sm"
                    placeholder="logo"
                  />
                </div>
                <div className={css.threadItemContent}>
                  <div className={css.threadItemMeta}>
                    <span
                      className={`${css.threadItemTitle}${unread ? ` ${css.threadItemTitleUnread}` : ''}`}
                    >
                      {rootIsUndecryptable ? (
                        <span className={css.threadItemBodyUndecryptable}>
                          <LockIcon size={12} /> {shownTitle}
                        </span>
                      ) : (
                        shownTitle
                      )}
                    </span>
                    <span className={css.threadItemTime}>
                      {relativeTime(lastTs, i18n.language)}
                    </span>
                    {unread && (
                      <span
                        className={`${css.threadItemDot}${unread.mentions > 0 ? ` ${css.threadItemDotDanger}` : ''}`}
                      />
                    )}
                  </div>
                  {thread.preview && <div className={css.threadItemPreview}>{thread.preview}</div>}
                  {!thread.redacted && (
                    <ThreadReactions
                      client={client}
                      roomId={roomId}
                      rootEventId={rootId}
                      canReact={canReact}
                      memberById={memberById}
                      onToggle={(key) => void react(rootId, key)}
                    />
                  )}
                  <div className={css.threadItemFooter}>
                    <span
                      className={css.threadItemSender}
                      style={{
                        color: roleColorFor(senderId, member?.powerLevel ?? 0) ?? colorFor(colorId),
                      }}
                    >
                      {senderName}
                    </span>
                    <span
                      className={css.threadItemReplyCount}
                      aria-label={t('timeline.threadReplies', { count: thread.replies })}
                    >
                      <ChatDotsIcon size={12} />
                      {thread.replies}
                    </span>
                    {latestSenderId && thread.latestTitle && latestName && (
                      <span className={css.threadItemLatest}>
                        <bdi>{latestName}</bdi>: <bdi>{thread.latestTitle}</bdi>
                      </span>
                    )}
                    {canReact && !thread.redacted && (
                      <AddThreadReaction
                        client={client}
                        roomId={roomId}
                        onPick={(key) => void react(rootId, key)}
                      />
                    )}
                    {unread && (
                      <Tooltip placement="left" content={t('common.markRead')}>
                        <button
                          type="button"
                          className={css.markReadButton}
                          aria-label={t('common.markRead')}
                          onClick={(e) => {
                            e.stopPropagation();
                            markThreadRead(thread);
                          }}
                        >
                          <EnvelopeSimpleOpenIcon size={16} />
                        </button>
                      </Tooltip>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
