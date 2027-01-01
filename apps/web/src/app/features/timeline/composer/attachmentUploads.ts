import { useSyncExternalStore } from 'react';
import type { JsonValue, RoomTimeline, UploadedThumbnail } from '@mudrix/core';
import { getMediaDetails, type MediaDetails } from '../encryptedMedia';
import { cacheOwnUpload } from '../message/mediaCache';

export type AttachmentUploadStatus = 'uploading' | 'done' | 'error';

export interface AttachmentUploadState {
  status: AttachmentUploadStatus;
  progress: number;
}

/** A file uploaded while composing, ready to send with `sendUploaded` */
export interface PreparedAttachment extends Omit<MediaDetails, 'thumbnail'> {
  source: JsonValue;
  size: number;
  thumbnail: UploadedThumbnail | null;
}

interface UploadEntry extends AttachmentUploadState {
  promise: Promise<PreparedAttachment>;
  controller: AbortController;
}

const entries = new Map<string, UploadEntry>();
const listeners = new Map<string, Set<() => void>>();

function notify(id: string): void {
  listeners.get(id)?.forEach((listener) => listener());
}

export function subscribeAttachmentUpload(id: string, listener: () => void): () => void {
  let set = listeners.get(id);
  if (!set) {
    set = new Set();
    listeners.set(id, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(id);
  };
}

export function getAttachmentUpload(id: string): AttachmentUploadState | undefined {
  return entries.get(id);
}

async function imageDimensions(file: File): Promise<{ width: number; height: number } | null> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') return null;
  try {
    if (typeof createImageBitmap !== 'function') return null;
    const bitmap = await createImageBitmap(file);
    const dims = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    if (dims.width > 0 && dims.height > 0) return dims;
  } catch {
    // Not every image format decodes via createImageBitmap
  }
  return null;
}

function readFile(file: File, signal: AbortSignal) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.onabort = () => reject(new DOMException('Upload cancelled', 'AbortError'));
    signal.addEventListener('abort', () => reader.abort());
    reader.readAsArrayBuffer(file);
  });
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Upload cancelled', 'AbortError');
}

function makeCancelToken(id: string): string {
  const suffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${id}:${suffix}`;
}

async function prepareAttachment(
  id: string,
  file: File,
  getTimeline: () => Promise<RoomTimeline>,
  onProgress: (fraction: number) => void,
  signal: AbortSignal
): Promise<PreparedAttachment> {
  const mimetype = file.type || 'application/octet-stream';
  const mainToken = makeCancelToken(`${id}:file`);
  const thumbToken = makeCancelToken(`${id}:thumb`);
  const activeTokens = new Set<string>();
  const abortUpload = () => {
    if (activeTokens.size === 0) return;
    const tokens = [...activeTokens];
    void getTimeline()
      .then((timeline) => Promise.all(tokens.map((token) => timeline.cancelUpload(token))))
      .catch(() => {});
  };
  signal.addEventListener('abort', abortUpload, { once: true });
  try {
    // The file starts uploading at once: making a video's thumbnail can take a while, and that
    // uploads beside it.
    const uploadOriginal = async () => {
      const [bytes, timeline] = await Promise.all([readFile(file, signal), getTimeline()]);
      throwIfAborted(signal);
      activeTokens.add(mainToken);
      try {
        return await timeline.uploadFile(bytes, mimetype, mainToken, (p) => {
          if (p.total > 0) onProgress(p.current / p.total);
        });
      } finally {
        activeTokens.delete(mainToken);
      }
    };
    const describe = async () => {
      const [details, timeline] = await Promise.all([getMediaDetails(file), getTimeline()]);
      throwIfAborted(signal);
      const thumb = details.thumbnail;
      if (!thumb) return { details, thumb, thumbnailSource: null };
      activeTokens.add(thumbToken);
      try {
        const thumbnailSource = await timeline.uploadFile(
          thumb.data,
          thumb.mimetype,
          thumbToken,
          () => {}
        );
        return { details, thumb, thumbnailSource };
      } finally {
        activeTokens.delete(thumbToken);
      }
    };
    const [source, dims, { details, thumb, thumbnailSource }] = await Promise.all([
      uploadOriginal(),
      imageDimensions(file),
      describe(),
    ]);
    throwIfAborted(signal);
    cacheOwnUpload(source, file, mimetype);
    let thumbnail: UploadedThumbnail | null = null;
    if (thumb && thumbnailSource) {
      thumbnail = {
        source: thumbnailSource,
        mimetype: thumb.mimetype,
        width: thumb.width,
        height: thumb.height,
        size: thumb.data.byteLength,
      };
      cacheOwnUpload(
        thumbnailSource,
        new Blob([new Uint8Array(thumb.data)], { type: thumb.mimetype }),
        thumb.mimetype
      );
    }
    return {
      ...details,
      ...(dims ?? {}),
      source,
      size: file.size,
      thumbnail,
    };
  } finally {
    signal.removeEventListener('abort', abortUpload);
  }
}

export function startAttachmentUpload(
  id: string,
  file: File,
  getTimeline: () => Promise<RoomTimeline>
): Promise<PreparedAttachment> {
  const existing = entries.get(id);
  if (existing && existing.status !== 'error') return existing.promise;

  const controller = new AbortController();
  const entry: UploadEntry = {
    status: 'uploading',
    progress: 0,
    controller,
    promise: Promise.resolve() as unknown as Promise<PreparedAttachment>,
  };
  entry.promise = prepareAttachment(
    id,
    file,
    getTimeline,
    (progress) => {
      const current = entries.get(id);
      if (!current || current.controller !== controller) return;
      entries.set(id, { ...current, progress });
      notify(id);
    },
    controller.signal
  ).then(
    (result) => {
      const current = entries.get(id);
      if (current?.controller === controller) {
        entries.set(id, { ...current, status: 'done', progress: 1 });
        notify(id);
      }
      return result;
    },
    (err: unknown) => {
      const current = entries.get(id);
      if (current?.controller === controller && !controller.signal.aborted) {
        entries.set(id, { ...current, status: 'error' });
        notify(id);
      }
      throw err;
    }
  );
  entry.promise.catch(() => {});
  entries.set(id, entry);
  notify(id);
  return entry.promise;
}

export function cancelAttachmentUpload(id: string): void {
  entries.get(id)?.controller.abort();
  entries.delete(id);
  notify(id);
}

export function forgetAttachmentUpload(id: string): void {
  entries.delete(id);
}

export function useAttachmentUpload(id: string): AttachmentUploadState | undefined {
  return useSyncExternalStore(
    (listener) => subscribeAttachmentUpload(id, listener),
    () => entries.get(id)
  );
}
