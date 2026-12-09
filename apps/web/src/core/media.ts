import { useEffect, useState } from 'react';
import { MudrixClient, type MediaSource } from '@mudrix/core';
import { saveBlob } from '@/util/download';
import { getSafeMimeType } from '@/util/safeMimeType';

const MAX_CACHE_ENTRIES = 200;

/** Settled blob URLs, least recently used first. In-flight loads live apart so eviction never
 * revokes a URL a caller is about to receive. */
const urls = new Map<string, string>();
const inFlight = new Map<string, Promise<string | null>>();

function remember(key: string, url: string): void {
  urls.delete(key);
  urls.set(key, url);
  while (urls.size > MAX_CACHE_ENTRIES) {
    const oldest = urls.keys().next().value;
    if (oldest === undefined) break;
    const evicted = urls.get(oldest);
    if (evicted) URL.revokeObjectURL(evicted);
    urls.delete(oldest);
  }
}

/** Drops every cached blob URL; called when the session ends so the next account starts clean. */
export function clearCoreMediaCache(): void {
  inFlight.clear();
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
}

function load(key: string, fetchBytes: () => Promise<Uint8Array>, mimetype?: string | null) {
  const cached = urls.get(key);
  if (cached) {
    urls.delete(key);
    urls.set(key, cached);
    return Promise.resolve(cached);
  }
  const pending = inFlight.get(key);
  if (pending) return pending;

  const request = (async () => {
    try {
      const bytes = await fetchBytes();
      const type =
        mimetype ||
        (await MudrixClient.sniffMimeType(bytes.subarray(0, 32)).catch(() => null)) ||
        '';
      const url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: getSafeMimeType(type) })
      );
      remember(key, url);
      return url;
    } catch (error: unknown) {
      console.warn('[mudrix] media failed to load', error);
      return null;
    }
  })();
  inFlight.set(key, request);
  void request.then(() => {
    if (inFlight.get(key) === request) inFlight.delete(key);
  });
  return request;
}

function useBlobUrl(
  key: string | null,
  fetchBytes: () => Promise<Uint8Array>,
  mimetype?: string | null
) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!key) return;
    let cancelled = false;
    void load(key, fetchBytes, mimetype).then((value) => !cancelled && setUrl(value));
    return () => {
      cancelled = true;
    };
    // fetchBytes is derived from the key
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, mimetype]);
  return url;
}

/** A blob URL for message media, decrypted by the core; with a size, a thumbnail */
export function useMediaUrl(
  client: MudrixClient | null,
  source: MediaSource | null,
  options: { thumbnail?: number; mimetype?: string | null; enabled?: boolean } = {}
) {
  const { thumbnail, mimetype, enabled = true } = options;
  const key =
    client && source && enabled
      ? `${client.userId() ?? ''}:${JSON.stringify(source)}@${thumbnail ?? 'full'}`
      : null;
  return useBlobUrl(
    key,
    () =>
      client!.media(
        source!,
        thumbnail ? thumbnail * 2 : undefined,
        thumbnail ? thumbnail * 2 : undefined
      ),
    mimetype
  );
}

/** Saves a media file to disk */
export async function downloadMedia(
  client: MudrixClient,
  source: MediaSource,
  filename: string,
  mimetype?: string | null
) {
  const url = await load(
    `${client.userId() ?? ''}:${JSON.stringify(source)}@full`,
    () => client.media(source),
    mimetype
  );
  if (!url) return;
  await saveBlob(await (await fetch(url)).blob(), filename);
}
