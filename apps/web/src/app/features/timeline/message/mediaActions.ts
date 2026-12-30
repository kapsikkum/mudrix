import {
  MudrixClient,
  type DownloadProgress,
  type MediaInfo,
  type MediaSource,
} from '@mudrix/core';
import { saveBlob } from '@/util/download';
import { toPng } from '@/util/pngBlob';
import { downloadMedia, watchDownload } from './mediaDownload';

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/webm': 'webm',
  'audio/wav': 'wav',
};

async function mediaMime(media: MediaInfo, head: () => Promise<Uint8Array>): Promise<string> {
  const type =
    media.mimetype ||
    (await head()
      .then((bytes) => MudrixClient.sniffMimeType(bytes))
      .catch(() => null)) ||
    '';
  return type.split(';')[0].trim().toLowerCase();
}

/** The full file (decrypted by the core when encrypted) and its type. */
async function fetchMedia(
  client: MudrixClient,
  media: MediaInfo
): Promise<{ bytes: Uint8Array; mime: string }> {
  const bytes = await client.media(media.source as MediaSource);
  return { bytes, mime: await mediaMime(media, async () => bytes.subarray(0, 32)) };
}

const hasExtension = (name: string) => /\.[a-z0-9]{1,5}$/i.test(name);

/** The name to save a message's file under: its own name, with an extension added when missing. */
export function mediaFileName(media: MediaInfo, mime: string): string {
  const base = (media.filename || '').replace(/[\\/]/g, '_').trim() || 'file';
  if (hasExtension(base)) return base;
  const ext = EXTENSIONS[mime];
  return ext ? `${base}.${ext}` : base;
}

export interface SaveMediaOptions {
  /** Saves under this name instead of the message's own */
  name?: string;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}

/**
 * Saves a message's file. The desktop shell writes it to the Downloads folder and the saved path
 * comes back; elsewhere it is a normal download and `path` is null.
 */
export async function saveMedia(
  client: MudrixClient,
  media: MediaInfo,
  { name: givenName, signal, onProgress }: SaveMediaOptions = {}
): Promise<{ name: string; path: string | null }> {
  const source = media.source as MediaSource;
  const options = { sizeHint: media.size, signal, onProgress };
  const saveToDisk = window.desktopAPI?.saveMedia;
  if (saveToDisk) {
    const mime =
      givenName || hasExtension(media.filename ?? '')
        ? ''
        : await mediaMime(media, () => client.mediaHead(source, 32));
    const name = givenName ?? mediaFileName(media, mime);
    const path = await watchDownload(client, options, (token, report) =>
      saveToDisk(client, source, name, media.size ?? null, token, report)
    );
    return { name, path };
  }
  const bytes = await downloadMedia(client, source, options);
  const name =
    givenName ?? mediaFileName(media, await mediaMime(media, async () => bytes.subarray(0, 32)));
  signal?.throwIfAborted();
  const path = await saveBlob(
    new Blob([bytes as BlobPart], { type: 'application/octet-stream' }),
    name
  );
  return { name, path };
}

/** Copies a message's picture to the clipboard as a PNG. */
export async function copyMediaImage(client: MudrixClient, media: MediaInfo): Promise<void> {
  // The clipboard write has to start inside the click, so it is handed the pending image.
  const png = fetchMedia(client, media).then(({ bytes, mime }) =>
    toPng(new Blob([bytes as BlobPart], { type: mime }))
  );
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
}
