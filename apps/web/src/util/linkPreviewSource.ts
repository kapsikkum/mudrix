import type { UrlPreview } from '@mudrix/core';
import type { LinkPreviews } from '@/app/store/atoms';

export type LinkPreviewSource = { preview: UrlPreview } | { fetch: string } | null;

/**
 * Where a message's preview card comes from. Previews the sender attached (MSC4095) cost the
 * reader no privacy, so they show in every room; the homeserver is only asked in unencrypted
 * rooms, where it has the messages anyway. `attached` is the message's own list: empty when the
 * sender removed the preview, `null` when it carries none.
 */
export function linkPreviewSource(
  setting: LinkPreviews,
  isEncrypted: boolean | undefined,
  attached: UrlPreview[] | null | undefined,
  firstUrl: string | null
): LinkPreviewSource {
  if (setting === 'off') return null;
  const canFetch = isEncrypted === false;
  if (attached) {
    const preview = attached.find((p) => p.title);
    if (preview) return { preview };
    const asked = attached[0];
    return asked && canFetch ? { fetch: asked.url } : null;
  }
  return canFetch && firstUrl ? { fetch: firstUrl } : null;
}

/** Whether messages sent in this room get the homeserver's preview of their first link. */
export function attachesLinkPreviews(
  setting: LinkPreviews,
  isEncrypted: boolean | undefined
): boolean {
  if (setting === 'off' || isEncrypted === undefined) return false;
  return !isEncrypted || setting === 'all';
}
