import { useEffect, useState, type ReactNode } from 'react';
import type { MudrixClient } from '@mudrix/core';
import { AnimatedImage } from './AnimatedImage';
import { GifFavouriteButton } from './GifFavouriteButton';
import { findGifLink, hasGifConsent, resolveGifLink, type GifItem } from '../composer/gifProviders';
import * as css from '../Timeline.css';

interface GifLinkEmbedProps {
  /** The message text; a body with one GIPHY / KLIPY link becomes the GIF (under the text when it has words). */
  body: string;
  client: MudrixClient;
  /** Shown instead while resolving, when it isn't a GIF link, or when the GIF can't be loaded. */
  children: ReactNode;
}

/**
 * Shows a GIPHY / KLIPY link as the GIF itself: a bare link replaces the text as before, and one
 * link with words around it sits under the text. The GIF is fetched from the provider's CDN, so
 * this only happens once the user has agreed to contact the GIF providers (the same consent the
 * picker's gate asks for); until then the link stays a link.
 */
export function GifLinkEmbed({ body, client, children }: GifLinkEmbedProps) {
  const match = findGifLink(body);
  const link = match?.link ?? null;
  const linkKey = link ? JSON.stringify(link) : null;
  const [item, setItem] = useState<GifItem | null>(null);
  const [failed, setFailed] = useState(false);
  const [measured, setMeasured] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    setItem(null);
    setFailed(false);
    setMeasured(null);
    if (!link || !hasGifConsent(link.provider)) return undefined;
    const ctrl = new AbortController();
    resolveGifLink(link, ctrl.signal)
      .then((resolved) => {
        if (ctrl.signal.aborted) return;
        if (resolved) setItem(resolved);
        else setFailed(true);
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setFailed(true);
      });
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `link` is derived from linkKey
  }, [linkKey]);

  if (!item || failed) return <>{children}</>;

  // Same box as a sent GIF image: sized from the GIF's own aspect ratio, scaled to the
  // 320x420 media maximum, with the same autoplay behaviour.
  const w = measured?.w ?? item.width;
  const h = measured?.h ?? item.height;
  const scale = w && h ? Math.min(320 / w, 420 / h, 1) : 1;
  const boxStyle =
    w && h
      ? { width: Math.round(w * scale), height: Math.round(h * scale) }
      : { width: 320, height: 200 };
  const gif = (
    <div className={css.mediaBox} style={boxStyle}>
      <AnimatedImage
        src={item.thumbUrl}
        alt={item.title || 'GIF'}
        mimeType="image/gif"
        isAnimated
        className={css.mediaFill}
        wrapperClassName={css.mediaBoxFillWrap}
        onLoad={(img) => {
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            setMeasured({ w: img.naturalWidth, h: img.naturalHeight });
          }
        }}
        onError={() => setFailed(true)}
      />
      <GifFavouriteButton client={client} url={item.sendUrl} />
    </div>
  );
  if (match?.bare) return gif;
  return (
    <>
      {children}
      {gif}
    </>
  );
}
