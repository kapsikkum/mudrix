import { useState, useEffect, useRef, useCallback, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import type { DownloadProgress, MediaInfo, MediaSource, MudrixClient } from '@mudrix/core';
import { useSyncState } from '@/app/data';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { getSafeMimeType } from '@/util/safeMimeType';
import { sniffMimeType } from '@/util/sniffMimeType';
import {
  captureMediaCacheScope,
  getMediaCacheKey,
  getCachedMedia,
  setCachedMedia,
  getCachedBlobUrl,
  setCachedBlobUrl,
  deleteCachedBlobUrl,
  retainCachedBlobUrl,
  isMediaCacheScopeCurrent,
  type MediaCacheScope,
} from './mediaCache';
import { getMediaBlobUrl, plainMediaUrl, registerMediaQueueClear } from './media';
import {
  isMediaLoadAborted,
  queueMediaLoad,
  type MediaLoadOptions,
  type MediaPriority,
} from './mediaQueue';
import { isInViewport, useNearViewport, useOnScreenRef } from './nearViewport';
import { fetchMediaBlobUrl, mediaBlobCacheKey } from '@/app/components/Avatar';
import { entryMedia, type EventEntry } from './entry';
import { DownloadStalledError, downloadMedia, isCancelled } from './mediaDownload';
import { isTextCardFile } from './FilePreviewModal';
import type { AudioStream } from '@/app/hooks/useAudioPlayback';
import { closeMediaStream, isDesktop, openMediaStream } from '@/bridge/desktop';
import {
  canStreamWebMedia,
  closeWebMediaStream,
  openWebMediaStream,
  type MediaRequestClient,
} from '@/bridge/webMediaStream';

// Videos at or above this size (or of unknown size) wait for a click instead of downloading on render.
const MANUAL_VIDEO_MIN_BYTES = 8 * 1024 * 1024;
// Smaller audio loads whole: that takes no longer, and the copy is kept for the next time.
const STREAM_AUDIO_MIN_BYTES = 1024 * 1024;
/** Marks a stream's second try. The shell ignores it, and the player sees a new address. */
const STREAM_RETRY = '?again';

export interface ManualVideoLoad {
  /** True while the video is not loaded and waits for the user to start it (or is being fetched). */
  needsClick: boolean;
  /** The persistent cache is still being checked, so no button is offered yet. */
  checking: boolean;
  loading: boolean;
  /** How much of the download has arrived; null before the first report. */
  progress: DownloadProgress | null;
  /** The user started this download, so playback may begin as soon as it is ready. */
  autoPlay: boolean;
  /** Streams the file by range, so there is nothing to download first. */
  streaming: boolean;
  start: () => void;
  cancel: () => void;
}

interface MediaTarget {
  source: MediaSource;
  key: string;
  mimeType?: string;
}

function encryptedTarget(source: MediaSource | null, mimeType?: string): MediaTarget | null {
  if (!source || !('file' in source)) return null;
  const file = source.file as { url?: unknown; iv?: unknown } | null;
  if (!file || typeof file.url !== 'string') return null;
  return {
    source,
    key: getMediaCacheKey({ url: file.url, iv: typeof file.iv === 'string' ? file.iv : '' }),
    mimeType,
  };
}

/** Why a message's media could not be shown: the download itself, or decrypting it. */
export type MediaFailure = 'load' | 'decrypt';

/**
 * Attachment decryption errors from matrix-sdk (a hash mismatch, a missing hash, an unknown
 * attachment version or undecodable key material); anything else is the download failing.
 */
export function isDecryptError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /decrypt|missing a hash|encrypted attachment|encryption info|base64/i.test(message);
}

/** A stalled download is slow, not broken: it must not block a later retry the way a real failure does. */
function isMediaDownloadTimeout(err: unknown): boolean {
  return err instanceof DownloadStalledError;
}

/** The decrypted media from the in-memory or persistent cache, if it is in either. */
async function resolveCached(
  key: string,
  scope: MediaCacheScope = captureMediaCacheScope()
): Promise<string | null> {
  if (!isMediaCacheScopeCurrent(scope)) return null;
  const cachedUrl = getCachedBlobUrl(key);
  if (cachedUrl) return cachedUrl;

  const cached = await getCachedMedia(key, scope);
  if (!cached || !isMediaCacheScopeCurrent(scope)) return null;
  const blobUrl = URL.createObjectURL(new Blob([cached.data], { type: cached.mimeType }));
  setCachedBlobUrl(key, blobUrl, cached.mimeType, cached.data.byteLength);
  return blobUrl;
}

