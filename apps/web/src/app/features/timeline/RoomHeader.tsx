import { useState, useEffect, useRef } from 'react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import {
  LockSimpleIcon,
  LockSimpleOpenIcon,
  EyeIcon,
  EyeSlashIcon,
  ClockCounterClockwiseIcon,
  PushPinIcon,
  PhoneIcon,
  HashStraightIcon,
  SpeakerHighIcon,
  UsersIcon,
  ChatDotsIcon,
  ListIcon,
  DotsThreeVerticalIcon,
  CalendarBlankIcon,
  ImagesIcon,
  MagnifyingGlassIcon,
  PuzzlePieceIcon,
} from '@phosphor-icons/react';
import { useContextMenu } from '@/app/hooks/useContextMenu';
import { useTranslation } from 'react-i18next';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { Tooltip } from '@/app/components/Tooltip';
import {
  mediaPanelOpenAtom,
  membersPanelOpenAtom,
  threadsPanelViewAtom,
  roomSettingsRoomIdAtom,
  roomSettingsTabAtom,
  mobileDrawerOpenAtom,
  globalSearchOpenAtom,
  widgetsPanelOpenAtom,
} from '@/app/store/atoms';
import { useEscape } from '@/app/hooks/useEscape';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { useCanSendState } from '@/app/hooks/useCanSendState';
import { useWidgets } from '@/app/hooks/useWidgets';
import { useRoomThreadsUnread } from '@/app/hooks/useHasUnreadThreads';
import { useRoom, useRoomDetails } from '@/app/data';
import { FormattedTopic } from './FormattedTopic';
import { getRoomDisplayName, isVoiceRoom } from '@/util/matrix';
import { isModOnly, shortcutKey } from '@/app/features/keyboardShortcuts/keyEvents';
import { PinnedMessagesPopover } from './PinnedMessagesPopover';
import { JumpToDateModal } from './JumpToDateModal';
import { historyReadersIcon, historyReadersLabelKey } from './historyReaders';
import * as css from './RoomHeader.css';

interface RoomHeaderProps {
  client: MatrixClient;
  roomId: string;
  onJumpToEvent?: (eventId: string) => void;
  onStartCall?: (roomId: string, ring: boolean) => void;
  callActive?: boolean;
  othersInCall?: boolean;
  inCallElsewhere?: boolean;
}

