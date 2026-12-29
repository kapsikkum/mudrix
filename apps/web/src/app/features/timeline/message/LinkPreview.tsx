import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtomValue } from 'jotai';
import { XIcon } from '@phosphor-icons/react';
import { MudrixClient, type MediaSource, type UrlPreview } from '@mudrix/core';
import { useLinkPreview } from '@/app/hooks/useLinkPreview';
import { useMediaBlobUrl } from '@/app/components/Avatar';
import { Tooltip } from '@/app/components/Tooltip';
import { linkEmbedModeAtoms } from '@/app/store/atoms';
import { isDesktop } from '@/bridge/desktop';
import { isGenericPreview } from '@/util/genericPreview';
import {
  matchLinkEmbed,
  planLinkEmbed,
  type LinkEmbedMatch,
  type LinkEmbedServiceId,
} from '@/util/linkEmbeds';
import type { LinkPreviewSource } from '@/util/linkPreviewSource';
import { getSafeMimeType } from '@/util/safeMimeType';
import { parseYouTubeUrl } from '@/util/youtube';
import { EmbedsNowCard, EmbedsNowPrompt } from '../embeds/EmbedsNowCard';
import { LinkEmbed } from '../embeds/LinkEmbed';
import { MastodonEmbed } from '../embeds/MastodonEmbed';
import { RedditEmbed } from '../embeds/RedditEmbed';
import { SpotifyEmbed } from '../embeds/SpotifyEmbed';
import { XPostEmbed } from '../embeds/XPostEmbed';
import { YouTubeEmbed } from './YouTubeEmbed';
import {
  getCachedBlobUrl,
  mediaSourceCacheKey,
  retainCachedBlobUrl,
  setCachedBlobUrl,
} from './mediaCache';
import * as css from './LinkPreview.css';

interface LinkPreviewProps {
  url: string;
  client: MudrixClient;
  isEncrypted: boolean;
  /** Where the plain preview card comes from; `null` shows none (embeds still can) */
  source: LinkPreviewSource;
  /** An earlier link of the message already asks about this service */
  repeat?: boolean;
}

interface PreviewImage {
  hasImage: boolean;
  src: string | undefined;
  failed: boolean;
  refetch: () => void;
}

/** The preview's picture: a plain `mxc://` through the shared blob cache, or an encrypted file
 *  that was attached to the message (decrypted by the core). */
