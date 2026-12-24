import { useCallback, useEffect, useRef, useState } from 'react';
import {
  SpeakerHighIcon,
  HashStraightIcon,
  BellSlashIcon,
  DotsThreeVerticalIcon,
  PhoneIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { Avatar } from '@/app/components/Avatar';
import { Tooltip } from '@/app/components/Tooltip';
import { ListDecoration, ListNameplate } from '@/app/features/profile/ListCosmetics';
import type { DotPresence, NameplateId } from '@/util/profileCosmetics';
import { RoomVoiceParticipants } from '@/app/features/voice/VoiceParticipants';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useTouchUi } from '@/app/hooks/useUiDensitySync';
import { isMenuOpenKey, syntheticMouseEvent } from '@/app/hooks/useContextMenu';
import * as css from './ChatListItem.css';
import { vars } from '@/theme/vars.css';

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** Time since the first person joined the call. */
function CallTimer({ roomId }: { roomId: string }) {
  const client = getMatrixClientOrNull();
  const [since, setSince] = useState<number | null>(null);
  useEffect(() => {
    if (!client) return undefined;
    const subscription = client.watchCallMembers(roomId, (members) =>
      setSince(members.length > 0 ? Math.min(...members.map((m) => m.joinedAt)) : null)
    );
    return () => subscription.cancel();
  }, [client, roomId]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (since === null) return null;
  return <span className={css.callTimer}>{formatElapsed(now - since)}</span>;
}

const PRESENCE_CLASS: Record<DotPresence, string> = {
  online: css.presenceOnline,
  unavailable: css.presenceIdle,
  dnd: css.presenceDnd,
  offline: css.presenceOffline,
};

interface ChatListItemProps {
  name: string;
  /** Everyone else left; `name` is what the room was called before */
  formerName?: boolean;
  roomId: string;
  avatarMxc?: string | null;
  avatarUrl?: string | null;
  avatarPlaceholder?: 'initial' | 'logo';
  /** Picks the placeholder colour (the other person of a DM); the room id when missing */
  avatarId?: string | null;
  isActive: boolean;
  unread?: number;
  hasNotif?: boolean;
  /** Unread messages that don't notify; shown as a dot when there is no badge */
  hasActivity?: boolean;
  hasVoiceRoom?: boolean;
  hasActiveCall?: boolean;
  isInCall?: boolean;
  isMuted?: boolean;
  showTypeBadge?: boolean;
  hideAvatar?: boolean;
  voiceMembers?: string[];
  /** People in the voice channel can be dragged to another channel */
  canMoveVoiceUsers?: boolean;
  compactVoice?: boolean;
  /** One-line preview of the latest message, under the name; takes the status line's slot */
  preview?: string | null;
  /** DM rows: avatar decoration id (static overlay), presence dot and custom status line. */
  decoration?: string | null;
  nameplate?: NameplateId | null;
  /** Fixed 44px row (DM list) so rows match with or without a status line. */
  fixedHeight?: boolean;
  presence?: DotPresence;
  statusEmoji?: string;
  statusText?: string;
  /** Receives the row element so callers can lazily load per-row data when it scrolls into view. */
  rowRef?: (el: HTMLDivElement | null) => void;
  onClick: () => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onMenuClick?: (e: React.MouseEvent) => void;
}

export function ChatListItem({
  name,
  formerName,
  roomId,
  avatarMxc,
  avatarUrl,
  avatarPlaceholder,
  avatarId,
  isActive,
  unread,
  hasNotif,
  hasActivity,
  hasVoiceRoom,
  hasActiveCall,
  isInCall,
  isMuted,
  showTypeBadge,
  hideAvatar,
  voiceMembers,
  canMoveVoiceUsers,
  compactVoice,
  preview,
  decoration,
  nameplate,
  fixedHeight,
  presence,
  statusEmoji,
  statusText,
  rowRef: externalRowRef,
  onClick,
  onDoubleClick,
  onContextMenu,
  onMenuClick,
}: ChatListItemProps) {
  const { t } = useTranslation();
  const label = formerName ? <em>{t('room.emptyWas', { name })}</em> : name;
  const client = getMatrixClientOrNull();
  const touchUi = useTouchUi();
  const itemClass = css.roomItem;
  const prevUnreadRef = useRef<number | undefined>(undefined);
  const [bumping, setBumping] = useState(false);
  const rowRef = useRef<HTMLDivElement>(null);

  const setRowEl = useCallback(
    (el: HTMLDivElement | null) => {
      rowRef.current = el;
      externalRowRef?.(el);
    },
    [externalRowRef]
  );

  const badgeCount = Math.max(unread ?? 0, hasNotif ? 1 : 0);
  const showActivity = !isMuted && badgeCount === 0 && !!hasActivity;
  // A nameplate row carries its call state as a pill beside the name, the reference's badge slot;
  // a plain row keeps the small phone badge on the right.
  const nameBadge =
    nameplate && (hasActiveCall || isInCall) ? (
      <span className={css.nameBadge} title={t('call.inProgress')}>
        <PhoneIcon size={11} weight="fill" aria-hidden />
        {t('call.live')}
      </span>
    ) : null;

  const openMenuAt = useCallback(
    (x: number, y: number) => {
      onMenuClick?.(syntheticMouseEvent(x, y, rowRef.current));
    },
    [onMenuClick]
  );

  useEffect(() => {
    if (prevUnreadRef.current !== undefined && (unread ?? 0) > prevUnreadRef.current) {
      setBumping(true);
      const timer = setTimeout(() => setBumping(false), 150);
      prevUnreadRef.current = unread;
      return () => clearTimeout(timer);
    }
    prevUnreadRef.current = unread;
  }, [unread]);

  return (
    <div>
      <div
        ref={setRowEl}
        className={itemClass}
        data-active={isActive}
        data-nameplate={nameplate ? 'true' : undefined}
        data-has-notif={
          (!isMuted && (hasNotif || (unread ?? 0) > 0)) || showActivity ? 'true' : undefined
        }
        data-in-call={isInCall ? 'true' : undefined}
        data-fixed-height={fixedHeight ? 'true' : undefined}
        onClick={onClick}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
        role="button"
        tabIndex={0}
        aria-current={isActive ? 'page' : undefined}
        onKeyDown={(e) => {
          if (isMenuOpenKey(e)) {
            e.preventDefault();
            openMenuAt(0, 0);
            return;
          }
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onClick();
          }
        }}
      >
        {nameplate && <ListNameplate nameplate={nameplate} client={client} />}
        {/* Avatar with optional type badge */}
        {showTypeBadge && hideAvatar ? (
          <span
            className={hasVoiceRoom && isInCall ? css.roomTypeIconVoice : css.roomTypeIcon}
            style={
              hasVoiceRoom && isInCall
                ? { color: vars.color.success }
                : isActive
                  ? { color: vars.color.textPrimary }
                  : undefined
            }
            title={hasVoiceRoom ? t('room.joinVoice') : undefined}
          >
            {hasVoiceRoom ? (
              <SpeakerHighIcon size={20} weight="fill" />
            ) : (
              <HashStraightIcon size={20} weight="bold" />
            )}
          </span>
        ) : (
          <span className={css.avatarWrap}>
            <span className={css.chatAvatar}>
              {avatarUrl ? (
                <img src={avatarUrl} alt={name} className={css.chatAvatarImg} />
              ) : (
                <Avatar
                  name={name}
                  id={avatarId ?? roomId}
                  mxcUrl={avatarMxc ?? null}
                  client={client ?? undefined}
                  size={touchUi ? 'fill' : 'sm'}
                  placeholder={avatarPlaceholder}
                />
              )}
            </span>
            {decoration && <ListDecoration decoration={decoration} client={client} />}
            {presence && (
              <span
                className={`${css.presenceDot} ${PRESENCE_CLASS[presence]}`}
                aria-hidden="true"
              />
            )}
            {showTypeBadge && (
              <span
                className={hasVoiceRoom && isInCall ? css.roomTypeBadgeVoice : css.roomTypeBadge}
                style={
                  hasVoiceRoom && isInCall
                    ? { color: vars.color.success }
                    : isActive
                      ? { color: vars.color.textPrimary }
                      : undefined
                }
                title={hasVoiceRoom ? t('room.joinVoice') : undefined}
              >
                {hasVoiceRoom ? (
                  <SpeakerHighIcon size={11} weight="fill" />
                ) : (
                  <HashStraightIcon size={11} weight="bold" />
                )}
              </span>
            )}
          </span>
        )}

        <span
          className={[css.chatTextColumn, preview ? css.chatTextStack : '']
            .filter(Boolean)
            .join(' ')}
        >
          <span className={css.nameLine}>
            <span className={css.chatTextContent}>{label}</span>
            {nameBadge}
          </span>
          {(statusEmoji || statusText) && (
            <span className={css.chatStatusLine} title={statusText || undefined}>
              {statusEmoji && <span className={css.chatStatusEmoji}>{statusEmoji}</span>}
              {statusText && <span className={css.chatStatusText}>{statusText}</span>}
            </span>
          )}
          {/* A custom status is the person's own line, so it wins the second line over a preview */}
          {preview && !statusEmoji && !statusText && (
            <span className={css.chatPreview} title={preview}>
              {preview}
            </span>
          )}
        </span>

        <span className={css.itemBadges}>
          {hasVoiceRoom && !!voiceMembers && voiceMembers.length > 0 && (
            <CallTimer roomId={roomId} />
          )}
          {hasActiveCall && !nameplate && (
            <span className={css.callBadge} title={t('call.joinCall')}>
              <PhoneIcon size={14} weight="fill" />
            </span>
          )}

          {isMuted && (
            <span className={css.mutedBadge} title={t('room.notifications.mute')}>
              <BellSlashIcon size={13} />
            </span>
          )}

          {badgeCount > 0 ? (
            <span
              className={[hasNotif ? css.roomBadgeNotif : css.roomBadge, bumping && css.badgeBump]
                .filter(Boolean)
                .join(' ')}
            >
              {badgeCount > 99 ? '99+' : badgeCount}
            </span>
          ) : showActivity ? (
            <span className={css.activityDot} />
          ) : null}
        </span>

        {onMenuClick && (
          <Tooltip content={t('common.menu')}>
            <button
              type="button"
              className={css.itemMenuButton}
              aria-label={`${t('common.menu')}: ${name}`}
              onClick={onMenuClick}
            >
              <DotsThreeVerticalIcon size={16} weight="bold" />
            </button>
          </Tooltip>
        )}
      </div>
      {/* Voice participants list: only mounted for rooms that actually have a voice room */}
      {hasVoiceRoom && !!voiceMembers && voiceMembers.length > 0 && (
        <RoomVoiceParticipants
          userIds={voiceMembers}
          roomId={roomId}
          compact={compactVoice}
          draggable={canMoveVoiceUsers}
        />
      )}
    </div>
  );
}
