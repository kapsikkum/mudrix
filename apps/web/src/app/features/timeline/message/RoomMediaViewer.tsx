import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { EyeSlashIcon, PlayIcon } from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { MediaLightbox, type LightboxMedia } from '@/app/components/MediaLightbox/MediaLightbox';
import type { BuildContext } from '@/app/hooks/useTimeline';
import { scrollBehavior } from '@/app/hooks/useReducedMotion';
import { hiddenMediaAtom } from '@/app/store/atoms';
import { blurhashDataUrl } from '@/util/blurhash';
import { useDecryptedMedia, type ManualVideoLoad } from './encryption';
import { mediaLabel, type EventEntry } from './entry';
import { galleryFileName } from './galleryDownload';
import { retainCachedBlobUrl } from './mediaCache';
import { plainMediaUrl } from './media';
import { useMediaCoveredByPreference } from './privacy';
import { getMediaInfoSpoiler } from './spoiler';
import { VideoPlaceholder } from './VideoPlaceholder';
import { collectRoomMedia, type RoomMediaItem } from './roomMedia';
import { useSaveMedia } from './useSaveMedia';
import * as css from './RoomMediaViewer.css';

/** Load more of the room once the viewer is this close to either end of what is loaded. */
const PAGINATE_WITHIN = 3;

interface OpenOptions {
  /** Where a video that was already playing in the timeline picks up. */
  initialTime?: number;
  /** What the timeline already shows for this item, used until the viewer has its own copy. */
  src?: string;
  /** The items it is shown together with, which can be saved at once. */
  gallery?: readonly string[];
}

interface RoomMediaViewerApi {
  /** Opens the viewer at this item; false when the item isn't room media (the caller shows its own). */
  open: (key: string, options?: OpenOptions) => boolean;
  /** The timeline revealed these items, so the viewer doesn't cover them again. */
  markRevealed: (keys: readonly string[]) => void;
  /** Takes the timeline to this entry; undefined while it is unsent. */
  showInChat: (entry: EventEntry | undefined) => (() => void) | undefined;
  /** Opens the panel with the room's media, links and docs; undefined inside that panel. */
  openAllMedia?: () => void;
}

const RoomMediaViewerContext = createContext<RoomMediaViewerApi | null>(null);
const RevealedMediaContext = createContext<ReadonlySet<string>>(new Set());

/** The room's media viewer, or null outside a room timeline. */
export function useRoomMediaViewer(): RoomMediaViewerApi | null {
  return useContext(RoomMediaViewerContext);
}

/** Which of the room's media is covered: spoilers, what the settings hide, and what was hidden by hand. */
export function useMediaCovers(roomId: string) {
  const viewer = useRoomMediaViewer();
  const revealed = useContext(RevealedMediaContext);
  const coveredByPreference = useMediaCoveredByPreference(roomId);
  const [hiddenMedia, setHiddenMedia] = useAtom(hiddenMediaAtom);

  const isCovered = useCallback(
    (item: RoomMediaItem) =>
      !revealed.has(item.key) &&
      (getMediaInfoSpoiler(item.media).isSpoiler ||
        coveredByPreference ||
        hiddenMedia[item.eventId] === true),
    [revealed, coveredByPreference, hiddenMedia]
  );

  const reveal = useCallback(
    (item: RoomMediaItem) => {
      viewer?.markRevealed([item.key]);
      setHiddenMedia((prev) => {
        if (prev[item.eventId] !== true) return prev;
        const next = { ...prev };
        delete next[item.eventId];
        return next;
      });
    },
    [viewer, setHiddenMedia]
  );

  return { isCovered, reveal };
}

interface TimelineSource {
  events: Parameters<typeof collectRoomMedia>[0];
  buildContext: BuildContext;
  redactedIds: ReadonlySet<string>;
  canPaginateBack: boolean;
  canPaginateForward: boolean;
  isPaginating: boolean;
  paginate: (backwards: boolean) => Promise<void>;
}

