import { createElement, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { watchRoomPills } from '../roomPills';
import { useTranslation } from 'react-i18next';
import { useAtomValue, useStore } from 'jotai';
import type {
  MediaInfo,
  RoomTimeline,
  UtdReason,
  MudrixClient as MatrixClient,
} from '@mudrix/core';
import {
  FileTextIcon,
  DownloadSimpleIcon,
  ProhibitIcon,
  LockIcon,
  ShieldCheckIcon,
  TrashIcon,
  MapPinIcon,
  ArrowsOutSimpleIcon,
  StickerIcon,
  EyeIcon,
  SpinnerGapIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { CopyButton } from '@/app/components/Button';
import { Tooltip } from '@/app/components/Tooltip';
import { highlightQuery } from '@/app/hooks/useSearch';
import { isDesktop, isLinuxDesktop } from '@/bridge/desktop';
import { isRtl } from '@/i18n/direction';
import { htmlDirection, textDirection } from '@/util/textDirection';
import { useRoom } from '@/app/data';
import {
  renderTextContent,
  isRenderedEmojiOnly,
  getMediaCaption,
  textRenderContent,
} from './textContent';
import { getMediaAnimates, gifSourceRef, plainMediaUrl } from './media';
import { MediaSpoiler } from './MediaSpoiler';
import { LoadingPulse } from './LoadingPulse';
import { VideoPlaceholder } from './VideoPlaceholder';
import { GifLinkEmbed } from './GifLinkEmbed';
import { GifFavouriteButton } from './GifFavouriteButton';
import {
  FilePreviewModal,
  TextFileCard,
  getFilePreviewKind,
  isTextCardFile,
} from './FilePreviewModal';
import type { ManualVideoLoad, MediaFailure } from './encryption';
import type { MediaCover } from './MediaSpoiler';
import { AnimatedImage } from './AnimatedImage';
import { GalleryItems } from './GalleryGrid';
import { useRoomMediaViewer } from './RoomMediaViewer';
import { StickerPackPreviewModal, useStickerPackPreview } from './StickerPackPreviewModal';
import { linkPreviewsAtom, prettifyLinksAtom, sessionVerificationAtom } from '@/app/store/atoms';
import { AudioFilePlayer } from '@/app/components/AudioFilePlayer/AudioFilePlayer';
import { VideoOverlayControls } from '@/app/components/VideoOverlayControls';
import { VoiceMessagePlayer } from '@/app/components/VoiceMessagePlayer/VoiceMessagePlayer';
import { pauseOtherPlayback } from '@/app/hooks/useAudioPlayback';
import { PollViewer } from './PollViewer';
import { UndecryptableNote } from './UndecryptableMessage';
import { LinkPreview } from './LinkPreview';
import { useIntegrationCards } from '@/app/features/integrations/ui/useIntegrationCards';
import { IntegrationCards } from '@/app/features/integrations/ui/IntegrationCard';
import { extractFirstUrl } from '@/util/extractFirstUrl';
import { linkPreviewSource } from '@/util/linkPreviewSource';
import { formatFileSize } from '@/util/format';
import { DownloadLink } from '@/app/components/DownloadLink/DownloadLink';
import { useToast } from '@/app/hooks/useToast';
import { saveBlob } from '@/util/download';
import { fetchMediaBlobUrl } from '@/app/components/Avatar';
import { mediaLabel, type EventEntry } from './entry';
import { blurhashDataUrl } from '@/util/blurhash';
import * as css from '../Timeline.css';
import * as headerCss from '../RoomHeader.css';

function blurBackground(url: string): CSSProperties {
  return { backgroundImage: `url(${url})`, backgroundSize: '100% 100%' };
}

function parseGeoUri(uri: string | undefined): { lat: number; lon: number } | null {
  if (!uri) return null;
  const m = /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/.exec(uri);
  if (!m) return null;
  const lat = Number.parseFloat(m[1]);
  const lon = Number.parseFloat(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

function renderRichTextHtml(
  content: Record<string, unknown>,
  myId: string,
  prettifyLinks: boolean
): string {
  // The sanitizer drops mxc:// sources, so move them aside first; RichHtml loads them through the
  // core (authenticated media)
  const formattedBody = content.formatted_body;
  const renderContent =
    typeof formattedBody === 'string' && formattedBody.includes('mxc://')
      ? {
          ...content,
          formatted_body: formattedBody.replace(
            /(<img\b[^>]*?)\ssrc=(["'])(mxc:\/\/[^"']+)\2/gi,
            '$1 data-media-mxc="$3"'
          ),
        }
      : content;
  return renderTextContent(renderContent, myId, prettifyLinks);
}

type RichSegment =
  | { type: 'html'; html: string }
  | { type: 'code'; element: HTMLElement }
  | { type: 'spoiler'; index: number; element: HTMLElement }
  /** A quote, list or other element with one of the two above somewhere in it */
  | { type: 'element'; element: HTMLElement; children: RichSegment[] };

function escapeHtmlText(text: string): string {
  return text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
}

function splitRichHtml(html: string): RichSegment[] {
  if (!html.includes('<pre') && !html.includes('data-mx-spoiler')) {
    return [{ type: 'html', html }];
  }
  const div = document.createElement('div');
  div.innerHTML = html;
  let spoilerIndex = 0;
  const split = (node: Node): RichSegment[] => {
    const out: RichSegment[] = [];
    const pushHtml = (chunk: string) => {
      const last = out[out.length - 1];
      if (last?.type === 'html') last.html += chunk;
      else out.push({ type: 'html', html: chunk });
    };
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        pushHtml(escapeHtmlText(child.nodeValue ?? ''));
        continue;
      }
      const element = child as HTMLElement;
      if (element.tagName === 'PRE') out.push({ type: 'code', element });
      else if (element.hasAttribute('data-mx-spoiler')) {
        out.push({ type: 'spoiler', index: spoilerIndex++, element });
      } else if (element.querySelector('pre, [data-mx-spoiler]')) {
        out.push({ type: 'element', element, children: split(element) });
      } else pushHtml(element.outerHTML);
    }
    return out;
  };
  return split(div);
}

/** An element of the sanitised message, with its attributes as they are and React children */
function RichElement({ element, children }: { element: HTMLElement; children: ReactNode }) {
  const copyAttributes = useCallback(
    (copy: HTMLElement | null) => {
      for (const { name, value } of element.attributes) copy?.setAttribute(name, value);
    },
    [element]
  );
  return createElement(element.tagName.toLowerCase(), { ref: copyAttributes }, children);
}

const LANGUAGE_CLASS_RE = /(?:^|\s)language-(\S+)/;

function CodeBlock({ element }: { element: HTMLElement }) {
  const { t } = useTranslation();
  const codeEl = element.querySelector('code');
  const text = codeEl?.textContent ?? element.textContent ?? '';
  const codeHtml = codeEl?.innerHTML ?? element.innerHTML;
  const language = LANGUAGE_CLASS_RE.exec(codeEl?.className ?? '')?.[1];
  return (
    <div className={css.codeBlock}>
      <div className={css.codeBlockHeader}>
        <span className={css.codeBlockLabel}>{language ?? t('timeline.code')}</span>
        <CopyButton text={text} className={css.codeCopyBtn} />
      </div>
      <pre dangerouslySetInnerHTML={{ __html: codeHtml }} />
    </div>
  );
}

function Spoiler({
  element,
  revealed,
  onReveal,
}: {
  element: HTMLElement;
  revealed: boolean;
  onReveal: () => void;
}) {
  const { t } = useTranslation();
  const reason = element.getAttribute('data-mx-spoiler');
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onReveal();
    }
  };
  return (
    <>
      {reason && <span className="spoiler-reason">{`(${reason})`}</span>}
      <span
        data-mx-spoiler={reason ?? ''}
        data-mx-spoiler-revealed={revealed ? 'true' : undefined}
        role="button"
        tabIndex={0}
        aria-label={revealed ? undefined : t('timeline.containsASpoilerTap')}
        onClick={onReveal}
        onKeyDown={handleKeyDown}
        dangerouslySetInnerHTML={{ __html: element.innerHTML }}
      />
    </>
  );
}

interface RichHtmlProps {
  html: string;
  className?: string;
  client?: MatrixClient | null;
  onClick?: (e: React.MouseEvent) => void;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  revealedSpoilers: ReadonlySet<number>;
  onRevealSpoiler: (index: number) => void;
}

function bidiTextClass(direction: 'ltr' | 'rtl' | null): string {
  const againstPage = direction !== null && (direction === 'rtl') !== isRtl();
  return againstPage ? css.bidiTextAgainstPage : css.bidiText;
}

function RichHtml({
  html,
  className,
  client,
  onClick,
  onKeyDown,
  revealedSpoilers,
  onRevealSpoiler,
}: RichHtmlProps) {
  const segments = useMemo(() => splitRichHtml(html), [html]);
  const bidiClass = bidiTextClass(useMemo(() => htmlDirection(html), [html]));
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const root = wrapRef.current;
    if (!root || !client) return;

    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
      if (img.dataset.mediaLoadHooked === 'done') continue;
      img.dataset.mediaLoadHooked = 'done';
      if (img.complete && img.naturalWidth > 0) {
        img.dataset.mediaLoaded = 'true';
      } else {
        img.addEventListener('load', () => {
          img.dataset.mediaLoaded = 'true';
        });
      }
    }

    const pending = root.querySelectorAll<HTMLImageElement>('img[data-media-mxc]:not([src])');
    for (const img of pending) {
      if (img.dataset.mediaMxcDone === 'done') continue;
      img.dataset.mediaMxcDone = 'done';
      const mxc = img.dataset.mediaMxc;
      if (!mxc) continue;
      fetchMediaBlobUrl(mxc, client)
        .then((url) => {
          if (url && url.startsWith('blob:') && img.isConnected) {
            img.src = url;
          }
        })
        .catch(() => {
          // Keep the placeholder glyph instead of showing a broken image.
        });
    }
  }, [html, client, revealedSpoilers]);

  const store = useStore();
  useEffect(() => {
    const root = wrapRef.current;
    return root ? watchRoomPills(root, store) : undefined;
  }, [html, revealedSpoilers, store]);

  const renderSegments = (list: RichSegment[]): ReactNode =>
    list.map((seg, i) => {
      switch (seg.type) {
        case 'html':
          return (
            <span
              key={i}
              className={css.richHtmlSegment}
              dangerouslySetInnerHTML={{ __html: seg.html }}
            />
          );
        case 'code':
          return <CodeBlock key={i} element={seg.element} />;
        case 'spoiler':
          return (
            <Spoiler
              key={i}
              element={seg.element}
              revealed={revealedSpoilers.has(seg.index)}
              onReveal={() => onRevealSpoiler(seg.index)}
            />
          );
        case 'element':
          return (
            <RichElement key={i} element={seg.element}>
              {renderSegments(seg.children)}
            </RichElement>
          );
      }
    });

  return (
    <span
      ref={wrapRef}
      dir="auto"
      className={className ? `${bidiClass} ${className}` : bidiClass}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {renderSegments(segments)}
    </span>
  );
}