export function RoomHeader({
  client,
  roomId,
  onJumpToEvent,
  onStartCall,
  callActive = false,
  othersInCall = false,
  inCallElsewhere = false,
}: RoomHeaderProps) {
  const { t } = useTranslation();
  const toggleMembersPanel = useSetAtom(membersPanelOpenAtom);
  const setThreadsPanelView = useSetAtom(threadsPanelViewAtom);
  const membersPanelOpen = useAtomValue(membersPanelOpenAtom);
  const threadsPanelView = useAtomValue(threadsPanelViewAtom);
  const [mediaPanelOpen, setMediaPanelOpen] = useAtom(mediaPanelOpenAtom);
  const [widgetsPanelOpen, setWidgetsPanelOpen] = useAtom(widgetsPanelOpenAtom);
  const { widgets } = useWidgets(client, roomId);
  // Shown while the room has widgets, or while the panel is open (to close it again)
  const showWidgets = widgets.length > 0 || widgetsPanelOpen;
  const widgetsLabel = t('room.widgets.headerTooltip', { count: widgets.length });
  const setRoomSettingsId = useSetAtom(roomSettingsRoomIdAtom);
  const setRoomSettingsTab = useSetAtom(roomSettingsTabAtom);
  const threadsUnread = useRoomThreadsUnread(roomId);
  const room = useRoom(roomId);
  const encrypted = room?.isEncrypted ?? false;
  const [showPinned, setShowPinned] = useState(false);
  const merged = useMediaQuery('(max-width: 768px)');
  const setDrawerOpen = useSetAtom(mobileDrawerOpenAtom);

  useEffect(() => {
    if (!onJumpToEvent) return;
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isModOnly(e) || e.altKey || e.shiftKey) return;
      if (shortcutKey(e) !== 'p') return;
      e.preventDefault();
      setShowPinned((v) => !v);
      setShowTopic(false);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onJumpToEvent]);
  const [showTopic, setShowTopic] = useState(false);
  // Calls are available in any joined room (DM or group) that isn't a space.
  const can = useCanSendState(roomId);
  const canJoinCall = can('org.matrix.msc3401.call.member');
  const callSupported = (() => {
    if (!room) return false;
    return !room.isInvite;
  })();
  // Voice rooms are joined from the sidebar, so the header button is not an entry point there.
  const openGlobalSearch = useSetAtom(globalSearchOpenAtom);
  const { openContextMenu } = useContextMenu();
  const [showJumpToDate, setShowJumpToDate] = useState(false);
  const isVoice = isVoiceRoom(room);
  const joinsRunningCall = othersInCall || inCallElsewhere;
  const callLive = callActive || joinsRunningCall;
  const callDisabled = callActive || isVoice || !canJoinCall;
  const callLabel = isVoice
    ? t('room.joinVoice')
    : callActive
      ? t('call.callActive')
      : inCallElsewhere
        ? t('call.joinHere')
        : othersInCall
          ? t('call.joinCall')
          : t('call.startCall');
  // Why the button cannot act, said out loud where the button is: a bare disabled phone
  // gives no hint, and its tooltip never opens while it stays disabled.
  const callDisabledReason = callActive
    ? null
    : isVoice
      ? t('call.voiceRoomJoinFromList')
      : !canJoinCall
        ? t('call.noPermission')
        : null;
  const callButtonLabel = callDisabledReason ? `${callLabel}: ${callDisabledReason}` : callLabel;
  const callTooltip =
    inCallElsewhere && !callActive && !isVoice ? (
      <>
        {t('call.inCallElsewhere')}
        <br />
        {callLabel}
      </>
    ) : callDisabledReason ? (
      <>
        {callLabel}
        <br />
        {callDisabledReason}
      </>
    ) : (
      callLabel
    );
  const hasLeftHeaderActions =
    (callSupported && onStartCall !== undefined) || onJumpToEvent !== undefined;

  const pinnedAnchorRef = useRef<HTMLDivElement>(null);

  const topicPanelRef = useRef<HTMLDivElement>(null);
  useEscape(showTopic, () => setShowTopic(false));
  useEffect(() => {
    if (!showTopic) return;
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        topicPanelRef.current &&
        !topicPanelRef.current.contains(target) &&
        !(target instanceof Element && target.closest('[data-topic-trigger]'))
      ) {
        setShowTopic(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [showTopic]);

  useEffect(() => {
    setShowTopic(false);
    setShowJumpToDate(false);
  }, [roomId]);

  const roomName = getRoomDisplayName(room) ?? roomId;
  const topic = room?.topic?.trim() ?? '';
  const details = useRoomDetails(room ? roomId : null);
  const topicDetails = showTopic ? details : null;
  const historyReaders = details?.historyReaders;
  const historyLabel = historyReaders ? t(historyReadersLabelKey(historyReaders)) : null;
  const historyIcon = historyReaders ? historyReadersIcon(historyReaders) : null;
  const HistoryIcon =
    historyIcon === 'eye'
      ? EyeIcon
      : historyIcon === 'clock-counter-clockwise'
        ? ClockCounterClockwiseIcon
        : EyeSlashIcon;

  return (
    <div className={css.headerWrapper}>
      {/* Main header bar */}
      <div className={css.header}>
        {merged && (
          <button
            type="button"
            className={css.headerBtn}
            onClick={() => setDrawerOpen(true)}
            aria-label={t('common.menu')}
          >
            <ListIcon size={20} />
          </button>
        )}
        <div className={css.nameContainer}>
          <div className={css.nameRow}>
            {isVoice ? (
              <SpeakerHighIcon size={16} className={css.roomIcon} weight="fill" />
            ) : (
              <HashStraightIcon size={16} className={css.roomIcon} />
            )}
            <Tooltip content={roomId}>
              <h1 className={css.roomName}>
                {room?.isEmpty ? (
                  <em>{t('room.emptyWas', { name: roomName })}</em>
                ) : room ? (
                  <bdi>{roomName}</bdi>
                ) : (
                  <span
                    className={css.roomNameSkeleton}
                    role="status"
                    aria-label={t('common.loading')}
                  />
                )}
              </h1>
            </Tooltip>
            {room && !room.isSpace && (
              <Tooltip
                content={encrypted ? t('encryption.encrypted') : t('encryption.notEncrypted')}
              >
                <button
                  type="button"
                  className={encrypted ? css.encryptionBtn : css.encryptionBtnOff}
                  aria-label={encrypted ? t('encryption.encrypted') : t('encryption.notEncrypted')}
                  onClick={() => {
                    setRoomSettingsTab('general');
                    setRoomSettingsId(roomId);
                  }}
                >
                  {encrypted ? (
                    <LockSimpleIcon size={14} weight="fill" />
                  ) : (
                    <LockSimpleOpenIcon size={14} />
                  )}
                </button>
              </Tooltip>
            )}
            {room && !room.isSpace && historyLabel && (
              <Tooltip content={historyLabel}>
                <button
                  type="button"
                  className={css.encryptionBtn}
                  aria-label={historyLabel}
                  onClick={() => {
                    setRoomSettingsTab('general');
                    setRoomSettingsId(roomId);
                  }}
                >
                  <HistoryIcon size={14} />
                </button>
              </Tooltip>
            )}
          </div>
          {topic && (
            <>
              <span className={css.topicDivider} />
              <button
                type="button"
                className={css.topicTrigger}
                data-topic-trigger="true"
                aria-expanded={showTopic}
                onClick={() => {
                  setShowTopic((v) => !v);
                  setShowPinned(false);
                }}
              >
                <bdi>{topic}</bdi>
              </button>
            </>
          )}
        </div>

        {/* Call button - available in DM and group rooms */}
        {callSupported && onStartCall && (
          <Tooltip content={callTooltip}>
            {/* The span takes the tooltip: a disabled button never hovers, so its reason
                would be unreachable. The button still says why in its label. */}
            <span className={css.callBtnWrap}>
              <button
                type="button"
                className={callLive ? css.headerBtnActive : css.headerBtn}
                aria-label={callButtonLabel}
                onClick={() => onStartCall(roomId, !joinsRunningCall)}
                disabled={callDisabled}
              >
                <PhoneIcon size={16} weight={callLive ? 'fill' : 'regular'} />
              </button>
            </span>
          </Tooltip>
        )}

        {/* Pinned button */}
        {onJumpToEvent && !merged && (
          <div ref={pinnedAnchorRef} className={css.headerBtnAnchor}>
            <Tooltip content={t('room.header.pinnedMessages')}>
              <button
                type="button"
                className={showPinned ? css.headerBtnActive : css.headerBtn}
                aria-label={t('room.header.pinnedMessages')}
                onClick={() => {
                  setShowPinned((v) => !v);
                  setShowTopic(false);
                }}
              >
                <PushPinIcon size={16} weight={showPinned ? 'fill' : 'regular'} />
              </button>
            </Tooltip>
          </div>
        )}

        {/* Jump to date button */}
        {onJumpToEvent && !merged && (
          <Tooltip content={t('room.jumpToDate.title')}>
            <button
              type="button"
              className={css.headerBtn}
              aria-label={t('room.jumpToDate.title')}
              onClick={() => {
                setShowJumpToDate(true);
                setShowPinned(false);
                setShowTopic(false);
              }}
            >
              <CalendarBlankIcon size={16} />
            </button>
          </Tooltip>
        )}

        {merged && (
          <>
            <button
              type="button"
              className={threadsPanelView ? css.headerBtnActive : css.headerBtn}
              aria-label={t('timeline.threads')}
              onClick={() => setThreadsPanelView((prev) => (prev ? null : { type: 'list' }))}
            >
              <span className={css.headerThreadIconWrap}>
                <ChatDotsIcon size={18} weight={threadsPanelView ? 'fill' : 'regular'} />
                {threadsUnread.unread && (
                  <span
                    className={
                      threadsUnread.mentions > 0 ? css.headerThreadDotMention : css.headerThreadDot
                    }
                  />
                )}
              </span>
            </button>
            <button
              type="button"
              className={membersPanelOpen ? css.headerBtnActive : css.headerBtn}
              aria-label={t('common.members')}
              onClick={() => toggleMembersPanel((v) => !v)}
            >
              <UsersIcon size={18} weight={membersPanelOpen ? 'fill' : 'regular'} />
            </button>
            <div ref={pinnedAnchorRef} className={css.headerBtnAnchor}>
              <button
                type="button"
                className={css.headerBtn}
                aria-label={t('common.more', { defaultValue: 'More' })}
                onClick={(e) =>
                  openContextMenu(e, [
                    ...(onJumpToEvent
                      ? [
                          {
                            label: t('room.header.pinnedMessages'),
                            icon: <PushPinIcon size={18} />,
                            onClick: () => {
                              setShowPinned(true);
                              setShowTopic(false);
                            },
                          },
                          {
                            label: t('room.jumpToDate.title'),
                            icon: <CalendarBlankIcon size={18} />,
                            onClick: () => {
                              setShowJumpToDate(true);
                              setShowPinned(false);
                              setShowTopic(false);
                            },
                          },
                        ]
                      : []),
                    {
                      label: t('timeline.mediaLinksAndDocs'),
                      icon: <ImagesIcon size={18} />,
                      onClick: () => setMediaPanelOpen((v) => !v),
                    },
                    ...(showWidgets
                      ? [
                          {
                            label: widgetsLabel,
                            icon: <PuzzlePieceIcon size={18} />,
                            onClick: () => setWidgetsPanelOpen((v) => !v),
                          },
                        ]
                      : []),
                    {
                      label: t('roomSwitcher.title'),
                      icon: <MagnifyingGlassIcon size={18} />,
                      onClick: () => openGlobalSearch(true),
                    },
                  ])
                }
              >
                <DotsThreeVerticalIcon size={20} weight="bold" />
              </button>
            </div>
          </>
        )}

        <div className={css.desktopOnly}>
          {hasLeftHeaderActions && <div className={css.headerDivider} />}

          <Tooltip content={t('timeline.mediaLinksAndDocs')}>
            <button
              type="button"
              className={mediaPanelOpen ? css.headerBtnActive : css.headerBtn}
              aria-label={t('timeline.mediaLinksAndDocs')}
              aria-pressed={mediaPanelOpen}
              onClick={() => setMediaPanelOpen((v) => !v)}
            >
              <ImagesIcon size={16} weight={mediaPanelOpen ? 'fill' : 'regular'} />
            </button>
          </Tooltip>

          {/* Threads toggle button */}
          <Tooltip content={t('timeline.threads')}>
            <button
              type="button"
              className={threadsPanelView ? css.headerBtnActive : css.headerBtn}
              aria-label={t('timeline.threads')}
              onClick={() => setThreadsPanelView((prev) => (prev ? null : { type: 'list' }))}
            >
              <span className={css.headerThreadIconWrap}>
                <ChatDotsIcon size={16} weight={threadsPanelView ? 'fill' : 'regular'} />
                {threadsUnread.unread && (
                  <span
                    className={
                      threadsUnread.mentions > 0 ? css.headerThreadDotMention : css.headerThreadDot
                    }
                  />
                )}
              </span>
            </button>
          </Tooltip>

          {showWidgets && (
            <Tooltip content={widgetsLabel}>
              <button
                type="button"
                className={widgetsPanelOpen ? css.headerBtnActive : css.headerBtn}
                aria-label={widgetsLabel}
                aria-pressed={widgetsPanelOpen}
                onClick={() => setWidgetsPanelOpen((v) => !v)}
              >
                <PuzzlePieceIcon size={16} weight={widgetsPanelOpen ? 'fill' : 'regular'} />
              </button>
            </Tooltip>
          )}

          {/* Members toggle button */}
          <Tooltip content={t('common.members')}>
            <button
              type="button"
              className={membersPanelOpen ? css.headerBtnActive : css.headerBtn}
              aria-label={t('common.members')}
              onClick={() => toggleMembersPanel((v) => !v)}
            >
              <UsersIcon size={16} weight={membersPanelOpen ? 'fill' : 'regular'} />
            </button>
          </Tooltip>
        </div>
      </div>

      {/* Pinned messages */}
      {showPinned && onJumpToEvent && (
        <PinnedMessagesPopover
          client={client}
          roomId={roomId}
          open
          onClose={() => setShowPinned(false)}
          anchorRef={pinnedAnchorRef}
          onJumpTo={onJumpToEvent}
        />
      )}

      {onJumpToEvent && (
        <JumpToDateModal
          open={showJumpToDate}
          onClose={() => setShowJumpToDate(false)}
          client={client}
          roomId={roomId}
          onJump={onJumpToEvent}
        />
      )}

      {showTopic && (
        <div ref={topicPanelRef}>
          <div className={css.topicPanel}>
            <FormattedTopic
              client={client}
              topic={topicDetails?.topic ?? topic}
              html={topicDetails?.topicHtml}
              className={css.topicPanelText}
            />
          </div>
        </div>
      )}
    </div>
  );
}
