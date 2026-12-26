import type { MediaSource, MudrixClient } from '@mudrix/core';
import { videoFrame } from '@/bridge/desktop';
import {
  captureMediaCacheScope,
  getCachedBlobUrl,
  getCachedMedia,
  isMediaCacheScopeCurrent,
  setCachedBlobUrl,
  setCachedMedia,
} from './mediaCache';
import { queueMediaLoad, type MediaLoadOptions } from './mediaQueue';

const POSTER_TYPE = 'image/jpeg';

/**
 * A picture of a video that was sent without one, for the Linux app: elsewhere a small video
 * shows its own first frame.
 */
export function loadVideoPoster(
  client: MudrixClient,
  source: MediaSource,
  sourceKey: string,
  options: MediaLoadOptions
): Promise<string> {
  const key = `poster:${sourceKey}`;
  const scope = captureMediaCacheScope();
  const show = (data: ArrayBuffer) => {
    if (!isMediaCacheScopeCurrent(scope)) throw new Error('Media cache session changed');
    const url = URL.createObjectURL(new Blob([data], { type: POSTER_TYPE }));
    setCachedBlobUrl(key, url, POSTER_TYPE, data.byteLength);
    return url;
  };
  return queueMediaLoad(
    `${scope.userId ?? ''}\0${scope.generation}\0${key}`,
    async () => {
      const known = getCachedBlobUrl(key);
      if (known) return known;
      const stored = await getCachedMedia(key, scope);
      if (stored) return show(stored.data);
      const frame = await videoFrame({
        client: client as unknown as { ready: Promise<number> },
        source,
      });
      const data = await frame.arrayBuffer();
      const url = show(data);
      void setCachedMedia(key, data, POSTER_TYPE, scope);
      return url;
    },
    options
  );
}
