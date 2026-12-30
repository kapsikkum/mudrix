import { memo, useEffect, useMemo } from 'react';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { FileAudioIcon, FileTextIcon, WarningIcon, XIcon } from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { isDesktop } from '@/bridge/desktop';
import { prettifyLinksAtom } from '@/app/store/atoms';
import { Avatar } from '@/app/components/Avatar';
import { IconButton } from '@/app/components/Button';
import type { TimelineItem } from '@/app/hooks/useTimeline';
import { useMessageLayout } from '@/app/hooks/useMessageLayout';
import { useUserProfile } from '@/app/hooks/useUserProfile';
import { useUsernameColor } from '@/app/hooks/useUsernameColor';
import { useRoleNameColor } from '@/app/features/space/spaceRoles';
import { formatFileSize, formatTime } from '@/util/format';
import { formatUserId } from '@/util/matrix';
import { renderRichTextHtml } from '../message/content';
import { textRenderContent } from '../message/textContent';
import {
  cancelOutgoing,
  retryOutgoing,
  useOutboxBusy,
  type OutgoingFile,
  type OutgoingMessage,
} from './outbox';
import * as timelineCss from '../Timeline.css';
import * as css from './OutgoingMessages.css';

function FilePreview({ item, single }: { item: OutgoingFile; single: boolean }) {
  const { file, previewUrl, spoiler } = item;
  const mediaClass = [single ? css.media : css.mediaTile, spoiler ? css.spoiler : null]
    .filter(Boolean)
    .join(' ');
  if (previewUrl && file.type.startsWith('image/')) {
    return <img src={previewUrl} alt={file.name} className={mediaClass} draggable={false} />;
  }
  if (previewUrl && file.type.startsWith('video/')) {
    return <video src={previewUrl} className={mediaClass} muted preload="metadata" playsInline />;
  }
  const Icon = file.type.startsWith('audio/') ? FileAudioIcon : FileTextIcon;
  return (
    <div className={timelineCss.fileCard}>
      <span className={timelineCss.fileIcon}>
        <Icon size={20} />
      </span>
      <span className={timelineCss.fileInfo}>
        <span className={timelineCss.fileName} title={file.name}>
          {file.name}
        </span>
        <span className={timelineCss.fileSize}>{formatFileSize(file.size)}</span>
      </span>
    </div>
  );
}

