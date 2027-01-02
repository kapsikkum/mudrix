import type { GifItem, GifProviderId } from './gifProviders/types';
import { parseGifLink } from './gifProviders/links';

/** Which service a GIF URL belongs to, by its host: everything else is GIPHY's. */
export function gifProviderForUrl(url: string): GifProviderId {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'klipy.com' || host.endsWith('.klipy.com')) return 'klipy';
  } catch {
    // mxc:// and other non-http URLs keep the default provider
  }
  return 'giphy';
}

/**
 * A saved GIF is only its URL: the Recent and Favourite tabs draw it from the send URL alone. A GIF
 * favourited from a message lives on the homeserver, so its URL is `mxc://`.
 */
export function favouriteGifItem(url: string): GifItem {
  return {
    id: url,
    title: '',
    thumbUrl: url,
    sendUrl: url,
    width: 0,
    height: 0,
    provider: gifProviderForUrl(url),
  };
}

const GIPHY_ID = /^[A-Za-z0-9]{6,32}$/;

/**
 * The link a GIF shares in a message (Insert link / Copy link): null for a favourite kept on
 * the homeserver (`mxc://`). A link the message renderer would not recognise is turned into the
 * provider's canonical media link where one exists.
 */
export function gifShareLink(item: GifItem): string | null {
  const url = item.sendUrl;
  if (!url || /^mxc:\/\//i.test(url)) return null;
  if (parseGifLink(url)) return url;
  if (item.provider === 'giphy' && GIPHY_ID.test(item.id)) {
    return `https://media.giphy.com/media/${item.id}/giphy.gif`;
  }
  return url;
}
