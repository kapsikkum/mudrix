import { GALLERY_CONTENT_KEY, type GalleryTag } from '../message/gallery';
import { splitGalleries } from './galleryBatch';
import type { ReplyTarget, TextMessage } from './sendMessageContent';

export interface PartFile {
  id: string;
  file: File;
  caption: string;
}

/** The messages one press of Send turns into, in the order they go out */
export type OutgoingPart =
  | { type: 'text'; text: TextMessage; replyTo: ReplyTarget | null }
  | {
      type: 'file';
      fileId: string;
      /** The file's own caption, or the text it was sent with */
      caption: string;
      text: TextMessage | null;
      extraContent: { [GALLERY_CONTENT_KEY]: GalleryTag } | null;
      replyTo: ReplyTarget | null;
    }
  | {
      type: 'gallery';
      fileIds: string[];
      text: TextMessage | null;
      replyTo: ReplyTarget | null;
    };

/** Still pictures (and GIFs) that can be shown together as one gallery. */
function isGalleryImage(file: File): boolean {
  return file.type.startsWith('image/') && file.type !== 'image/svg+xml';
}

export function planParts(
  files: readonly PartFile[],
  text: TextMessage | null,
  replyTo: ReplyTarget | null,
  asGallery: boolean
): OutgoingPart[] {
  const { galleries, singles } = asGallery
    ? splitGalleries(files)
    : { galleries: [], singles: [...files] };

  if (galleries.length > 0) {
    return [
      ...galleries.map((gallery, i) => ({
        type: 'gallery' as const,
        fileIds: gallery.map((f) => f.id),
        text: i === 0 ? text : null,
        replyTo: i === 0 ? replyTo : null,
      })),
      ...singles.map((f) => ({
        type: 'file' as const,
        fileId: f.id,
        caption: f.caption.trim(),
        text: null,
        extraContent: null,
        replyTo: null,
      })),
    ];
  }

  // Two or more pictures sent together are tagged so every client of ours shows them as one set
  const count = files.filter((f) => isGalleryImage(f.file)).length;
  const setId = count >= 2 ? crypto.randomUUID() : null;
  let index = 0;
  // The text is the caption of a file sent alone; otherwise it goes ahead of the files
  const asCaption = text !== null && files.length === 1 && !files[0].caption.trim();
  const ahead = text !== null && !asCaption;
  const parts: OutgoingPart[] = files.map((f, i) => ({
    type: 'file',
    fileId: f.id,
    caption: asCaption ? text.body : f.caption.trim(),
    text: asCaption ? text : null,
    extraContent:
      setId && isGalleryImage(f.file)
        ? { [GALLERY_CONTENT_KEY]: { id: setId, index: index++, count } }
        : null,
    replyTo: i === 0 && !ahead ? replyTo : null,
  }));
  return ahead ? [{ type: 'text', text, replyTo }, ...parts] : parts;
}