async function storeDecrypted(
  target: MediaTarget,
  bytes: Uint8Array,
  scope: MediaCacheScope
): Promise<string> {
  if (!isMediaCacheScopeCurrent(scope)) throw new Error('Media cache session changed');
  const type = getSafeMimeType(target.mimeType ?? '');
  const buffer = bytes.slice().buffer as ArrayBuffer;
  const blobUrl = URL.createObjectURL(new Blob([buffer], { type }));
  setCachedBlobUrl(target.key, blobUrl, type, buffer.byteLength);
  // Persist after the blob exists: the image can show as soon as its bytes arrived instead of
  // waiting for the IndexedDB write (and its limit scan) to finish, which is slow on WebKitGTK.
  // setCachedMedia re-checks the session scope itself, so a sign-out in between cannot store it.
  void setCachedMedia(target.key, buffer, type, scope);
  return blobUrl;
}

// Downloads go through the media queue, by cache key and session: the same media is often
// mounted twice at once (the message itself and a reply quote or gallery tile of it), and both
// mounts share one download and decryption. The queue also caps how many run at once, so a
// room full of media loads what is on screen first.
async function resolveEncrypted(
  client: MudrixClient,
  target: MediaTarget,
  options: MediaLoadOptions = {}
): Promise<string> {
  registerMediaQueueClear();
  const scope = captureMediaCacheScope();
  const cachedUrl = await resolveCached(target.key, scope);
  if (cachedUrl) return cachedUrl;

  const flightKey = `enc\0${scope.userId ?? ''}\0${scope.generation}\0${target.key}`;
  // downloadMedia (not client.media) so a stall actually cancels the core download: a timer
  // that only rejects the promise would leave the transfer running and a retry would start a
  // second one beside it.
  return queueMediaLoad(
    flightKey,
    async () => {
      // Another mount may have loaded it while this one waited in the queue.
      const loaded = isMediaCacheScopeCurrent(scope) ? getCachedBlobUrl(target.key) : null;
      if (loaded) return loaded;
      const bytes = await downloadMedia(client, target.source, {});
      return storeDecrypted(target, bytes, scope);
    },
    options
  );
}

interface ProgressOptions {
  sizeHint?: number;
  onProgress: (progress: DownloadProgress) => void;
  signal: AbortSignal;
}

/** Like `resolveEncrypted` for a video the user asked for: progress, cancel, stall timeout. */
async function resolveEncryptedWithProgress(
  client: MudrixClient,
  target: MediaTarget,
  options: ProgressOptions
): Promise<string> {
  const scope = captureMediaCacheScope();
  const cachedUrl = await resolveCached(target.key, scope);
  if (cachedUrl) return cachedUrl;
  return storeDecrypted(target, await downloadMedia(client, target.source, options), scope);
}

/** The same for an unencrypted video, kept in the in-memory cache under its `mxc://` key. */
async function resolvePlainWithProgress(
  client: MudrixClient,
  mxcUrl: string,
  mimeType: string | undefined,
  options: ProgressOptions
): Promise<string> {
  const scope = captureMediaCacheScope();
  const key = mediaBlobCacheKey(mxcUrl);
  const cached = getCachedBlobUrl(key);
  if (cached) return cached;
  const bytes = await downloadMedia(client, { url: mxcUrl }, options);
  if (!isMediaCacheScopeCurrent(scope)) throw new Error('Media cache session changed');
  const sniffed = sniffMimeType(bytes);
  // Never trust a declared type: only known-safe ones reach the blob
  const type = getSafeMimeType(sniffed ?? mimeType ?? '');
  const blobUrl = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  setCachedBlobUrl(key, blobUrl, type, bytes.byteLength);
  return blobUrl;
}

export interface DecryptedMediaOptions {
  /** False while the media is covered or hidden: nothing loads. */
  enabled?: boolean;
  showErrors?: boolean;
  /**
   * Loading waits until this element nears the viewport, and media on screen loads first.
   * Without it, media loads right away.
   */
  targetRef?: RefObject<Element | null>;
  /** Only what a reply preview shows: pictures and posters, never a video, audio or other file. */
  previewOnly?: boolean;
}

