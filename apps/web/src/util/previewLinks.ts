import { matchLinkEmbed, type LinkEmbedServiceId } from './linkEmbeds';

/** As many cards as Discord shows under one message. */
export const MAX_PREVIEW_LINKS = 5;

export interface PreviewLink {
  url: string;
  /** An earlier link of the message is from the same service, so its question isn't asked twice */
  repeat: boolean;
}

/**
 * The links of a message that get a card, in order: every link of a service with cards of its own,
 * and the first link whatever it is. Two spellings of one post count once.
 */
export function previewLinks(urls: readonly string[]): PreviewLink[] {
  const links: PreviewLink[] = [];
  const seen = new Set<string>();
  const services = new Set<LinkEmbedServiceId>();
  for (const [index, url] of urls.entries()) {
    const match = matchLinkEmbed(url);
    if (index > 0 && !match) continue;
    const address = match?.url ?? url;
    if (seen.has(address)) continue;
    seen.add(address);
    links.push({ url, repeat: !!match && services.has(match.service) });
    if (match) services.add(match.service);
    if (links.length === MAX_PREVIEW_LINKS) break;
  }
  return links;
}
