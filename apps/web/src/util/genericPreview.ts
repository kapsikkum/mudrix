import type { UrlPreview } from '@mudrix/core';
import { LINK_EMBED_SERVICE_BY_ID, type LinkEmbedServiceId } from './linkEmbeds';

/** Titles of login walls, bot checks and home pages, which these sites give a homeserver. */
const WALL_RE =
  /\b(log ?in|log on|sign ?up|sign in|just a moment|attention required|access denied|please wait|are you a robot|verif(y|ication)|javascript is not available|page not found|make your day|dive into anything|what.s happening)\b/i;

const plain = (text: string) =>
  text
    .toLocaleLowerCase()
    .replace(/^www\./, '')
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')
    .trim();

/**
 * Whether the homeserver's preview of a service's link only names the site ("X", "Instagram")
 * or is its login page. Such a card says nothing about the post, so none is shown.
 */
export function isGenericPreview(
  preview: Pick<UrlPreview, 'title' | 'siteName'>,
  url: string,
  service: LinkEmbedServiceId
): boolean {
  const title = plain(preview.title ?? '');
  if (!title) return true;
  const names = [LINK_EMBED_SERVICE_BY_ID[service].label, preview.siteName ?? '', 'twitter'];
  if (URL.canParse(url)) names.push(new URL(url).hostname);
  if (names.some((name) => name && plain(name) === title)) return true;
  if (title === 'x formerly twitter') return true;
  // A post may mention logging in; a wall says little else
  return title.length <= 60 && WALL_RE.test(title);
}