export function useDecryptedMedia(
  event: EventEntry,
  client: MudrixClient,
  options: DecryptedMediaOptions = {}
): {
  mediaSrc: string | null;
  thumbnailSrc: string | null;
  isDecrypting: boolean;
  /** Why the media failed, or null while it loads or once it has. */
  failure: MediaFailure | null;
  /** Tries a failed download again. */
  retry: () => void;
  setMediaSrc: (url: string) => void;
  /**
   * The blob URL of unencrypted media by its `mxc://` URL: the cached one, or null while it
   * loads (once the element nears the viewport); the result arrives as `mediaSrc`.
   */
  loadPlainMedia: (mxcUrl: string) => string | null;
  /** Click-to-download state for videos; null for everything else. */
  videoLoad: ManualVideoLoad | null;
  /** `force` skips the in-memory blob URL cache (its URL may have been revoked). */
  requestFullRes: (force?: boolean) => Promise<string | null>;
  /** Plays audio while it downloads; null where that isn't possible or a copy is already here. */
  openAudioStream: () => Promise<AudioStream | null>;
  /** The streamed video failed to play: fall back to loading the whole file */
  onMediaError: () => void;
} {
  const { enabled = true, showErrors = true, targetRef, previewOnly = false } = options;
  const { t } = useTranslation();
  const toast = useToast();
  const syncState = useSyncState();
  const [mediaSrc, setMediaSrc_] = useState<string | null>(null);
  const [thumbnailSrc, setThumbnailSrc_] = useState<string | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [failure, setFailure] = useState<MediaFailure | null>(null);
  const [reconnectTick, setReconnectTick] = useState(0);
  const [manualRequested, setManualRequested] = useState(false);
  const [videoProgress, setVideoProgress] = useState<DownloadProgress | null>(null);
  // The cache key a deferred video was last found missing from the persistent cache under.
  const [missedKey, setMissedKey] = useState<string | null>(null);

  const eventId = event.eventId ?? event.itemKey;
  const failedRef = useRef(false);
  // A broken thumbnail must not block decrypting the file itself
  const thumbFailedRef = useRef(false);
  // A timeout is a slow download, not a broken one: it must not block a later retry.
  const primaryTimeoutRef = useRef(false);
  const thumbTimeoutRef = useRef(false);

  const setMediaSrc = useCallback((url: string | null) => setMediaSrc_(url), []);
  const setThumbnailSrc = useCallback((url: string | null) => setThumbnailSrc_(url), []);

  // What is shown must not be dropped to make room in the in-memory cache
  useEffect(() => (mediaSrc ? retainCachedBlobUrl(mediaSrc) : undefined), [mediaSrc]);
  useEffect(() => (thumbnailSrc ? retainCachedBlobUrl(thumbnailSrc) : undefined), [thumbnailSrc]);

  const media: MediaInfo | null = entryMedia(event);
  const type = event.content.type;
  const isImage = type === 'image';
  const isVideo = type === 'video';
  const fullMimeType = media?.mimetype ?? undefined;
  // A text file card reads its own first bytes (ranged) and fetches the whole file on demand
  const textCard =
    type === 'file' &&
    media !== null &&
    isTextCardFile(
      media.filename || 'file',
      fullMimeType,
      typeof media.size === 'number' && media.size >= 0 ? media.size : undefined
    );
  // Audio and other files download when they are played, previewed or saved, not on render.
  const onDemand = type === 'audio' || (type === 'file' && !textCard);
  const fullTarget = encryptedTarget(media?.source ?? null, fullMimeType);
  const mxcUrl = plainMediaUrl(media?.source);
  // An unencrypted file that is already in the cache is shown straight from loadPlainMedia,
  // without passing through mediaSrc, so it is held here.
  const plainShown = !mediaSrc && mxcUrl ? getCachedBlobUrl(mediaBlobCacheKey(mxcUrl)) : null;
  useEffect(() => (plainShown ? retainCachedBlobUrl(plainShown) : undefined), [plainShown]);
  const near = useNearViewport(targetRef, enabled && !textCard && !onDemand && media !== null);
  const onScreen = useOnScreenRef(targetRef, enabled && media !== null);
  // On screen first, then what is only near it; without a target the media is shown right away.
  // The queue asks again when it picks a load, so this follows the row as it scrolls.
  const loadPriority = useCallback(
    (): MediaPriority =>
      !targetRef || (onScreen.current ?? isInViewport(targetRef.current)) ? 'high' : 'low',
    [targetRef, onScreen]
  );

  const videoSize =
    isVideo && typeof media?.size === 'number' && media.size >= 0 ? media.size : undefined;
  const deferVideo = isVideo && (videoSize === undefined || videoSize >= MANUAL_VIDEO_MIN_BYTES);
  const videoCacheKey =
    deferVideo && !mediaSrc
      ? (fullTarget?.key ?? (mxcUrl ? mediaBlobCacheKey(mxcUrl) : null))
      : null;
  const videoCachedInMemory = videoCacheKey !== null && getCachedBlobUrl(videoCacheKey) !== null;
  // An encrypted video may still sit in the persistent cache: wait for that check before offering a click.
  const videoCacheMissed = !fullTarget || missedKey === fullTarget.key;
  // Desktop and supported browsers serve a large video by byte range, so it plays before all of
  // it is here. Streams open on play, not for every row: only a few are kept open at once.
  const canStream = isDesktop || canStreamWebMedia();
  const streamWanted =
    deferVideo && canStream && enabled && manualRequested && !mediaSrc && media?.source != null;
  const streamKey = streamWanted && media ? JSON.stringify(media.source) : null;
  // A streamed URL and a stream failure belong to the media source that produced them. Keying both
  // by source makes edited or replaced media drop the old stream, and gives the new source its own
  // attempt even when the previous one failed.
  const [stream, setStream] = useState<{ key: string; url: string } | null>(null);
  const [streamFailedKey, setStreamFailedKey] = useState<string | null>(null);
  const streaming = streamKey !== null && streamFailedKey !== streamKey;
  const streamUrl = stream !== null && stream.key === streamKey ? stream.url : null;
  const streamSourceRef = useRef<MediaSource | null>(media?.source ?? null);
  streamSourceRef.current = media?.source ?? null;
  // The stream this component opened, so cleanup closes only what it opened on this path
  const openedStreamRef = useRef<{ key: string; close: () => void } | null>(null);

  useEffect(() => {
    if (!streaming || streamUrl || streamKey === null) return;
    let cancelled = false;
    const source = streamSourceRef.current;
    if (!source) return;
    const open = isDesktop
      ? (() => {
          const shell = client as unknown as { ready: Promise<number> };
          return openMediaStream(shell, source, fullMimeType, videoSize).then((url) => ({
            url,
            close: () => void closeMediaStream(shell, source).catch(() => {}),
          }));
        })()
      : openWebMediaStream(
          client as unknown as MediaRequestClient,
          source,
          fullMimeType,
          videoSize
        ).then((url) => (url ? { url, close: () => closeWebMediaStream(url) } : null));
    open.then(
      (opened) => {
        if (!opened) {
          if (!cancelled) setStreamFailedKey(streamKey);
          return;
        }
        if (cancelled) {
          // The effect went away while the stream was still opening: release it right away
          opened.close();
          return;
        }
        openedStreamRef.current = { key: streamKey, close: opened.close };
        setStream({ key: streamKey, url: opened.url });
      },
      () => {
        if (!cancelled) setStreamFailedKey(streamKey);
      }
    );
    return () => {
      cancelled = true;
    };
  }, [client, streaming, streamKey, streamUrl, fullMimeType, videoSize]);

  // Close the stream when its source changes or the message unmounts, not when the URL arrives
  useEffect(() => {
    if (streamKey === null) return;
    return () => {
      const opened = openedStreamRef.current;
      if (opened?.key !== streamKey) return;
      openedStreamRef.current = null;
      // Its URL is gone with it: playing again opens a new one
      setStream((current) => (current?.key === streamKey ? null : current));
      opened.close();
    };
  }, [streamKey]);

  const onMediaError = useCallback(() => {
    // An element with no source of its own (a poster-only placeholder, or the render between two
    // sources) reports an error too; that is not the stream failing, and treating it as one leaves
    // the message without a player until it is reopened.
    if (!streaming || !streamUrl) return;
    // One more try from the shell: it breaks off when the message gave a wrong size, and then
    // serves what it has without one. The whole-file download would refuse the larger file.
    if (streamKey !== null && !streamUrl.endsWith(STREAM_RETRY)) {
      setStream({ key: streamKey, url: streamUrl + STREAM_RETRY });
    } else {
      setStreamFailedKey(streamKey);
    }
  }, [streaming, streamKey, streamUrl]);

  const videoNeedsClick =
    enabled && !streaming && !mediaSrc && videoCacheKey !== null && !videoCachedInMemory;

  const thumbSource = isImage || isVideo ? (media?.thumbnailSource ?? null) : null;
  const thumbTarget = encryptedTarget(thumbSource, fullMimeType);
  const thumbUrl = plainMediaUrl(thumbSource);

  const primaryTarget: MediaTarget | null =
    isImage && thumbTarget
      ? thumbTarget
      : previewOnly && !isImage && type !== 'sticker'
        ? null
        : fullTarget;
  const primaryCacheKey = primaryTarget?.key ?? null;
  const posterTarget: MediaTarget | null = isVideo ? thumbTarget : null;
  const posterCacheKey = posterTarget?.key ?? null;

  const primaryRef = useRef(primaryTarget);
  primaryRef.current = primaryTarget;
  const posterRef = useRef(posterTarget);
  posterRef.current = posterTarget;

  useEffect(() => {
    if (!enabled || textCard || streaming) return;
    const target = primaryRef.current;
    if (onDemand) {
      // Only a copy that is already in memory (such as the user's own upload) shows right away.
      const key = target?.key ?? (mxcUrl ? mediaBlobCacheKey(mxcUrl) : null);
      const cached = key ? getCachedBlobUrl(key) : null;
      if (cached) setMediaSrc(cached);
      return;
    }
    if (!near) return;
    if (!target) {
      if (isImage && thumbUrl) {
        const plain = new AbortController();
        const cached = getMediaBlobUrl(thumbUrl, client, setMediaSrc, loadPriority, plain.signal);
        if (cached) setMediaSrc(cached);
        return () => plain.abort();
      }
      return;
    }
    // Large videos wait for a click (or the cache check below) instead of downloading on render.
    if (deferVideo) return;
    if (mediaSrc) return;
    if (failedRef.current) return;

    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setIsDecrypting(true);
        setFailure(null);
        primaryTimeoutRef.current = false;
        const url = await resolveEncrypted(client, target, {
          priority: loadPriority,
          signal: controller.signal,
        });
        if (cancelled) return;
        primaryTimeoutRef.current = false;
        setMediaSrc(url);
      } catch (err) {
        if (cancelled || isMediaLoadAborted(err)) return;
        if (isMediaDownloadTimeout(err)) primaryTimeoutRef.current = true;
        else failedRef.current = true;
        const kind = isDecryptError(err) ? 'decrypt' : 'load';
        setFailure(kind);
        // A failed download says so inline with a retry; a broken file is worth a toast.
        if (showErrors && kind === 'decrypt') {
          toast.error(t('timeline.decryptFailed', { error: getErrorMessage(err) }));
        }
      } finally {
        if (!cancelled) setIsDecrypting(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    eventId,
    client,
    enabled,
    textCard,
    onDemand,
    mxcUrl,
    streaming,
    near,
    loadPriority,
    primaryCacheKey,
    isImage,
    deferVideo,
    thumbUrl,
    mediaSrc,
    setMediaSrc,
    toast,
    t,
    showErrors,
    reconnectTick,
  ]);

  const fullTargetRef = useRef(fullTarget);
  fullTargetRef.current = fullTarget;
  const fullTargetKey = fullTarget?.key ?? null;

  // A deferred encrypted video that is already in the persistent cache needs no click.
  useEffect(() => {
    if (!enabled || !near || streaming || !deferVideo || !fullTargetKey || mediaSrc) return;
    let cancelled = false;
    resolveCached(fullTargetKey)
      .then((url) => {
        if (cancelled) return;
        if (url) setMediaSrc(url);
        else setMissedKey(fullTargetKey);
      })
      .catch(() => {
        if (!cancelled) setMissedKey(fullTargetKey);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, near, streaming, deferVideo, fullTargetKey, mediaSrc, setMediaSrc]);

  // The click-to-download of a deferred video; cancelling or leaving drops the result.
  useEffect(() => {
    if (!enabled || streaming || !deferVideo || !manualRequested || mediaSrc) return;
    let cancelled = false;
    const controller = new AbortController();
    const options: ProgressOptions = {
      sizeHint: videoSize,
      onProgress: (progress) => {
        if (!cancelled) setVideoProgress(progress);
      },
      signal: controller.signal,
    };
    setVideoProgress(null);
    (async () => {
      try {
        let url: string | null = null;
        const target = fullTargetRef.current;
        if (target) {
          url = await resolveEncryptedWithProgress(client, target, options);
        } else if (mxcUrl) {
          url = await resolvePlainWithProgress(client, mxcUrl, fullMimeType, options);
        }
        if (cancelled) return;
        if (url) setMediaSrc(url);
        else setManualRequested(false);
      } catch (err) {
        if (cancelled || isCancelled(err)) return;
        // Back to the play button so a click retries; failedRef stays untouched so it cannot block that.
        setManualRequested(false);
        toast.error(t('timeline.video.downloadFailed', { error: getErrorMessage(err) }));
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    enabled,
    streaming,
    deferVideo,
    manualRequested,
    mediaSrc,
    client,
    mxcUrl,
    videoSize,
    fullMimeType,
    setMediaSrc,
    toast,
    t,
  ]);

  useEffect(() => {
    if (!enabled) return;
    if (!isVideo) {
      setThumbnailSrc(null);
      return;
    }
    if (!near) return;
    const target = posterRef.current;
    if (!target) {
      if (thumbUrl) {
        const plain = new AbortController();
        const cached = getMediaBlobUrl(
          thumbUrl,
          client,
          setThumbnailSrc,
          loadPriority,
          plain.signal
        );
        if (cached) setThumbnailSrc(cached);
        return () => plain.abort();
      }
      return;
    }
    if (thumbnailSrc) return;
    if (thumbFailedRef.current) return;

    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      try {
        setIsDecrypting(true);
        setFailure(null);
        thumbTimeoutRef.current = false;
        const url = await resolveEncrypted(client, target, {
          priority: loadPriority,
          signal: controller.signal,
        });
        if (cancelled) return;
        thumbTimeoutRef.current = false;
        setThumbnailSrc(url);
      } catch (err) {
        if (cancelled || isMediaLoadAborted(err)) return;
        if (isMediaDownloadTimeout(err)) thumbTimeoutRef.current = true;
        else thumbFailedRef.current = true;
        const kind = isDecryptError(err) ? 'decrypt' : 'load';
        setFailure(kind);
        if (showErrors && kind === 'decrypt') {
          toast.error(t('timeline.decryptFailed', { error: getErrorMessage(err) }));
        }
      } finally {
        if (!cancelled) setIsDecrypting(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    eventId,
    client,
    enabled,
    isVideo,
    near,
    loadPriority,
    posterCacheKey,
    thumbUrl,
    thumbnailSrc,
    setThumbnailSrc,
    toast,
    t,
    showErrors,
    reconnectTick,
  ]);

  useEffect(() => {
    if (syncState !== 'running') return;
    if (
      !failedRef.current &&
      !thumbFailedRef.current &&
      !primaryTimeoutRef.current &&
      !thumbTimeoutRef.current
    )
      return;
    failedRef.current = false;
    thumbFailedRef.current = false;
    primaryTimeoutRef.current = false;
    thumbTimeoutRef.current = false;
    setFailure(null);
    setReconnectTick((n) => n + 1);
  }, [syncState]);

  const retry = useCallback(() => {
    failedRef.current = false;
    thumbFailedRef.current = false;
    primaryTimeoutRef.current = false;
    thumbTimeoutRef.current = false;
    setFailure(null);
    setReconnectTick((n) => n + 1);
  }, []);

  // Full-resolution file on demand (lightbox / download), for encrypted and
  // unencrypted media alike.
  const fullRef = useRef(fullTarget);
  fullRef.current = fullTarget;
  const fullCacheKey = fullTarget?.key ?? null;
  const requestFullRes = useCallback(
    async (force = false): Promise<string | null> => {
      const target = fullRef.current;
      if (target && fullCacheKey) {
        if (force) deleteCachedBlobUrl(fullCacheKey);
        try {
          return await resolveEncrypted(client, target, { priority: 'high' });
        } catch {
          return null;
        }
      }

      if (mxcUrl) {
        if (force) deleteCachedBlobUrl(mediaBlobCacheKey(mxcUrl));
        try {
          return await fetchMediaBlobUrl(mxcUrl, client, 1);
        } catch {
          return null;
        }
      }
      return null;
    },
    [client, fullCacheKey, mxcUrl]
  );

  const mediaRef = useRef(media);
  mediaRef.current = media;
  const openAudioStream = useCallback(async (): Promise<AudioStream | null> => {
    const audio = mediaRef.current;
    if ((!isDesktop && !canStreamWebMedia()) || !audio?.source) return null;
    const { source } = audio;
    const size = typeof audio.size === 'number' && audio.size >= 0 ? audio.size : undefined;
    if (size !== undefined && size < STREAM_AUDIO_MIN_BYTES) return null;
    const cached = fullCacheKey
      ? await resolveCached(fullCacheKey)
      : mxcUrl && getCachedBlobUrl(mediaBlobCacheKey(mxcUrl));
    if (cached) return null;
    if (isDesktop) {
      const shell = client as unknown as { ready: Promise<number> };
      const url = await openMediaStream(shell, source, audio.mimetype, size);
      return {
        url,
        retryUrl: url + STREAM_RETRY,
        close: () => void closeMediaStream(shell, source).catch(() => {}),
      };
    }
    const url = await openWebMediaStream(
      client as unknown as MediaRequestClient,
      source,
      audio.mimetype,
      size
    );
    if (!url) return null;
    return {
      url,
      retryUrl: url + STREAM_RETRY,
      close: () => closeWebMediaStream(url),
    };
  }, [client, fullCacheKey, mxcUrl]);

  // Cache entries are managed by mediaCache.ts: the in-memory blob URL cache
  // is an LRU (2000 entries) and the persistent decrypted-media store is
  // capped by size/count with LRU eviction and wiped on logout. We do NOT
  // remove the cache entry on unmount, doing so would destroy the pre-cached
  // blob URL for the sender's own media when the local echo is replaced by
  // the confirmed remote echo.

  // loadPlainMedia runs while rendering, so its loads share one signal that aborts on unmount.
  const plainLoadRef = useRef<AbortController | null>(null);
  const plainDroppedRef = useRef(false);
  const [plainLoadRun, setPlainLoadRun] = useState(0);
  useEffect(() => {
    // Mounted again with the same state (StrictMode): what the first render asked for was
    // dropped, so render once more to ask again.
    if (plainDroppedRef.current) {
      plainDroppedRef.current = false;
      setPlainLoadRun((n) => n + 1);
    }
    return () => {
      if (!plainLoadRef.current) return;
      plainLoadRef.current.abort();
      plainLoadRef.current = null;
      plainDroppedRef.current = true;
    };
  }, []);

  const loadPlainMedia = useCallback(
    (url: string): string | null => {
      const cached = getCachedBlobUrl(mediaBlobCacheKey(url));
      if (cached || !near) return cached;
      plainLoadRef.current ??= new AbortController();
      return getMediaBlobUrl(url, client, setMediaSrc, loadPriority, plainLoadRef.current.signal);
    },
    // plainLoadRun gives a new function after a remount, so memoised children ask again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, near, setMediaSrc, loadPriority, plainLoadRun]
  );

  const startVideo = useCallback(() => setManualRequested(true), []);
  const cancelVideo = useCallback(() => setManualRequested(false), []);
  const videoLoad: ManualVideoLoad | null = isVideo
    ? {
        needsClick: videoNeedsClick,
        checking: videoNeedsClick && !videoCacheMissed,
        loading: manualRequested,
        progress: manualRequested ? videoProgress : null,
        autoPlay: manualRequested,
        streaming,
        start: startVideo,
        cancel: cancelVideo,
      }
    : null;

  return {
    mediaSrc: streaming ? streamUrl : mediaSrc,
    thumbnailSrc,
    isDecrypting,
    failure,
    retry,
    setMediaSrc,
    loadPlainMedia,
    videoLoad,
    requestFullRes,
    openAudioStream,
    onMediaError,
  };
}
