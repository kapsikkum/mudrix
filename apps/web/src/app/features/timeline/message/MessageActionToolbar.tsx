import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { EventEntry as MatrixEvent } from './entry';
import { Tooltip } from '@/app/components/Tooltip';
import {
  ChatDotsIcon,
  SmileyIcon,
  PushPinIcon,
  PushPinSlashIcon,
  PencilSimpleIcon,
  XSquareIcon,
  EyeSlashIcon,
  DotsThreeVerticalIcon,
} from '@phosphor-icons/react';
import * as css from '../Timeline.css';
import { ArrowBendUpLeftIcon } from '@/app/components/icons/directional';
import { shouldPlaceActionsBelowRow } from './toolbarPlacement';

interface MessageActionToolbarProps {
  event: MatrixEvent;
  canEdit: boolean;
  canPin: boolean;
  canReact: boolean;
  canReply: boolean;
  canEndPoll: boolean;
  isPinned: boolean;
  canHideMedia: boolean;
  onHideMedia: () => void;
  onReply: (event: MatrixEvent) => void;
  onReact: (event: MatrixEvent, anchor?: HTMLElement) => void;
  onEdit: (event: MatrixEvent) => void;
  onEndPoll: (event: MatrixEvent) => void;
  onPin: () => void;
  onThreadClick?: (event: MatrixEvent) => void;
  onMore?: (e: React.MouseEvent) => void;
  /** Bubble layout: the toolbar sits beside the bubble instead of at the row's far edge. */
  beside?: boolean;
}

export const MessageActionToolbar = memo(function MessageActionToolbar({
  event,
  canEdit,
  canPin,
  canReact,
  canReply,
  canEndPoll,
  isPinned,
  canHideMedia,
  onHideMedia,
  onReply,
  onReact,
  onEdit,
  onEndPoll,
  onPin,
  onThreadClick,
  onMore,
  beside,
}: MessageActionToolbarProps) {
  const { t } = useTranslation();

  // Near the top of the timeline the toolbar's usual spot above the row is clipped by the scroll
  // container (under the room header) and cannot be clicked, so it flips below the row. The
  // toolbar mounts when the row is hovered/focused, so measuring on mount (before paint), on
  // entering it, and as the timeline scrolls keeps it on screen.
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [below, setBelow] = useState(false);
  const measure = useCallback(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const anchor = el.offsetParent instanceof HTMLElement ? el.offsetParent : el;
    const container = el.closest(`.${css.timelineContainer}`);
    const containerTop = container?.getBoundingClientRect().top ?? 0;
    setBelow(shouldPlaceActionsBelowRow(anchor.getBoundingClientRect().top, containerTop));
  }, []);
  useLayoutEffect(measure, [measure]);
  useEffect(() => {
    window.addEventListener('scroll', measure, { capture: true, passive: true });
    return () => window.removeEventListener('scroll', measure, true);
  }, [measure]);

  const handleReply = useCallback(() => onReply(event), [onReply, event]);
  const handleThreadClick = useCallback(() => onThreadClick?.(event), [onThreadClick, event]);
  const handleReact = useCallback(
    (e: React.MouseEvent) => onReact(event, e.currentTarget as HTMLElement),
    [onReact, event]
  );
  const handleEdit = useCallback(() => onEdit(event), [onEdit, event]);
  const handleEndPoll = useCallback(() => onEndPoll(event), [onEndPoll, event]);

  return (
    <div
      ref={toolbarRef}
      className={`${css.msgActions} ${css.actionsVisible}${beside ? ` ${css.msgActionsBeside}` : ''}`}
      style={
        below
          ? beside
            ? { transform: 'translateY(6px)' }
            : { top: 'auto', bottom: '-30px' }
          : undefined
      }
      onMouseEnter={measure}
      onFocus={measure}
    >
      {canReply && (
        <Tooltip content={t('timeline.reply')} placement="top">
          <button
            type="button"
            className={css.msgActionBtn}
            aria-label={t('timeline.reply')}
            onClick={handleReply}
          >
            <ArrowBendUpLeftIcon size={16} />
          </button>
        </Tooltip>
      )}
      {canReply && onThreadClick && (
        <Tooltip content={t('timeline.replyInThread')} placement="top">
          <button
            type="button"
            className={css.msgActionBtn}
            aria-label={t('timeline.replyInThread')}
            onClick={handleThreadClick}
          >
            <ChatDotsIcon size={16} />
          </button>
        </Tooltip>
      )}
      {canReact && (
        <Tooltip content={t('timeline.react')} placement="top">
          <button
            type="button"
            className={css.msgActionBtn}
            aria-label={t('timeline.react')}
            onClick={handleReact}
          >
            <SmileyIcon size={16} />
          </button>
        </Tooltip>
      )}
      {canPin && (
        <Tooltip content={isPinned ? t('timeline.unpin') : t('timeline.pin')} placement="top">
          <button
            type="button"
            className={isPinned ? css.msgActionBtnPinned : css.msgActionBtn}
            aria-label={isPinned ? t('timeline.unpin') : t('timeline.pin')}
            onClick={onPin}
          >
            {isPinned ? <PushPinSlashIcon size={16} /> : <PushPinIcon size={16} />}
          </button>
        </Tooltip>
      )}
      {canEdit && (
        <Tooltip content={t('common.edit')} placement="top">
          <button
            type="button"
            className={css.msgActionBtn}
            aria-label={t('common.edit')}
            onClick={handleEdit}
          >
            <PencilSimpleIcon size={16} />
          </button>
        </Tooltip>
      )}
      {canEndPoll && (
        <Tooltip content={t('timeline.poll.end')} placement="top">
          <button
            type="button"
            className={css.msgActionBtn}
            aria-label={t('timeline.poll.end')}
            onClick={handleEndPoll}
          >
            <XSquareIcon size={16} />
          </button>
        </Tooltip>
      )}
      {canHideMedia && (
        <Tooltip content={t('timeline.hideMedia')} placement="top">
          <button
            type="button"
            className={css.msgActionBtn}
            aria-label={t('timeline.hideMedia')}
            onClick={onHideMedia}
          >
            <EyeSlashIcon size={16} />
          </button>
        </Tooltip>
      )}
      {onMore && (
        <Tooltip content={t('common.more')} placement="top">
          <button
            type="button"
            className={css.msgActionBtn}
            aria-label={t('common.more')}
            onClick={onMore}
          >
            <DotsThreeVerticalIcon size={16} weight="bold" />
          </button>
        </Tooltip>
      )}
    </div>
  );
});
