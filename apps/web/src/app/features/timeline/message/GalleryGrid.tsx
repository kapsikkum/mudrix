import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PlayIcon } from '@phosphor-icons/react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useDecryptedMedia, type ManualVideoLoad } from './encryption';
import { getMediaAnimates, plainMediaUrl } from './media';
import { getMediaInfoSpoiler } from './spoiler';
import {
  entryEventId,
  entryMedia,
  galleryItemEntries,
  mediaLabel,
  personaAvatar,
  type EventEntry as MatrixEvent,
} from './entry';
import { MediaSpoiler, type MediaCover } from './MediaSpoiler';
import { VideoPlaceholder } from './VideoPlaceholder';
import { AnimatedImage } from './AnimatedImage';
import { MediaLightbox } from '@/app/components/MediaLightbox/MediaLightbox';
import { useToast } from '@/app/hooks/useToast';
import { blurhashDataUrl } from '@/util/blurhash';
import { formatDuration } from '@/util/format';
import { galleryFileName, saveGalleryImages } from './galleryDownload';
import { useSaveMedia } from './useSaveMedia';
import { useRoomMediaViewer } from './RoomMediaViewer';
import * as css from '../Timeline.css';

const MAX_VISIBLE = 8;

interface GalleryReady {
  src: string | null;
  requestFullRes: (force?: boolean) => Promise<string | null>;
  /** Videos only */
  poster: string | null;
  videoLoad: ManualVideoLoad | null;
  onMediaError: () => void;
}

interface GalleryImageProps {
  index: number;
  event: MatrixEvent;
  client: MatrixClient;
  style?: CSSProperties;
  className?: string;
  revealed?: boolean;
  onReveal?: (index: number) => void;
  onReady?: (index: number, ready: GalleryReady) => void;
  onOpen?: (index: number) => void;
  forceCovered?: boolean;
  hidden?: boolean;
  coverLabel?: string;
  onRevealCover?: (index: number) => void;
  /** Load at once instead of when the tile nears the viewport (hidden tiles the viewer pages to). */
  eager?: boolean;
}

function GalleryImage({
  index,
  event,
  client,
  style,
  className,
  revealed = false,
  onReveal,
  onReady,
  onOpen,
  forceCovered = false,
  hidden = false,
  coverLabel,
  onRevealCover,
  eager = false,
}: GalleryImageProps) {
  const { t } = useTranslation();
  const media = entryMedia(event);
  const mediaSpoiler = getMediaInfoSpoiler(media);
  const isCovered = hidden || (!revealed && (forceCovered || mediaSpoiler.isSpoiler));
  const tileRef = useRef<HTMLButtonElement>(null);
  const { mediaSrc, thumbnailSrc, loadPlainMedia, requestFullRes, videoLoad, onMediaError } =
    useDecryptedMedia(event, client, {
      enabled: !isCovered,
      targetRef: eager ? undefined : tileRef,
    });

  const mxcUrl = plainMediaUrl(media?.source);
  // A video that waits for a click, or that the desktop shell streams, has no blob to fetch here
  const ownSource = videoLoad?.needsClick === true || videoLoad?.streaming === true;
  const src = mediaSrc ?? (!isCovered && !ownSource && mxcUrl ? loadPlainMedia(mxcUrl) : null);
  const poster = videoLoad ? (thumbnailSrc ?? blurhashDataUrl(media?.blurhash ?? null)) : null;
  const body = media ? mediaLabel(media) : 'image';

  const loadRef = useRef(videoLoad);
  loadRef.current = videoLoad;
  const { needsClick, checking, loading, progress } = videoLoad ?? {};
  useEffect(() => {
    onReady?.(index, { src, requestFullRes, poster, videoLoad: loadRef.current, onMediaError });
  }, [
    index,
    onReady,
    src,
    requestFullRes,
    poster,
    onMediaError,
    needsClick,
    checking,
    loading,
    progress,
  ]);

  const handleClick = useCallback(() => {
    if (isCovered) {
      (onRevealCover ?? onReveal)?.(index);
      return;
    }
    onOpen?.(index);
  }, [isCovered, index, onReveal, onRevealCover, onOpen]);

  const hasReason = typeof mediaSpoiler.reason === 'string' && mediaSpoiler.reason.length > 0;
  const chipLabel = (forceCovered || hidden ? coverLabel : undefined) ?? t('timeline.spoilerMedia');
  const ariaLabel = isCovered
    ? hasReason
      ? `${chipLabel}: ${mediaSpoiler.reason}`
      : chipLabel
    : body;

  return (
    <button
      ref={tileRef}
      type="button"
      className={className ?? css.galleryTile}
      style={style}
      onClick={handleClick}
      data-gallery-event={entryEventId(event)}
      aria-label={ariaLabel}
      title={body}
    >
      {isCovered ? (
        <MediaSpoiler label={chipLabel} reason={mediaSpoiler.reason} interactive={false} />
      ) : videoLoad ? (
        <>
          {poster ? (
            <img className={css.galleryTileImg} src={poster} alt="" draggable={false} />
          ) : src ? (
            <video className={css.galleryTileImg} src={src} preload="metadata" muted playsInline />
          ) : null}
          <span className={css.galleryPlayBadge}>
            <PlayIcon size={18} weight="fill" />
          </span>
          {media?.durationMs ? (
            <span className={css.videoMetaChip}>{formatDuration(media.durationMs)}</span>
          ) : null}
        </>
      ) : src ? (
        <AnimatedImage
          src={src}
          alt={body}
          mimeType={media?.mimetype ?? undefined}
          className={css.galleryTileImg}
          wrapperClassName={css.animatedImageFill}
          isAnimated={getMediaAnimates(media)}
          requestFullRes={requestFullRes}
        />
      ) : (
        <div className={css.galleryTileSkeleton} />
      )}
    </button>
  );
}

