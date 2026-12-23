import type { UploadedFile } from '@mudrix/core';
import type { ReplyTarget, TextMessage } from './sendMessageContent';

/** More than this is sent as several galleries: the whole list has to fit in one event */
export const MAX_GALLERY_ITEMS = 10;

/** A gallery message on its way: it is sent once every file of it is uploaded. */
export interface GalleryBatch {
  size: number;
  files: UploadedFile[];
  attachmentIds: string[];
  caption?: TextMessage;
  replyTo: ReplyTarget | null;
  failed: boolean;
}

/** Whether a file can be drawn in a gallery: a picture or a video, but not an SVG. */
export function isGalleryMedia(file: Pick<File, 'type'>): boolean {
  if (file.type === 'image/svg+xml') return false;
  return file.type.startsWith('image/') || file.type.startsWith('video/');
}

/** Splits attachments into galleries of two or more, and what has to be sent on its own. */
export function splitGalleries<T extends { file: Pick<File, 'type'> }>(
  attachments: readonly T[]
): { galleries: T[][]; singles: T[] } {
  const media = attachments.filter((a) => isGalleryMedia(a.file));
  const rest = attachments.filter((a) => !isGalleryMedia(a.file));
  const galleries: T[][] = [];
  for (let i = 0; i < media.length; i += MAX_GALLERY_ITEMS) {
    galleries.push(media.slice(i, i + MAX_GALLERY_ITEMS));
  }
  // One left over is an ordinary picture, not a gallery
  const single = galleries.at(-1)?.length === 1 ? (galleries.pop() ?? []) : [];
  return { galleries, singles: [...single, ...rest] };
}