interface ProviderProps extends TimelineSource {
  client: MudrixClient;
  roomId: string;
  onJumpToEvent: (eventId: string) => void;
  onOpenAllMedia?: () => void;
  children: ReactNode;
}

interface Opened {
  key: string;
  initialTime: number;
  src: string | null;
  gallery: readonly string[];
}

/** Lets every picture and video in the timeline open one viewer that pages through the whole room. */
export function RoomMediaViewerProvider({
  client,
  roomId,
  onJumpToEvent,
  onOpenAllMedia,
  children,
  ...source
}: ProviderProps) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(() => new Set());
  const sourceRef = useRef(source);
  sourceRef.current = source;

  useEffect(() => {
    setOpened(null);
    setRevealed(new Set());
  }, [roomId]);

  const markRevealed = useCallback((keys: readonly string[]) => {
    setRevealed((prev) => {
      if (keys.every((key) => prev.has(key))) return prev;
      const next = new Set(prev);
      for (const key of keys) next.add(key);
      return next;
    });
  }, []);

  const open = useCallback(
    (key: string, options?: OpenOptions) => {
      const { events, buildContext, redactedIds } = sourceRef.current;
      const found = collectRoomMedia(events, buildContext, redactedIds).some(
        (item) => item.key === key
      );
      if (!found) return false;
      markRevealed([key]);
      setOpened({
        key,
        initialTime: options?.initialTime ?? 0,
        src: options?.src ?? null,
        gallery: options?.gallery ?? [],
      });
      return true;
    },
    [markRevealed]
  );

  const close = useCallback(() => setOpened(null), []);

  const showInChat = useCallback(
    (entry: EventEntry | undefined) => {
      const eventId = entry?.eventId;
      return eventId ? () => onJumpToEvent(eventId) : undefined;
    },
    [onJumpToEvent]
  );

  const api = useMemo(
    () => ({ open, markRevealed, showInChat, openAllMedia: onOpenAllMedia }),
    [open, markRevealed, showInChat, onOpenAllMedia]
  );

  return (
    <RoomMediaViewerContext.Provider value={api}>
      <RevealedMediaContext.Provider value={revealed}>
        {children}
        {opened && (
          <RoomMediaLightbox
            key={`${opened.key}:${opened.initialTime}`}
            client={client}
            roomId={roomId}
            opened={opened}
            onClose={close}
            {...source}
          />
        )}
      </RevealedMediaContext.Provider>
    </RoomMediaViewerContext.Provider>
  );
}

interface SlideSource {
  src: string | null;
  poster: string | null;
  loadingFull: boolean;
  videoLoad: ManualVideoLoad | null;
  onError?: () => void;
}

function sameSource(a: SlideSource | undefined, b: SlideSource): boolean {
  return (
    !!a &&
    a.src === b.src &&
    a.poster === b.poster &&
    a.loadingFull === b.loadingFull &&
    a.onError === b.onError &&
    a.videoLoad?.needsClick === b.videoLoad?.needsClick &&
    a.videoLoad?.checking === b.videoLoad?.checking &&
    a.videoLoad?.loading === b.videoLoad?.loading &&
    a.videoLoad?.progress === b.videoLoad?.progress
  );
}

interface SlideLoaderProps {
  item: RoomMediaItem;
  client: MudrixClient;
  active: boolean;
  /** The item the viewer was opened at: what the timeline already had, and whether to fetch a large video. */
  opened: Opened | null;
  onChange: (key: string, source: SlideSource | null) => void;
}