const MemoGalleryImage = memo(GalleryImage);

interface MessageGalleryProps {
  events: MatrixEvent[];
  client: MatrixClient;
  senderName: string;
  senderAvatar: string | null;
  forceCovered?: boolean;
  hiddenEventIds?: ReadonlySet<string>;
  coverLabel?: string;
  onRevealTile?: (eventId: string) => void;
}

export function MessageGallery({
  events,
  client,
  senderName,
  senderAvatar,
  forceCovered = false,
  hiddenEventIds,
  coverLabel,
  onRevealTile,
}: MessageGalleryProps) {
  const count = events.length;
  const visibleCount = Math.min(count, MAX_VISIBLE);
  const extras = count > MAX_VISIBLE ? count - MAX_VISIBLE : 0;
  const cols = count === 1 ? 1 : count >= 5 ? 3 : 2;

  const srcsRef = useRef<Array<GalleryReady | undefined>>([]);
  const [tick, setTick] = useState(0);
  const [revealedIndices, setRevealedIndices] = useState<ReadonlySet<number>>(() => new Set());

  const handleReady = useCallback((index: number, ready: GalleryReady) => {
    srcsRef.current[index] = ready;
    setTick((n) => n + 1);
  }, []);

  const handleReveal = useCallback((index: number) => {
    setRevealedIndices((prev) => new Set(prev).add(index));
  }, []);

  const mediaViewer = useRoomMediaViewer();
  const handleRevealTile = useCallback(
    (index: number) => {
      const ev = events[index];
      const id = ev ? entryEventId(ev) : '';
      setRevealedIndices((prev) => (prev.has(index) ? prev : new Set(prev).add(index)));
      if (ev) mediaViewer?.markRevealed([ev.id]);
      if (id !== '') onRevealTile?.(id);
    },
    [events, onRevealTile, mediaViewer]
  );

  const isTileCovered = useCallback(
    (index: number) => {
      const ev = events[index];
      if (ev == null) return false;
      if (hiddenEventIds?.has(entryEventId(ev))) return true;
      if (revealedIndices.has(index)) return false;
      return forceCovered || getMediaInfoSpoiler(entryMedia(ev)).isSpoiler;
    },
    [events, hiddenEventIds, forceCovered, revealedIndices]
  );

  // Lightbox items are derived directly from the events array on every render, so
  // the count and the image at each index can never drift from the grid.
  const items = useMemo(
    () =>
      events.map((e, i) => {
        const media = entryMedia(e);
        const spoiler = getMediaInfoSpoiler(media);
        const coveredByFlag = hiddenEventIds?.has(entryEventId(e)) === true;
        const covered = isTileCovered(i);
        const ready = srcsRef.current[i];
        const isVideo = e.content.type === 'video';
        return {
          src: covered ? null : (ready?.src ?? null),
          type: isVideo ? ('video' as const) : ('image' as const),
          onError: ready?.onMediaError,
          placeholder:
            isVideo && !covered && ready?.videoLoad?.needsClick ? (
              <VideoPlaceholder
                poster={ready.poster}
                sizeBytes={media?.size ?? undefined}
                durationMs={media?.durationMs ?? undefined}
                load={ready.videoLoad}
              />
            ) : undefined,
          filename: (media ? mediaLabel(media) : 'image') || 'image',
          isSpoiler: covered,
          spoilerReason: spoiler.reason,
          label:
            coveredByFlag || (forceCovered && !revealedIndices.has(i)) ? coverLabel : undefined,
          revealed: revealedIndices.has(i),
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, tick, isTileCovered, revealedIndices, forceCovered, hiddenEventIds, coverLabel]
  );

  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [lightboxTick, setLightboxTick] = useState(0);
  const [loadingFullIndex, setLoadingFullIndex] = useState<number | null>(null);

  const openLightbox = useCallback(
    (index: number) => {
      setRevealedIndices((prev) => (prev.has(index) ? prev : new Set(prev).add(index)));
      // In a room timeline the room's viewer pages on through the rest of the room's media
      const ev = events[index];
      const src = srcsRef.current[index]?.src ?? undefined;
      if (ev && mediaViewer?.open(ev.id, { src, gallery: events.map((e) => e.id) })) return;
      setLightboxIndex(index);
      srcsRef.current[index]?.videoLoad?.start();
    },
    [events, mediaViewer]
  );

  // Moving on from a video that is still downloading stops the download
  useEffect(() => {
    if (lightboxIndex === null) return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return () => srcsRef.current[lightboxIndex]?.videoLoad?.cancel();
  }, [lightboxIndex]);

  // Mount hidden decrypters for every out-of-view image once the lightbox opens,
  // so each slide resolves to the correct source.
  useEffect(() => {
    if (lightboxIndex === null) return;
    setLightboxTick((n) => n + 1);
  }, [lightboxIndex]);

  useEffect(() => {
    if (lightboxIndex === null) return undefined;
    const ready = srcsRef.current[lightboxIndex];
    if (!ready?.src || ready.videoLoad) return undefined;
    let current = true;
    setLoadingFullIndex(lightboxIndex);
    void (async () => {
      const full = await ready.requestFullRes();
      if (full && srcsRef.current[lightboxIndex]?.src !== full) {
        srcsRef.current[lightboxIndex] = { ...ready, src: full };
        setTick((n) => n + 1);
      }
      if (current) setLoadingFullIndex((i) => (i === lightboxIndex ? null : i));
    })();
    return () => {
      current = false;
    };
  }, [lightboxIndex, lightboxTick, tick]);

  const goPrev = useCallback(() => {
    setLightboxIndex((i) => (i === null ? i : Math.max(i - 1, 0)));
  }, []);

  const goNext = useCallback(() => {
    setLightboxIndex((i) => (i === null ? i : Math.min(i + 1, count - 1)));
  }, [count]);

  const closeLightbox = useCallback(() => setLightboxIndex(null), []);

  const { t } = useTranslation();
  const toast = useToast();
  const saveMedia = useSaveMedia(client);
  const [savingAll, setSavingAll] = useState(false);
  const handleSaveAll = useCallback(async () => {
    setSavingAll(true);
    try {
      // Images hidden from this view (e.g. by moderation) are left out.
      if (window.desktopAPI?.saveMedia) {
        for (const [i, e] of events.entries()) {
          const media = entryMedia(e);
          if (media && hiddenEventIds?.has(entryEventId(e)) !== true)
            await saveMedia(media, galleryFileName(media, i));
        }
        return;
      }
      const toSave = events.flatMap((e, i) =>
        hiddenEventIds?.has(entryEventId(e)) === true
          ? []
          : [
              {
                filename: galleryFileName(entryMedia(e), i),
                load: srcsRef.current[i]?.requestFullRes ?? (() => Promise.resolve(null)),
              },
            ]
      );
      const { failed } = await saveGalleryImages(toSave);
      if (failed > 0) {
        toast.error(t('mediaLightbox.saveAllFailed', { failed, total: toSave.length }));
      }
    } finally {
      setSavingAll(false);
    }
  }, [events, hiddenEventIds, saveMedia, toast, t]);

  // Not what the slide plays: a video the desktop shell streams has no file behind its address
  const handleDownload = useCallback(() => {
    if (lightboxIndex === null) return;
    const media = entryMedia(events[lightboxIndex]);
    if (media) void saveMedia(media, galleryFileName(media, lightboxIndex));
  }, [events, lightboxIndex, saveMedia]);

  const gridStyle: CSSProperties = {
    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
    // Three pictures: one tall tile on the left, two equal tiles stacked on the right. The
    // container is square, so both rows are the same height as a column and the two right
    // tiles stay square instead of stretching to the tall picture's own aspect ratio.
    ...(count === 3 ? { aspectRatio: '1 / 1', gridTemplateRows: '1fr 1fr' } : {}),
  };

  return (
    <>
      <div className={css.gallery} style={gridStyle}>
        {events.slice(0, visibleCount).map((event, idx) => {
          const isTall = count === 3 && idx === 0;
          return (
            <MemoGalleryImage
              key={event.id ?? idx}
              index={idx}
              event={event}
              client={client}
              style={
                count === 3
                  ? isTall
                    ? { gridRow: 'span 2' }
                    : undefined
                  : { aspectRatio: '1 / 1' }
              }
              revealed={revealedIndices.has(idx)}
              onReveal={handleReveal}
              onReady={handleReady}
              onOpen={openLightbox}
              forceCovered={forceCovered}
              hidden={hiddenEventIds?.has(entryEventId(event)) === true}
              coverLabel={coverLabel}
              onRevealCover={handleRevealTile}
            />
          );
        })}
        {extras > 0 && (
          <button
            type="button"
            className={css.galleryMore}
            style={{ aspectRatio: '1 / 1' }}
            onClick={() =>
              isTileCovered(visibleCount)
                ? handleRevealTile(visibleCount)
                : openLightbox(visibleCount)
            }
            aria-label={`+${extras}`}
          >
            +{extras}
          </button>
        )}
      </div>

      {lightboxIndex !== null && (
        <MediaLightbox
          items={items}
          itemIndex={lightboxIndex}
          onPrev={lightboxIndex > 0 ? goPrev : undefined}
          onNext={lightboxIndex < count - 1 ? goNext : undefined}
          name={senderName}
          avatarMxc={senderAvatar}
          avatarId={events[0]?.sender}
          client={client}
          onRevealItem={handleRevealTile}
          onShowInChat={mediaViewer?.showInChat(events[lightboxIndex])}
          onShowAll={mediaViewer?.openAllMedia}
          onDownload={isTileCovered(lightboxIndex) ? undefined : handleDownload}
          loadingFull={loadingFullIndex === lightboxIndex}
          onClose={closeLightbox}
          onSaveAll={() => void handleSaveAll()}
          saveAllBusy={savingAll}
        />
      )}

      {lightboxIndex !== null &&
        Array.from({ length: count }, (_, i) => i)
          .filter((i) => i >= visibleCount)
          .map((i) => (
            <span key={i} style={{ display: 'none' }}>
              <MemoGalleryImage
                index={i}
                event={events[i]}
                client={client}
                revealed={revealedIndices.has(i)}
                onReveal={handleReveal}
                onReady={handleReady}
                forceCovered={forceCovered}
                hidden={events[i] ? hiddenEventIds?.has(entryEventId(events[i])) === true : false}
                coverLabel={coverLabel}
                onRevealCover={handleRevealTile}
                eager
              />
            </span>
          ))}
    </>
  );
}

type ItemMedia = ReturnType<typeof useDecryptedMedia>;

function GalleryFileItem({
  entry,
  client,
  render,
}: {
  entry: MatrixEvent;
  client: MatrixClient;
  render: (entry: MatrixEvent, media: ItemMedia) => ReactNode;
}) {
  return render(entry, useDecryptedMedia(entry, client));
}

interface GalleryItemsProps {
  event: MatrixEvent;
  client: MatrixClient;
  senderName: string;
  mediaCover: MediaCover | null;
  onRevealMedia?: () => void;
  /** Draws an audio or file item */
  renderItem: (entry: MatrixEvent, media: ItemMedia) => ReactNode;
}

/** The items of a gallery message (MSC4274): pictures and videos in a grid, anything else below. */
export function GalleryItems({
  event,
  client,
  senderName,
  mediaCover,
  onRevealMedia,
  renderItem,
}: GalleryItemsProps) {
  const [visual, others] = useMemo(() => {
    const entries = galleryItemEntries(event);
    const isVisual = ({ content }: MatrixEvent) =>
      content.type === 'image' || content.type === 'video';
    return [entries.filter(isVisual), entries.filter((entry) => !isVisual(entry))];
  }, [event]);
  return (
    <>
      {visual.length > 0 && (
        <MessageGallery
          events={visual}
          client={client}
          senderName={senderName}
          senderAvatar={personaAvatar(event.persona, event.senderAvatar)}
          forceCovered={mediaCover != null}
          coverLabel={mediaCover?.label}
          onRevealTile={onRevealMedia}
        />
      )}
      {others.map((entry) => (
        <GalleryFileItem key={entry.id} entry={entry} client={client} render={renderItem} />
      ))}
    </>
  );
}