function OutgoingStatus({ message }: { message: OutgoingMessage }) {
  const { t } = useTranslation();
  const { id, phase, progress, error } = message;

  if (phase === 'failed') {
    return (
      <div className={timelineCss.sendFailedRow} role="alert">
        <WarningIcon size={14} className={timelineCss.sendFailedIcon} />
        <span className={timelineCss.sendFailedText}>
          {t('timeline.uploadFailed', { error: error ?? '' })}
        </span>
        <button
          type="button"
          className={timelineCss.sendRetryBtn}
          onClick={() => retryOutgoing(id)}
        >
          {t('common.retry')}
        </button>
        <button
          type="button"
          className={timelineCss.sendDiscardBtn}
          onClick={() => cancelOutgoing(id)}
        >
          {t('common.remove')}
        </button>
      </div>
    );
  }

  // A browser doesn't say how far an upload is, so there the bar only moves
  const percent = progress ? Math.min(100, Math.round(progress * 100)) : null;
  const label =
    phase === 'preparing'
      ? t('composer.compressing', { percent: percent ?? 0 })
      : phase === 'sending' || percent === 100
        ? t('timeline.sending')
        : percent === null
          ? t('attachment.uploading')
          : `${t('attachment.uploading')} ${percent}%`;
  return (
    <div className={css.status}>
      <div
        className={css.track}
        role="progressbar"
        aria-label={t('attachment.uploading')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
      >
        {percent === null ? (
          <div className={css.fillUnknown} />
        ) : (
          <div className={css.fill} style={{ width: `${percent}%` }} />
        )}
      </div>
      <span className={css.label}>{label}</span>
      {phase !== 'sending' && (
        <IconButton
          size="xs"
          className={css.cancel}
          onClick={() => cancelOutgoing(id)}
          aria-label={t('composer.cancelUpload')}
        >
          <XIcon size={12} weight="bold" />
        </IconButton>
      )}
    </div>
  );
}

/** As the core groups messages: the same sender within five minutes, and not a reply */
const GROUP_WINDOW_MS = 5 * 60 * 1000;

function continues(message: OutgoingMessage, item: TimelineItem | undefined): boolean {
  return (
    !!item &&
    item.isOwn &&
    !item.isSystemMessage &&
    item.event.content.type !== 'call' &&
    !item.personaAccountName &&
    !message.replyTo &&
    message.createdAt - item.event.timestamp < GROUP_WINDOW_MS
  );
}

interface RowProps {
  message: OutgoingMessage;
  isGrouped: boolean;
  client: MudrixClient;
  roomId: string;
}

const OutgoingRow = memo(function OutgoingRow({ message, isGrouped, client, roomId }: RowProps) {
  const { i18n } = useTranslation();
  const prettifyLinks = useAtomValue(prettifyLinksAtom);
  const layout = useMessageLayout();
  const myId = client.userId() ?? '';
  const profile = useUserProfile(myId, roomId);
  const roleColorFor = useRoleNameColor(roomId);
  const colorFor = useUsernameColor();
  const name = profile?.displayName ?? formatUserId(myId);
  const color = roleColorFor(myId, profile?.powerLevel ?? 0) ?? colorFor(myId);
  const { text, files } = message;
  const html = useMemo(
    () =>
      text
        ? renderRichTextHtml(textRenderContent(text.body, text.html), myId, prettifyLinks)
        : null,
    [text, myId, prettifyLinks]
  );
  const media = files.filter((f) => /^(image|video)\//.test(f.file.type) && f.previewUrl);
  const others = files.filter((f) => !media.includes(f));
  const isBubble = layout === 'classic';
  // Its red doesn't show on the bubble's own colour
  const failedBelow = isBubble && message.phase === 'failed';
  const body = html && (
    <div className={css.text} dir="auto" dangerouslySetInnerHTML={{ __html: html }} />
  );
  // Where the text will be once it is sent: under a lone picture or video, else ahead of the files
  const isCaption = files.length === 1 && media.length === 1;
  const contentClass = isBubble
    ? isGrouped
      ? timelineCss.msgContentClassicGroupedOwn
      : timelineCss.msgContentClassicOwn
    : css.content;

  const content = (
    <div className={contentClass}>
      {!isCaption && body}
      {media.length > 0 && (
        <div className={css.mediaRow}>
          {media.map((item) => (
            <FilePreview key={item.id} item={item} single={media.length === 1} />
          ))}
        </div>
      )}
      {others.map((item) => (
        <FilePreview key={item.id} item={item} single />
      ))}
      {isCaption && body}
      {!failedBelow && <OutgoingStatus message={message} />}
    </div>
  );

  return (
    <div
      className={`${isGrouped ? timelineCss.msgRowGrouped : timelineCss.msgRow} ${timelineCss.msgRowOwn}`}
      role="group"
    >
      <div className={timelineCss.msgHoverRegion}>
        <div className={timelineCss.msgAvatarCol}>
          {!isGrouped && (
            <Avatar
              name={name}
              id={myId}
              mxcUrl={profile?.avatarMxc ?? undefined}
              client={client}
              size={isBubble ? 'xs' : 'sm'}
              placeholder="logo"
            />
          )}
        </div>
        <div className={timelineCss.msgBody}>
          {!isGrouped && (
            <div className={timelineCss.msgMeta}>
              <span className={css.sender} style={color ? { color } : undefined}>
                <bdi>{name}</bdi>
              </span>
              {!isBubble && (
                <span className={timelineCss.msgTimeShown}>
                  {formatTime(message.createdAt, i18n.language)}
                </span>
              )}
            </div>
          )}
          {isBubble ? <div className={timelineCss.msgBubbleRowOwn}>{content}</div> : content}
          {failedBelow && <OutgoingStatus message={message} />}
        </div>
      </div>
    </div>
  );
});

/** What was just sent with files, shown under the newest message until it is really out. */
export function OutgoingMessages({
  messages,
  after,
  client,
  roomId,
}: {
  messages: OutgoingMessage[];
  /** The newest message above them */
  after: TimelineItem | undefined;
  client: MudrixClient;
  roomId: string;
}) {
  const canGroup = useMessageLayout() !== 'compact';
  return messages.map((message, i) => (
    <OutgoingRow
      key={message.id}
      message={message}
      isGrouped={canGroup && (i > 0 ? !message.replyTo : continues(message, after))}
      client={client}
      roomId={roomId}
    />
  ));
}

/**
 * Asks before a browser tab is closed or reloaded while something is still uploading. The desktop
 * app stays in the tray when its window closes, and a question must not hold up quitting it.
 */
export function useOutboxGuard(): void {
  const busy = useOutboxBusy();
  useEffect(() => {
    if (!busy || isDesktop) return undefined;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [busy]);
}