/** Loads one slide (the current one and its neighbours) and reports what it has. */
function SlideLoader({ item, client, active, opened, onChange }: SlideLoaderProps) {
  const isVideo = item.kind === 'video';
  const { mediaSrc, thumbnailSrc, loadPlainMedia, requestFullRes, videoLoad, onMediaError } =
    useDecryptedMedia(item.entry, client, {
      previewOnly: isVideo && !active,
      showErrors: active,
    });
  const [full, setFull] = useState<string | null>(null);
  const [loadingFull, setLoadingFull] = useState(!isVideo);
  const requestFullResRef = useRef(requestFullRes);
  requestFullResRef.current = requestFullRes;

  const { key } = item;
  useEffect(() => {
    if (isVideo) return undefined;
    let cancelled = false;
    void requestFullResRef.current().then((url) => {
      if (cancelled) return;
      setFull(url);
      setLoadingFull(false);
    });
    return () => {
      cancelled = true;
    };
  }, [isVideo, key]);

  // A video that waits for a click, or that the desktop shell streams, has no blob to fetch here
  const ownSource = videoLoad?.needsClick === true || videoLoad?.streaming === true;
  const mxcUrl = plainMediaUrl(item.media.source);
  const plain =
    !mediaSrc && (!isVideo || active) && !ownSource && mxcUrl ? loadPlainMedia(mxcUrl) : null;
  const src = full ?? mediaSrc ?? plain ?? opened?.src ?? null;
  const poster = isVideo ? (thumbnailSrc ?? blurhashDataUrl(item.media.blurhash ?? null)) : null;
  // The slide's media must not be dropped to make room in the in-memory cache
  useEffect(() => (src ? retainCachedBlobUrl(src) : undefined), [src]);

  // The video that was clicked to open the viewer starts loading at once; one paged to waits for a click.
  const loadRef = useRef(videoLoad);
  loadRef.current = videoLoad;
  const wantsStart = active && opened !== null && !src && videoLoad?.needsClick === true;
  useEffect(() => {
    if (wantsStart) loadRef.current?.start();
  }, [wantsStart]);
  // Paging away from a video that is still downloading stops the download
  useEffect(() => {
    if (!active || !isVideo) return undefined;
    return () => {
      if (loadRef.current?.loading) loadRef.current.cancel();
    };
  }, [active, isVideo]);

  const { needsClick, checking, loading, progress } = videoLoad ?? {};
  useEffect(() => {
    onChange(key, { src, poster, loadingFull, videoLoad: loadRef.current, onError: onMediaError });
  }, [
    key,
    src,
    poster,
    loadingFull,
    onMediaError,
    onChange,
    needsClick,
    checking,
    loading,
    progress,
  ]);
  useEffect(() => () => onChange(key, null), [key, onChange]);

  return null;
}

interface MediaThumbProps {
  item: RoomMediaItem;
  client: MudrixClient;
  index: number;
  covered: boolean;
  className: string;
  current?: boolean;
  onSelect: (index: number) => void;
  onMenu?: (e: MouseEvent, index: number) => void;
}

export const MediaThumb = memo(function MediaThumb({
  item,
  client,
  index,
  covered,
  className,
  current,
  onSelect,
  onMenu,
}: MediaThumbProps) {
  const ref = useRef<HTMLButtonElement>(null);
  const { mediaSrc, thumbnailSrc, loadPlainMedia } = useDecryptedMedia(item.entry, client, {
    enabled: !covered,
    targetRef: ref,
    previewOnly: true,
    showErrors: false,
  });
  const mxcUrl = plainMediaUrl(item.media.source);
  // An unencrypted picture without a thumbnail of its own shows the picture itself
  const plain =
    !mediaSrc && item.kind === 'image' && !item.media.thumbnailSource && mxcUrl && !covered
      ? loadPlainMedia(mxcUrl)
      : null;
  const src = covered ? null : item.kind === 'video' ? thumbnailSrc : (mediaSrc ?? plain);

  return (
    <button
      ref={ref}
      type="button"
      className={className}
      onClick={() => onSelect(index)}
      onContextMenu={onMenu && ((e) => onMenu(e, index))}
      aria-label={mediaLabel(item.media)}
      aria-current={current || undefined}
      data-current={current || undefined}
    >
      {src ? (
        <img src={src} alt="" className={css.thumbImg} draggable={false} />
      ) : covered ? (
        <EyeSlashIcon size={18} />
      ) : null}
      {item.kind === 'video' && (
        <span className={css.videoBadge}>
          <PlayIcon size={9} weight="fill" />
        </span>
      )}
    </button>
  );
});