function decryptionFailureKey(reason: UtdReason | null, sessionVerified: boolean): string {
  switch (reason) {
    case 'withheldForUnverifiedOrInsecureDevice':
      return 'timeline.decryptUnverifiedSession';
    case 'withheldBySender':
      return 'timeline.decryptWithheld';
    case 'malformed':
      return 'timeline.decryptMalformed';
    case 'unsignedDevice':
    case 'unknownDevice':
      return 'timeline.decryptUnverifiedSender';
    case 'verificationViolation':
      return 'timeline.decryptSenderIdentityReset';
    case 'sentBeforeWeJoined':
      return 'timeline.decryptBeforeJoined';
    case 'historicalMessageAndDeviceIsUnverified':
      return 'timeline.decryptHistoryVerify';
    case 'historicalMessageAndBackupIsDisabled':
      return 'timeline.decryptHistoryNoKey';
    case 'unknown':
      return sessionVerified
        ? 'timeline.decryptWaitingForKey'
        : 'timeline.decryptUnverifiedSession';
    default:
      return 'timeline.couldNotDecrypt';
  }
}

/** Why a message's media is missing, with a retry; `inBox` fills the box reserved for it. */
function MediaError({
  failure,
  onRetry,
  inBox = false,
}: {
  failure: MediaFailure;
  onRetry?: () => void;
  inBox?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <span className={inBox ? css.mediaBoxError : css.mediaError}>
      {failure === 'decrypt' ? <LockIcon size={14} /> : <WarningIcon size={14} />}
      <span>
        {failure === 'decrypt' ? t('timeline.mediaDecryptFailed') : t('timeline.mediaLoadFailed')}
      </span>
      {onRetry && (
        <button type="button" className={css.sendRetryBtn} onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </span>
  );
}

interface StickerBoxProps {
  src: string | null;
  alt: string;
  mimeType?: string;
  isAnimated: boolean;
  mediaFailure: MediaFailure | null;
  onRetryMedia?: () => void;
  width?: number | null;
  height?: number | null;
  requestFullRes?: (force?: boolean) => Promise<string | null>;
  onClick?: () => void;
  /** An overlay inside the box, like the GIF favourite's star. */
  overlay?: ReactNode;
}

function StickerBox({
  src,
  alt,
  mimeType,
  isAnimated,
  mediaFailure,
  onRetryMedia,
  width,
  height,
  requestFullRes,
  onClick,
  overlay,
}: StickerBoxProps) {
  const [measured, setMeasured] = useState<{ src: string; w: number; h: number } | null>(null);
  const infoW = typeof width === 'number' && width > 0 ? width : undefined;
  const infoH = typeof height === 'number' && height > 0 ? height : undefined;
  const current = measured?.src === src ? measured : undefined;
  const w = infoW ?? current?.w;
  const h = infoH ?? current?.h;
  const boxStyle = w && h ? { aspectRatio: `${w} / ${h}` } : { aspectRatio: '1 / 1' };

  return (
    <div className={css.stickerBox} style={boxStyle}>
      {src ? (
        <AnimatedImage
          src={src}
          alt={alt}
          mimeType={mimeType}
          className={css.mediaFill}
          wrapperClassName={css.mediaBoxFillWrap}
          isAnimated={isAnimated}
          requestFullRes={requestFullRes}
          onClick={onClick}
          onLoad={
            infoW && infoH
              ? undefined
              : (img) => {
                  if (img.naturalWidth > 0 && img.naturalHeight > 0 && src) {
                    setMeasured({ src, w: img.naturalWidth, h: img.naturalHeight });
                  }
                }
          }
        />
      ) : mediaFailure ? (
        <MediaError failure={mediaFailure} onRetry={onRetryMedia} inBox />
      ) : (
        <LoadingPulse>
          <StickerIcon size={32} className={css.stickerPulseGlyph} />
        </LoadingPulse>
      )}
      {overlay}
    </div>
  );
}

/** A sticker; a click opens the pack it came from. */
function StickerContent({
  client,
  roomId,
  packMxc,
  ...box
}: StickerBoxProps & { client: MatrixClient; roomId?: string; packMxc: string | null }) {
  const preview = useStickerPackPreview(client, roomId);
  return (
    <>
      <StickerBox {...box} onClick={packMxc ? () => void preview.open(packMxc) : undefined} />
      {preview.source && (
        <StickerPackPreviewModal client={client} source={preview.source} onClose={preview.close} />
      )}
    </>
  );
}

interface MessageContentProps {
  event: EventEntry;
  client: MatrixClient;
  timeline?: RoomTimeline | null;
  mediaSrc: string | null;
  thumbnailSrc?: string | null;
  mediaFailure: MediaFailure | null;
  onRetryMedia?: () => void;
  isRedacted: boolean;
  isEventDecrypting: boolean;
  isUndecryptable: boolean;
  searchQuery: string;
  myId: string;
  senderName: string;
  /** Unencrypted media by its mxc URL: cached blob URL, or null while it loads (into `mediaSrc`). */
  loadPlainMedia: (mxcUrl: string) => string | null;
  onMediaClick?: (src: string, type?: 'image' | 'video', opts?: { currentTime?: number }) => void;
  roomId?: string;
  onMentionClick?: (userId: string, rect: DOMRect) => void;
  optimisticBody?: string | null;
  requestFullRes?: (force?: boolean) => Promise<string | null>;
  mediaCover?: MediaCover | null;
  onRevealMedia?: () => void;
  videoLoad?: ManualVideoLoad | null;
  onMediaError?: () => void;
  hideCaption?: boolean;
}

/** "Preview" button for PDF and text attachments, with its modal. */
function FilePreviewButton({
  load,
  filename,
  mimetype,
}: {
  load: () => Promise<string | null>;
  filename: string;
  mimetype?: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const kind = getFilePreviewKind(filename, mimetype);
  if (!kind) return null;
  return (
    <>
      <Tooltip content={t('timeline.filePreview.open')}>
        <button
          type="button"
          className={css.fileDownload}
          aria-label={t('timeline.filePreview.open')}
          onClick={() => setOpen(true)}
        >
          <EyeIcon size={16} />
        </button>
      </Tooltip>
      {open && (
        <FilePreviewModal
          load={load}
          filename={filename}
          kind={kind}
          mimetype={mimetype}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Download button of a file card: a file not loaded yet is fetched when it is pressed. */
function FileDownloadButton({
  src,
  load,
  filename,
}: {
  src: string | null;
  load: () => Promise<string | null>;
  filename: string;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (src) {
    return (
      <DownloadLink
        href={src}
        filename={filename}
        className={css.fileDownload}
        aria-label={t('common.download')}
      >
        <DownloadSimpleIcon size={16} />
      </DownloadLink>
    );
  }
  const handleClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const url = await load();
      if (!url) throw new Error('File unavailable');
      const path = await saveBlob(await (await fetch(url)).blob(), filename);
      if (path) toast.success(t('common.downloadSaved', { path }));
    } catch {
      toast.error(t('common.downloadFailed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className={css.fileDownload}
      onClick={handleClick}
      disabled={busy}
      aria-busy={busy}
      aria-label={t('common.download')}
    >
      {busy ? <SpinnerGapIcon size={16} className="icon-spin" /> : <DownloadSimpleIcon size={16} />}
    </button>
  );
}

export function MessageContent({
  event,
  client,
  timeline = null,
  mediaSrc,
  thumbnailSrc = null,
  mediaFailure,
  onRetryMedia,
  isRedacted,
  isEventDecrypting,
  isUndecryptable,
  searchQuery,
  myId,
  senderName,
  loadPlainMedia,
  onMediaClick,
  onMentionClick,
  roomId,
  optimisticBody = null,
  requestFullRes,
  mediaCover = null,
  onRevealMedia,
  videoLoad = null,
  onMediaError,
  hideCaption = false,
}: MessageContentProps) {
  const { t } = useTranslation();
  const prettifyLinks = useAtomValue(prettifyLinksAtom);
  const linkPreviews = useAtomValue(linkPreviewsAtom);
  const sessionVerified = useAtomValue(sessionVerificationAtom).status !== 'unverified';
  const room = useRoom(roomId);
  const cardSource = event.content;
  const integrationCards = useIntegrationCards(
    optimisticBody ??
      (cardSource.type === 'text' || cardSource.type === 'notice' || cardSource.type === 'emote'
        ? (cardSource.masked ?? cardSource.body)
        : undefined),
    optimisticBody !== null
      ? undefined
      : cardSource.type === 'text' || cardSource.type === 'notice' || cardSource.type === 'emote'
        ? cardSource.masked === null
          ? (cardSource.html ?? undefined)
          : undefined
        : undefined
  );

  const handleContentClick = useCallback(
    (e: React.MouseEvent) => {
      const pill = (e.target as HTMLElement).closest('.mention-pill');
      if (pill && onMentionClick) {
        const userId = pill.getAttribute('data-user-id');
        if (userId) {
          onMentionClick(userId, pill.getBoundingClientRect());
        }
      }
    },
    [onMentionClick]
  );

  // In a room timeline, pictures and videos open the room's viewer, which pages on through the
  // rest of the room's media; anywhere else the message shows its own.
  const mediaViewer = useRoomMediaViewer();
  const openMedia = useCallback(
    (src: string, type?: 'image' | 'video', opts?: { currentTime?: number }) => {
      if (mediaViewer?.open(event.id, { initialTime: opts?.currentTime, src })) return;
      onMediaClick?.(src, type, opts);
    },
    [mediaViewer, event.id, onMediaClick]
  );

  const handleContentKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const pill = (e.target as HTMLElement).closest('.mention-pill');
      if (!pill || !onMentionClick) return;
      e.preventDefault();
      const userId = pill.getAttribute('data-user-id');
      if (userId) {
        onMentionClick(userId, pill.getBoundingClientRect());
      }
    },
    [onMentionClick]
  );

  const videoRef = useRef<HTMLVideoElement>(null);
  // Play was pressed on a poster-only video: it starts once the file has loaded.
  const [playWhenLoaded, setPlayWhenLoaded] = useState(false);
  const [revealedSpoilers, setRevealedSpoilers] = useState<ReadonlySet<number>>(() => new Set());
  const handleRevealSpoiler = useCallback((index: number) => {
    setRevealedSpoilers((prev) => new Set(prev).add(index));
  }, []);

  const renderCaptionHtml = useCallback(
    (media: MediaInfo): string | undefined => {
      if (hideCaption) return undefined;
      const caption = getMediaCaption(media);
      if (caption === undefined) return undefined;
      const captionContent: Record<string, unknown> = media.captionHtml
        ? { body: caption, format: 'org.matrix.custom.html', formatted_body: media.captionHtml }
        : { body: caption };
      return renderRichTextHtml(captionContent, myId, prettifyLinks);
    },
    [myId, prettifyLinks, hideCaption]
  );

  if (isRedacted) {
    const isUserDeleted =
      event.content.type === 'redacted' ? event.content.by === event.sender : true;
    return (
      <span className={css.redactedMsg}>
        {isUserDeleted ? <TrashIcon size={14} /> : <ProhibitIcon size={14} />}{' '}
        {t('timeline.messageDeleted')}
      </span>
    );
  }

  if (isUndecryptable || event.content.type === 'unableToDecrypt') {
    const reason = event.content.type === 'unableToDecrypt' ? event.content.reason : null;
    return (
      <UndecryptableNote
        client={client}
        roomId={roomId ?? ''}
        reason={reason}
        text={t(decryptionFailureKey(reason, sessionVerified))}
      />
    );
  }

  if (isEventDecrypting) {
    return (
      <span className={css.redactedMsg}>
        <LockIcon size={14} /> {t('timeline.decrypting')}
      </span>
    );
  }

  const content = event.content;

  if (content.type === 'poll') {
    return <PollViewer event={event} timeline={timeline} />;
  }

  if (content.type === 'verificationRequest') {
    return (
      <span className={css.redactedMsg}>
        <ShieldCheckIcon size={14} /> {t('timeline.verificationRequest')}
      </span>
    );
  }

  if (content.type === 'sticker') {
    const { media } = content;
    const mxcUrl = plainMediaUrl(media.source);
    const src = mediaSrc ?? (mxcUrl && mxcUrl.startsWith('mxc://') ? loadPlainMedia(mxcUrl) : null);
    const gifUrl = media.mimetype === 'image/gif' ? gifSourceRef(media.source) : null;
    return (
      <StickerContent
        client={client}
        roomId={roomId}
        packMxc={mxcUrl && mxcUrl.startsWith('mxc://') ? mxcUrl : null}
        src={src}
        alt={content.body || 'sticker'}
        mimeType={media.mimetype ?? undefined}
        mediaFailure={mediaFailure}
        onRetryMedia={onRetryMedia}
        isAnimated={getMediaAnimates(media)}
        width={media.width}
        height={media.height}
        requestFullRes={requestFullRes}
        overlay={
          gifUrl ? (
            <GifFavouriteButton client={client} url={gifUrl.url} file={gifUrl.file} />
          ) : undefined
        }
      />
    );
  }

  if (content.type === 'image') {
    const { media } = content;
    const mxcUrl = plainMediaUrl(media.source);
    const body = mediaLabel(media);

    // File types that should not be rendered inline (SVG, TIFF, etc.)
    const mimetype = media.mimetype ?? '';
    const noInline = ['image/svg+xml'];
    if (noInline.includes(mimetype)) {
      return <span>{body || 'file'}</span>;
    }

    const isCovered = mediaCover != null;
    const src = mediaSrc ?? (!isCovered && mxcUrl ? loadPlainMedia(mxcUrl) : null);

    const imgW = media.width;
    const imgH = media.height;
    const hasDimensions =
      typeof imgW === 'number' && typeof imgH === 'number' && imgW > 0 && imgH > 0;
    // Reserve a box sized from the event metadata so the layout never changes while
    // the media bytes are fetched, decrypted or loaded. Both dimensions are scaled down
    // together (not just height clamped) so the box always matches the image's own
    // aspect ratio exactly - otherwise object-fit: contain would letterbox tall or wide
    // images, showing the box's background colour as bars around the picture.
    const MAX_MEDIA_W = 320;
    const MAX_MEDIA_H = 420;
    const boxStyle = hasDimensions
      ? (() => {
          const scale = Math.min(MAX_MEDIA_W / imgW, MAX_MEDIA_H / imgH, 1);
          return {
            width: Math.round(imgW * scale),
            height: Math.round(imgH * scale),
            aspectRatio: `${imgW} / ${imgH}`,
          };
        })()
      : { width: MAX_MEDIA_W, height: 200 };
    const blur = blurhashDataUrl(media.blurhash);
    const blurStyle = blur ? { ...boxStyle, ...blurBackground(blur) } : boxStyle;

    const captionHtml = renderCaptionHtml(media);
    const gif = mimetype === 'image/gif' ? gifSourceRef(media.source) : null;
    const mediaEl = isCovered ? (
      <div className={css.mediaBox} style={boxStyle}>
        <MediaSpoiler
          label={mediaCover?.label}
          reason={mediaCover?.reason}
          onReveal={() => onRevealMedia?.()}
        />
      </div>
    ) : src ? (
      <div className={css.mediaBox} style={blurStyle}>
        <AnimatedImage
          src={src}
          alt={body || 'image'}
          mimeType={mimetype}
          className={[css.mediaFill, css.mediaClickable].join(' ')}
          wrapperClassName={css.mediaBoxFillWrap}
          isAnimated={getMediaAnimates(media)}
          onClick={() => openMedia(src)}
          requestFullRes={requestFullRes}
        />
        {gif && <GifFavouriteButton client={client} url={gif.url} file={gif.file} />}
      </div>
    ) : mediaFailure ? (
      <div className={css.mediaBox} style={boxStyle}>
        <MediaError failure={mediaFailure} onRetry={onRetryMedia} inBox />
      </div>
    ) : (
      <div className={css.mediaBox} style={blurStyle}>
        {!blur && <LoadingPulse />}
      </div>
    );
    return captionHtml ? (
      <div className={css.mediaWrap}>
        {mediaEl}
        <RichHtml
          html={captionHtml}
          client={client}
          className={css.mediaCaption}
          onClick={handleContentClick}
          onKeyDown={handleContentKeyDown}
          revealedSpoilers={revealedSpoilers}
          onRevealSpoiler={handleRevealSpoiler}
        />
      </div>
    ) : (
      mediaEl
    );
  }

  if (content.type === 'audio') {
    const { media } = content;
    // The file downloads on the first play; until then `mediaSrc` is only an already cached copy.
    const durationMs = media.durationMs ?? undefined;
    const waveform = media.waveform ?? undefined;
    const isVoiceMessage = media.voice || media.waveform !== null;
    if (!mediaSrc && !requestFullRes) return <MediaError failure="load" />;
    if (isVoiceMessage) {
      return (
        <VoiceMessagePlayer
          entryId={event.id}
          eventId={event.eventId}
          src={mediaSrc}
          loadSrc={requestFullRes}
          waveform={waveform}
          durationMs={durationMs}
        />
      );
    }
    const fileName = mediaLabel(media) || t('timeline.audioFile');
    const size = typeof media.size === 'number' && media.size >= 0 ? media.size : undefined;
    return (
      <AudioFilePlayer
        entryId={event.id}
        eventId={event.eventId}
        src={mediaSrc}
        loadSrc={requestFullRes}
        fileName={fileName}
        size={size}
        durationMs={durationMs}
      />
    );
  }

  if (content.type === 'video') {
    const { media } = content;
    const mxcUrl = plainMediaUrl(media.source);
    const body = mediaLabel(media);
    const isCovered = mediaCover != null;
    // A large video that has not been fetched waits for a click, so do not start the download here.
    const awaitsClick = videoLoad?.needsClick === true;
    // While the desktop shell is serving the file by range, its URL is the only source: a blob
    // that happens to be cached would take over and play the wrong (or undecrypted) bytes.
    const src = videoLoad?.streaming
      ? mediaSrc
      : (mediaSrc ?? (!isCovered && !awaitsClick && mxcUrl ? loadPlainMedia(mxcUrl) : null));
    const vidW = media.width;
    const vidH = media.height;
    const hasDimensions =
      typeof vidW === 'number' && typeof vidH === 'number' && vidW > 0 && vidH > 0;
    const MAX_MEDIA_W = 320;
    const MAX_MEDIA_H = 420;
    const boxStyle = hasDimensions
      ? (() => {
          const scale = Math.min(MAX_MEDIA_W / vidW, MAX_MEDIA_H / vidH, 1);
          return {
            width: Math.round(vidW * scale),
            height: Math.round(vidH * scale),
            aspectRatio: `${vidW} / ${vidH}`,
          };
        })()
      : { width: MAX_MEDIA_W, height: 200 };
    const blur = blurhashDataUrl(media.blurhash);
    const blurStyle = blur ? { ...boxStyle, ...blurBackground(blur) } : boxStyle;
    const captionHtml = renderCaptionHtml(media);
    // WebKitGTK renders no native controls, so the Linux desktop app gets the custom bar
    // over the video instead; everywhere else keeps the native controls untouched.
    const useCustomControls = isLinuxDesktop && !!src;
    const handleVideoFullscreen = () => {
      const fallback = () => {
        videoRef.current?.pause();
        if (src) {
          openMedia(src, 'video', {
            currentTime: videoRef.current?.currentTime ?? 0,
          });
        }
      };
      const video = videoRef.current;
      if (!video || !src) {
        fallback();
        return;
      }
      try {
        const result = video.requestFullscreen() as Promise<void> | undefined;
        result?.catch(fallback);
      } catch {
        fallback();
      }
    };
    const mediaEl = isCovered ? (
      <div className={css.mediaBox} style={boxStyle}>
        <MediaSpoiler
          label={mediaCover?.label}
          reason={mediaCover?.reason}
          onReveal={() => onRevealMedia?.()}
        />
      </div>
    ) : awaitsClick && videoLoad ? (
      <div className={css.mediaBox} style={blurStyle}>
        <VideoPlaceholder
          poster={thumbnailSrc ?? blur}
          sizeBytes={typeof media.size === 'number' && media.size >= 0 ? media.size : undefined}
          durationMs={media.durationMs ?? undefined}
          load={videoLoad}
        />
      </div>
    ) : src || thumbnailSrc ? (
      <div className={css.mediaBox} style={blurStyle}>
        <video
          key={src ? 'loaded' : 'loading'}
          ref={videoRef}
          src={src ?? undefined}
          poster={thumbnailSrc ?? undefined}
          controls={!useCustomControls}
          playsInline
          preload={isLinuxDesktop ? 'none' : undefined}
          autoPlay={(!!src && playWhenLoaded) || videoLoad?.autoPlay}
          onPlay={(e) => {
            pauseOtherPlayback(e.currentTarget);
            if (!src) setPlayWhenLoaded(true);
          }}
          onPause={src ? undefined : () => setPlayWhenLoaded(false)}
          className={css.mediaFill}
          onError={(e) => {
            // A poster-only video has no `src` to fail: the error is the poster's, not the player's
            if (e.currentTarget.getAttribute('src')) onMediaError?.();
          }}
        />
        {useCustomControls && (
          <VideoOverlayControls videoRef={videoRef} onFullscreen={handleVideoFullscreen} />
        )}
        {src && !isLinuxDesktop && (!isDesktop || !document.fullscreenEnabled) && (
          <button
            type="button"
            className={css.videoExpandBtn}
            onClick={(e) => {
              e.stopPropagation();
              videoRef.current?.pause();
              openMedia(src, 'video', {
                currentTime: videoRef.current?.currentTime ?? 0,
              });
            }}
            aria-label={body || 'video'}
          >
            <ArrowsOutSimpleIcon size={16} weight="bold" />
          </button>
        )}
      </div>
    ) : mediaFailure ? (
      <div className={css.mediaBox} style={boxStyle}>
        <MediaError failure={mediaFailure} onRetry={onRetryMedia} inBox />
      </div>
    ) : (
      <div className={css.mediaBox} style={blurStyle}>
        {!blur && <LoadingPulse />}
      </div>
    );
    return captionHtml ? (
      <div className={css.mediaWrap}>
        {mediaEl}
        <RichHtml
          html={captionHtml}
          client={client}
          className={css.mediaCaption}
          onClick={handleContentClick}
          onKeyDown={handleContentKeyDown}
          revealedSpoilers={revealedSpoilers}
          onRevealSpoiler={handleRevealSpoiler}
        />
      </div>
    ) : (
      mediaEl
    );
  }

  if (content.type === 'file') {
    const { media } = content;
    const filename = media.filename || 'file';
    const size = typeof media.size === 'number' && media.size >= 0 ? media.size : undefined;
    const mimetype = media.mimetype ?? undefined;
    // Text files (up to 5 MB) show their start in a card instead of a plain file row. The card
    // reads only that start (the whole file is fetched on demand), so nothing is downloaded here.
    // Other files download when they are previewed or saved; `mediaSrc` is only a cached copy.
    const textPreview = isTextCardFile(filename, mimetype, size);
    const src = textPreview ? null : mediaSrc;
    const loadFile = src
      ? () => Promise.resolve<string | null>(src)
      : requestFullRes
        ? () => requestFullRes()
        : null;
    const captionHtml = renderCaptionHtml(media);
    const mediaEl = textPreview ? (
      <TextFileCard
        client={client}
        source={media.source}
        filename={filename}
        size={size}
        loadFull={requestFullRes}
      />
    ) : loadFile ? (
      <div className={css.fileCard}>
        <span className={css.fileIcon}>
          <FileTextIcon size={20} />
        </span>
        <span className={css.fileInfo}>
          <Tooltip content={filename} multiline>
            <span className={css.fileName}>{filename}</span>
          </Tooltip>
          {size !== undefined && <span className={css.fileSize}>{formatFileSize(size)}</span>}
        </span>
        <FilePreviewButton load={loadFile} filename={filename} mimetype={mimetype} />
        <Tooltip content={t('common.download')}>
          <FileDownloadButton src={src} load={loadFile} filename={filename} />
        </Tooltip>
      </div>
    ) : (
      <MediaError failure="load" />
    );
    return captionHtml ? (
      <div className={textPreview ? css.textFileWrap : css.mediaWrap}>
        {mediaEl}
        <RichHtml
          html={captionHtml}
          client={client}
          className={css.mediaCaption}
          onClick={handleContentClick}
          onKeyDown={handleContentKeyDown}
          revealedSpoilers={revealedSpoilers}
          onRevealSpoiler={handleRevealSpoiler}
        />
      </div>
    ) : (
      mediaEl
    );
  }

  if (content.type === 'location') {
    const geo = parseGeoUri(content.geoUri);
    const label = content.description;
    return (
      <span className={css.locationMsg}>
        <MapPinIcon size={14} weight="fill" />
        <span>{label ?? t('timeline.locationShared')}</span>
        {geo && (
          <a
            href={`https://www.openstreetmap.org/?mlat=${geo.lat}&mlon=${geo.lon}#map=16/${geo.lat}/${geo.lon}`}
            target="_blank"
            rel="noopener noreferrer"
            className={css.locationLink}
          >
            {t('timeline.openInOpenStreetMap')}
          </a>
        )}
      </span>
    );
  }

  if (content.type === 'gallery') {
    const captionHtml =
      !hideCaption && content.body.trim() !== ''
        ? renderRichTextHtml(textRenderContent(content.body, content.html), myId, prettifyLinks)
        : undefined;
    return (
      <div className={css.mediaWrap}>
        <GalleryItems
          event={event}
          client={client}
          senderName={senderName}
          mediaCover={mediaCover}
          onRevealMedia={onRevealMedia}
          renderItem={(entry, media) => (
            <MessageContent
              event={entry}
              client={client}
              timeline={timeline}
              mediaSrc={media.mediaSrc}
              loadPlainMedia={media.loadPlainMedia}
              mediaFailure={media.failure}
              onRetryMedia={media.retry}
              requestFullRes={media.requestFullRes}
              isRedacted={false}
              isEventDecrypting={false}
              isUndecryptable={false}
              searchQuery={searchQuery}
              myId={myId}
              senderName={senderName}
              roomId={roomId}
            />
          )}
        />
        {captionHtml && (
          <RichHtml
            html={captionHtml}
            client={client}
            className={css.mediaCaption}
            onClick={handleContentClick}
            onKeyDown={handleContentKeyDown}
            revealedSpoilers={revealedSpoilers}
            onRevealSpoiler={handleRevealSpoiler}
          />
        )}
      </div>
    );
  }

  if (content.type !== 'text' && content.type !== 'notice' && content.type !== 'emote') {
    return null;
  }

  // When an edit is in-flight, use the optimistic body instead of the core content
  const textBody = optimisticBody ?? content.body;
  const textHtml = optimisticBody !== null ? null : content.html;
  const textContent = textRenderContent(textBody, textHtml);

  if (content.type === 'emote') {
    const html = renderRichTextHtml(textContent, myId, prettifyLinks);
    return (
      <em className={css.emoteMsg} dir="auto">
        * {senderName}{' '}
        <RichHtml
          html={html}
          client={client}
          onClick={handleContentClick}
          onKeyDown={handleContentKeyDown}
          revealedSpoilers={revealedSpoilers}
          onRevealSpoiler={handleRevealSpoiler}
        />
      </em>
    );
  }

  if (content.type === 'notice') {
    const html = renderRichTextHtml(textContent, myId, prettifyLinks);
    return (
      <RichHtml
        html={html}
        client={client}
        className={css.noticeMsg}
        onClick={handleContentClick}
        onKeyDown={handleContentKeyDown}
        revealedSpoilers={revealedSpoilers}
        onRevealSpoiler={handleRevealSpoiler}
      />
    );
  }

  const masked = optimisticBody === null ? content.masked : null;
  const body = masked ?? textBody;
  if (searchQuery && body) {
    const parts = highlightQuery(body, searchQuery);
    return (
      <span dir="auto" className={bidiTextClass(textDirection(body))}>
        {parts.map((p, i) =>
          p.highlighted ? (
            <mark key={i} className={headerCss.searchHighlight}>
              {p.text}
            </mark>
          ) : (
            <span key={i}>{p.text}</span>
          )
        )}
      </span>
    );
  }

  const html = renderRichTextHtml(textContent, myId, prettifyLinks);
  // A link inside a spoiler gets no card: it would give the hidden text away
  const firstUrl =
    masked !== null ? extractFirstUrl(masked) : extractFirstUrl(textBody, textHtml ?? undefined);
  // Until the room summary has loaded, encryption is unknown: treat that as encrypted so no
  // homeserver preview or third-party embed is contacted on a guess.
  const isEncrypted = room?.isEncrypted !== false;
  const previewSource = linkPreviewSource(
    linkPreviews,
    room?.isEncrypted,
    optimisticBody === null ? event.linkPreviews : null,
    firstUrl
  );
  const previewUrl =
    firstUrl ?? (previewSource && 'preview' in previewSource ? previewSource.preview.url : null);
  const emojiOnlyMsg = isRenderedEmojiOnly(html);

  return (
    <div style={{ display: 'block', minWidth: 0 }}>
      <GifLinkEmbed body={body} client={client}>
        <RichHtml
          html={html}
          client={client}
          className={emojiOnlyMsg ? css.emojiOnly : undefined}
          onClick={handleContentClick}
          onKeyDown={handleContentKeyDown}
          revealedSpoilers={revealedSpoilers}
          onRevealSpoiler={handleRevealSpoiler}
        />
        <IntegrationCards cards={integrationCards} isEncrypted={isEncrypted} />
        {previewUrl && !integrationCards.some((c) => c.url === previewUrl) && (
          <LinkPreview
            url={previewUrl}
            client={client}
            isEncrypted={isEncrypted}
            source={previewSource}
          />
        )}
      </GifLinkEmbed>
    </div>
  );
}
