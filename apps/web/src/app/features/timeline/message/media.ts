import type { MediaInfo, MudrixClient } from '@mudrix/core';
import { fetchMediaBlobUrl } from '@/app/components/Avatar';
import { captureMediaCacheScope, getCachedBlobUrl, onMediaCacheCleared } from './mediaCache';
import { clearMediaQueue, queueMediaLoad, type MediaPriority } from './mediaQueue';

let queueClearRegistered = false;

/** Drops queued media loads whenever the media cache is cleared (sign-out, account switch). */
export function registerMediaQueueClear(): void {
  if (queueClearRegistered) return;
  queueClearRegistered = true;
  onMediaCacheCleared(clearMediaQueue);
}

/**
 * The cached blob URL of unencrypted timeline media, or null while it loads through the media
 * queue; `setState` gets the URL once it is there. A load whose `signal` aborted while it was
 * still queued is dropped.
 */
export function getMediaBlobUrl(
  mxcUrl: string,
  client: MudrixClient,
  setState: (url: string) => void,
  priority: MediaPriority | (() => MediaPriority) = 'low',
  signal?: AbortSignal
): string | null {
  if (!mxcUrl) return null;

  const cacheKey = `mxc:${mxcUrl}`;
  const cached = getCachedBlobUrl(cacheKey);
  if (cached) return cached;

  registerMediaQueueClear();
  const scope = captureMediaCacheScope();
  const flightKey = `plain\0${scope.userId ?? ''}\0${scope.generation}\0${mxcUrl}`;
  queueMediaLoad(flightKey, () => fetchMediaBlobUrl(mxcUrl, client, 1), {
    priority,
    signal,
  }).then(
    (url) => {
      if (url) setState(url);
    },
    () => {}
  );
  return null;
}

export function plainMediaUrl(source: MediaInfo['source'] | null | undefined): string | null {
  return source && 'url' in source && typeof source.url === 'string' ? source.url : null;
}

export interface GifSourceRef {
  /** The mxc URL of the GIF on the homeserver */
  url: string;
  /** The encrypted file descriptor, when the media is encrypted */
  file?: unknown;
}

/**
 * What the favourite star needs to save a GIF: its mxc URL, and for encrypted media the file
 * descriptor, because the URL alone cannot be decrypted later.
 */
export function gifSourceRef(source: MediaInfo['source'] | null | undefined): GifSourceRef | null {
  if (!source || typeof source !== 'object') return null;
  const record = source as Record<string, unknown>;
  if (typeof record.url === 'string') return { url: record.url };
  const file = record.file;
  if (file && typeof file === 'object') {
    const url = (file as Record<string, unknown>).url;
    if (typeof url === 'string') return { url, file };
  }
  return null;
}

export function getMediaAnimates(media: MediaInfo | null | undefined): boolean {
  return media?.isAnimated ?? false;
}
