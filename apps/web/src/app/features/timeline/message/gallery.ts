import { mudrixKey } from '@/util/namespace';

/**
 * Content key Mudrix puts on each image of a multi-image send so the timeline can show them as one
 * gallery (the core groups them by it). Other clients ignore it and show the images one by one.
 */
export const GALLERY_CONTENT_KEY = mudrixKey('gallery');

export interface GalleryTag {
  /** Shared by every image sent together. */
  id: string;
  index: number;
  count: number;
}