function usePreviewImage(
  client: MudrixClient,
  preview: UrlPreview | null | undefined
): PreviewImage {
  const source = (preview?.imageSource ?? null) as { url?: string; file?: unknown } | null;
  const plainUrl = source?.file ? null : (source?.url ?? preview?.imageUrl ?? null);
  // Authenticated media: fetched with the account's token into the shared blob cache.
  const plain = useMediaBlobUrl(client, plainUrl?.startsWith('mxc://') ? plainUrl : null);
  const encryptedKey = source?.file ? mediaSourceCacheKey(source) : null;
  const [encrypted, setEncrypted] = useState<{ key: string; src: string | null } | null>(null);

  useEffect(() => {
    if (!encryptedKey || !source) return undefined;
    const cached = getCachedBlobUrl(encryptedKey);
    if (cached) {
      setEncrypted({ key: encryptedKey, src: cached });
      return undefined;
    }
    let alive = true;
    void (async () => {
      try {
        const bytes = await client.media(source as MediaSource);
        const sniffed = await MudrixClient.sniffMimeType(bytes.subarray(0, 32)).catch(() => null);
        const type = getSafeMimeType(sniffed ?? '');
        if (!type.startsWith('image/')) throw new Error('not an image');
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
        // Owned by the shared media cache from here on; never revoke it here.
        setCachedBlobUrl(encryptedKey, url, type, bytes.byteLength);
        if (alive) setEncrypted({ key: encryptedKey, src: url });
      } catch {
        if (alive) setEncrypted({ key: encryptedKey, src: null });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key identifies the source
  }, [client, encryptedKey]);

  // What is shown must not be dropped to make room in the in-memory cache
  const encryptedSrc = encrypted?.src ?? null;
  useEffect(() => (encryptedSrc ? retainCachedBlobUrl(encryptedSrc) : undefined), [encryptedSrc]);

  if (encryptedKey) {
    const done = encrypted?.key === encryptedKey;
    return {
      hasImage: true,
      src: done ? (encrypted.src ?? undefined) : undefined,
      failed: done && !encrypted.src,
      refetch: () => {},
    };
  }
  return { hasImage: !!plainUrl?.startsWith('mxc://'), ...plain };
}

function siteNameOf(data: UrlPreview, url: string): string | null {
  const own = data.siteName?.trim();
  if (own) return own;
  try {
    return new URL(data.url || url).hostname.replace(/^www\./, '') || null;
  } catch {
    return null;
  }
}

function PreviewCard({
  url,
  client,
  data,
}: {
  url: string;
  client: MudrixClient;
  data: UrlPreview | null | undefined;
}) {
  const image = usePreviewImage(client, data);
  if (!data?.title) return null;
  const { title, description } = data;
  const siteName = siteNameOf(data, url);

  return (
    <div className={css.card}>
      {image.hasImage &&
        !image.failed &&
        (image.src ? (
          <img src={image.src} alt="" className={css.image} onError={image.refetch} />
        ) : (
          // Holds the picture's space while it loads, so the card does not grow under the reader.
          <div className={css.imagePlaceholder} aria-hidden="true" />
        ))}
      <div className={css.body}>
        <Tooltip content={url} placement="top">
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className={css.title}
            onClick={(e) => e.stopPropagation()}
          >
            {title}
          </a>
        </Tooltip>
        {description && <span className={css.description}>{description}</span>}
        {siteName && <span className={css.siteName}>{siteName}</span>}
      </div>
    </div>
  );
}

/** The homeserver's preview of a link, or the one the sender attached to the message. */
function PlainLinkPreview({
  url,
  client,
  source,
  service,
  otherwise = null,
}: LinkPreviewProps & {
  /** The link's service: a preview that only names it, or its login page, is left out */
  service?: LinkEmbedServiceId;
  /** Shown when there is no preview */
  otherwise?: ReactNode;
}) {
  const fetchUrl = source && 'fetch' in source ? source.fetch : null;
  // `source` only asks to fetch where the homeserver may be asked (unencrypted rooms)
  const { data: fetched, isLoading } = useLinkPreview(client, fetchUrl, false);
  if (!source) return otherwise;
  if (isLoading) return null;
  const data = 'preview' in source ? source.preview : fetched;
  if (!data?.title || (service && isGenericPreview(data, url, service))) return otherwise;
  return (
    <PreviewCard url={'preview' in source ? source.preview.url : url} client={client} data={data} />
  );
}

/** The composer's compact card for the preview a message will carry, with a remove button. */
export function ComposerLinkPreview({
  url,
  client,
  onRemove,
}: {
  url: string;
  client: MudrixClient;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  // The user chose to have the homeserver preview links in this room (Settings > Privacy)
  const { data } = useLinkPreview(client, url, false);
  const image = usePreviewImage(client, data);
  if (!data?.title) return null;
  const siteName = siteNameOf(data, url);
  const showImage = image.hasImage && !image.failed;

  return (
    <div className={css.composerCard}>
      {showImage &&
        (image.src ? (
          <img src={image.src} alt="" className={css.composerImage} onError={image.refetch} />
        ) : (
          <div className={css.composerImage} aria-hidden="true" />
        ))}
      <div className={css.composerBody}>
        <span className={css.title}>{data.title}</span>
        {siteName && <span className={css.siteName}>{siteName}</span>}
      </div>
      <Tooltip content={t('composer.removeLinkPreview')}>
        <button
          type="button"
          className={css.remove}
          onClick={onRemove}
          aria-label={t('composer.removeLinkPreview')}
        >
          <XIcon size={16} />
        </button>
      </Tooltip>
    </div>
  );
}

/**
 * A recognised service link renders its embed (Show), its prompt (Ask), or nothing (Hide).
 * YouTube keeps its own component and setting.
 */
function ServiceLinkPreview({ match, ...props }: LinkPreviewProps & { match: LinkEmbedMatch }) {
  const mode = useAtomValue(linkEmbedModeAtoms[match.service]);
  if (mode === 'off' || match.service === 'youtube') return null;
  const plan = planLinkEmbed(match, mode, { embedsNow: isDesktop });
  const plain = (otherwise: ReactNode) => (
    <PlainLinkPreview {...props} service={match.service} otherwise={otherwise} />
  );
  if (!plan) return plain(null);
  if (plan.kind === 'prompt' && props.repeat) return null;
  if (plan.kind === 'prompt' && plan.embedsNow) return <EmbedsNowPrompt service={match.service} />;
  if (plan.kind === 'embeds-now') {
    return <EmbedsNowCard url={plan.url} service={match.service} fallback={plain} />;
  }
  if (match.service === 'spotify' && match.embedUrl) {
    return <SpotifyEmbed match={match} mode={mode} />;
  }
  if (match.service === 'x' && match.xStatusId) {
    return <XPostEmbed url={match.url} match={match} mode={mode} />;
  }
  if (match.service === 'reddit' && match.embedUrl) {
    return (
      <RedditEmbed
        match={match}
        mode={mode}
        client={props.client}
        isEncrypted={props.isEncrypted}
      />
    );
  }
  if (match.service === 'mastodon' && match.metadata?.kind === 'mastodon') {
    return <MastodonEmbed match={match} mode={mode} />;
  }
  return <LinkEmbed {...props} match={match} mode={mode} />;
}

/** A YouTube link becomes a click-to-play card; other services use the embed registry; the rest
 *  show the homeserver's preview. Only one of them can render for a link. */
export function LinkPreview(props: LinkPreviewProps) {
  const match = matchLinkEmbed(props.url);
  // The match has the video's own address when the link was written with embeds.now's
  const video = parseYouTubeUrl(match?.service === 'youtube' ? match.url : props.url);
  if (video) return <YouTubeEmbed {...props} video={video} />;
  if (match) return <ServiceLinkPreview {...props} match={match} />;
  return <PlainLinkPreview {...props} />;
}
