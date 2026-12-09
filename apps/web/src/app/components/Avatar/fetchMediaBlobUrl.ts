import { MudrixClient } from '@mudrix/core';
import {
  captureMediaCacheScope,
  getCachedBlobUrl,
  isMediaCacheScopeCurrent,
  onMediaCacheCleared,
  setCachedBlobUrl,
  type MediaCacheScope,
} from '@/app/features/timeline/message/mediaCache';
import { getSafeMimeType } from '@/util/safeMimeType';

function isMxcUrl(url: string): boolean {
  return url.startsWith('mxc://');
}

interface InFlightFetch {
  scope: MediaCacheScope;
  promise: Promise<string | null>;
}

const inFlightFetches = new Map<string, InFlightFetch>();
let inFlightClearRegistered = false;

function registerInFlightClear(): void {
  if (inFlightClearRegistered) return;
  inFlightClearRegistered = true;
  onMediaCacheCleared(() => inFlightFetches.clear());
}

export function mediaBlobCacheKey(
  mxcUrl: string,
  width?: number,
  height?: number,
  resizeMethod?: string
): string {
  if (!width && !height) return `mxc:${mxcUrl}`;
  return `mxc:${mxcUrl}:${width ?? ''}x${height ?? ''}:${resizeMethod ?? 'scale'}`;
}

export async function fetchMediaBlobUrl(
  mxcUrl: string,
  client: MudrixClient,
  retries = 2,
  width?: number,
  height?: number,
  resizeMethod?: string
): Promise<string | null> {
  if (!isMxcUrl(mxcUrl)) return null;
  registerInFlightClear();
  // Captured before any await: a completion from a previous account/session is discarded.
  const scope = captureMediaCacheScope();

  const cacheKey = mediaBlobCacheKey(mxcUrl, width, height, resizeMethod);
  const cached = getCachedBlobUrl(cacheKey);
  if (cached) return cached;

  if (cacheKey !== `mxc:${mxcUrl}`) {
    const fullSize = getCachedBlobUrl(`mxc:${mxcUrl}`);
    if (fullSize) return fullSize;
  }

  const pending = inFlightFetches.get(cacheKey);
  if (
    pending &&
    pending.scope.userId === scope.userId &&
    pending.scope.generation === scope.generation
  ) {
    return pending.promise;
  }

  const fetchPromise = (async (): Promise<string | null> => {
    for (let i = 0; i <= retries; i++) {
      if (!isMediaCacheScopeCurrent(scope)) return null;
      try {
        const bytes =
          width || height
            ? await client.thumbnail(
                mxcUrl,
                width ?? height ?? 0,
                height ?? width ?? 0,
                resizeMethod === 'crop'
              )
            : await client.media({ url: mxcUrl });
        if (!isMediaCacheScopeCurrent(scope)) return null;
        const type = await MudrixClient.sniffMimeType(bytes.subarray(0, 32)).catch(() => null);
        if (!isMediaCacheScopeCurrent(scope)) return null;
        // Never trust the content type: an SVG/HTML blob opened in a tab would run as the app
        const blob = new Blob([bytes as BlobPart], { type: getSafeMimeType(type ?? '') });
        const blobUrl = URL.createObjectURL(blob);
        setCachedBlobUrl(cacheKey, blobUrl, blob.type);
        return blobUrl;
      } catch {
        if (!isMediaCacheScopeCurrent(scope)) return null;
        if (i < retries) await new Promise((r) => setTimeout(r, 500 * (i + 1)));
      }
    }
    return null;
  })();

  const entry: InFlightFetch = { scope, promise: fetchPromise };
  inFlightFetches.set(cacheKey, entry);
  try {
    return await fetchPromise;
  } finally {
    if (inFlightFetches.get(cacheKey) === entry) inFlightFetches.delete(cacheKey);
  }
}