interface MediaStripProps {
  media: RoomMediaItem[];
  client: MudrixClient;
  index: number;
  isCovered: (item: RoomMediaItem) => boolean;
  onSelect: (index: number) => void;
}

function MediaStrip({ media, client, index, isCovered, onSelect }: MediaStripProps) {
  const ref = useRef<HTMLDivElement>(null);
  const scrolledRef = useRef(false);
  const currentKey = media[index]?.key;

  // Keep the current thumbnail in the middle: at once on opening, smoothly after that.
  useEffect(() => {
    const el = ref.current?.querySelector('[data-current]');
    if (!el) return;
    el.scrollIntoView({
      inline: 'center',
      block: 'nearest',
      behavior: scrolledRef.current ? scrollBehavior() : 'auto',
    });
    scrolledRef.current = true;
  }, [currentKey, media.length]);

  // A mouse wheel scrolls the strip sideways instead of zooming the picture behind it
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onWheel = (e: WheelEvent) => {
      e.stopPropagation();
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  return (
    <div ref={ref} className={css.strip}>
      {media.map((item, i) => (
        <MediaThumb
          key={item.key}
          item={item}
          client={client}
          index={i}
          covered={isCovered(item)}
          className={i === index ? `${css.thumb} ${css.thumbCurrent}` : css.thumb}
          current={i === index}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

interface RoomMediaLightboxProps extends TimelineSource {
  client: MudrixClient;
  roomId: string;
  opened: Opened;
  onClose: () => void;
}

function nearestByTime(media: RoomMediaItem[], timestamp: number): number {
  let best = -1;
  let bestDiff = Infinity;
  media.forEach((item, i) => {
    const diff = Math.abs(item.timestamp - timestamp);
    if (diff < bestDiff) {
      best = i;
      bestDiff = diff;
    }
  });
  return best;
}

function RoomMediaLightbox({
  client,
  roomId,
  opened,
  onClose,
  events,
  buildContext,
  redactedIds,
  canPaginateBack,
  canPaginateForward,
  isPaginating,
  paginate,
}: RoomMediaLightboxProps) {
  const { t } = useTranslation();
  const viewer = useRoomMediaViewer();
  const { isCovered, reveal } = useMediaCovers(roomId);

  const media = useMemo(
    () => collectRoomMedia(events, buildContext, redactedIds),
    [events, buildContext, redactedIds]
  );

  // Follow the item by key, so loading older messages doesn't move the viewer to another one. If
  // the item goes away (redacted, or its sender ignored), show the one nearest to it in time.
  const [currentKey, setCurrentKey] = useState(opened.key);
  const lastTimestampRef = useRef<number | null>(null);
  const foundIndex = media.findIndex((item) => item.key === currentKey);
  const index =
    foundIndex !== -1
      ? foundIndex
      : lastTimestampRef.current !== null
        ? nearestByTime(media, lastTimestampRef.current)
        : -1;
  const current = index !== -1 ? media[index] : undefined;
  if (current) lastTimestampRef.current = current.timestamp;

  const eventsLength = events.length;
  useEffect(() => {
    if (!current) {
      if (eventsLength > 0) onClose();
    } else if (current.key !== currentKey) {
      setCurrentKey(current.key);
    }
  }, [current, currentKey, eventsLength, onClose]);

  const [sources, setSources] = useState<Readonly<Record<string, SlideSource>>>({});
  const handleSource = useCallback((key: string, source: SlideSource | null) => {
    setSources((prev) => {
      if (source === null) {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return sameSource(prev[key], source) ? prev : { ...prev, [key]: source };
    });
  }, []);

  // Near either end of what is loaded, load more of the room. A page that brought no new
  // messages is not asked for again until the timeline changes.
  const stalledRef = useRef<{ backwards: boolean; length: number } | null>(null);
  useEffect(() => {
    if (index === -1 || isPaginating) return;
    const nearOldest = index < PAGINATE_WITHIN && canPaginateBack;
    const nearNewest = index >= media.length - PAGINATE_WITHIN && canPaginateForward;
    const backwards = nearOldest;
    if (!nearOldest && !nearNewest) return;
    const stalled = stalledRef.current;
    if (stalled && stalled.backwards === backwards && stalled.length === eventsLength) return;
    stalledRef.current = { backwards, length: eventsLength };
    void paginate(backwards);
  }, [
    index,
    media.length,
    isPaginating,
    canPaginateBack,
    canPaginateForward,
    eventsLength,
    paginate,
  ]);

  const selectIndex = useCallback(
    (i: number) => {
      const item = media[i];
      if (item) setCurrentKey(item.key);
    },
    [media]
  );
  const goPrev = useCallback(() => selectIndex(index - 1), [selectIndex, index]);
  const goNext = useCallback(() => selectIndex(index + 1), [selectIndex, index]);

  const handleReveal = useCallback(
    (i: number) => {
      const item = media[i];
      if (item) reveal(item);
    },
    [media, reveal]
  );

  const items = useMemo(
    () =>
      media.map((item): LightboxMedia => {
        const covered = isCovered(item);
        const spoiler = getMediaInfoSpoiler(item.media);
        const source = covered ? undefined : sources[item.key];
        const load = source?.videoLoad;
        return {
          key: item.key,
          type: item.kind,
          src: source?.src ?? null,
          poster: source?.poster ?? null,
          loadingFull: source?.loadingFull ?? false,
          onError: source?.onError,
          placeholder:
            item.kind === 'video' && load?.needsClick && !source?.src ? (
              <VideoPlaceholder
                poster={source?.poster ?? null}
                sizeBytes={
                  typeof item.media.size === 'number' && item.media.size >= 0
                    ? item.media.size
                    : undefined
                }
                durationMs={item.media.durationMs ?? undefined}
                load={load}
              />
            ) : undefined,
          initialTime: item.key === opened.key ? opened.initialTime : undefined,
          filename: mediaLabel(item.media),
          isSpoiler: covered,
          spoilerReason: spoiler.reason,
          label: covered && !spoiler.isSpoiler ? t('timeline.showMedia') : undefined,
          revealed: !covered,
          senderName: item.senderName,
          senderId: item.senderId,
          senderAvatar: item.senderAvatar,
          timestamp: item.timestamp,
        };
      }),
    [media, isCovered, sources, opened, t]
  );

  const saveMedia = useSaveMedia(client);
  const [savingAll, setSavingAll] = useState(false);

  if (!current) return null;

  // Pictures still covered (a spoiler, or hidden by moderation) are left out
  const gallery = opened.gallery.includes(current.key)
    ? media.filter((item) => opened.gallery.includes(item.key) && !isCovered(item))
    : [];
  const saveAll = async () => {
    setSavingAll(true);
    for (const [i, item] of gallery.entries()) {
      await saveMedia(item.media, galleryFileName(item.media, i));
    }
    setSavingAll(false);
  };

  const loaders = [index - 1, index, index + 1]
    .map((i) => media[i])
    .filter((item): item is RoomMediaItem => item !== undefined && !isCovered(item));

  return (
    <>
      <MediaLightbox
        items={items}
        itemIndex={index}
        onPrev={index > 0 ? goPrev : undefined}
        onNext={index < media.length - 1 ? goNext : undefined}
        onRevealItem={handleReveal}
        onShowInChat={viewer?.showInChat(current.entry)}
        onShowAll={viewer?.openAllMedia}
        client={client}
        onClose={onClose}
        onDownload={isCovered(current) ? undefined : () => void saveMedia(current.media)}
        onSaveAll={gallery.length > 1 ? () => void saveAll() : undefined}
        saveAllCount={gallery.length}
        saveAllBusy={savingAll}
        thumbnails={
          media.length > 1 ? (
            <MediaStrip
              media={media}
              client={client}
              index={index}
              isCovered={isCovered}
              onSelect={selectIndex}
            />
          ) : undefined
        }
      />
      {loaders.map((item) => (
        <SlideLoader
          key={item.key}
          item={item}
          client={client}
          active={item.key === current.key}
          opened={item.key === opened.key ? opened : null}
          onChange={handleSource}
        />
      ))}
    </>
  );
}
