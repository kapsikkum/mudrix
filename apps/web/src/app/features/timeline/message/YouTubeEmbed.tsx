import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtom } from 'jotai';
import { useQuery } from '@tanstack/react-query';
import { PlayIcon } from '@phosphor-icons/react';
import type { MudrixClient } from '@mudrix/core';
import { useToast } from '@/app/hooks/useToast';
import { useLinkPreview } from '@/app/hooks/useLinkPreview';
import { fetchMediaBlobUrl } from '@/app/components/Avatar';
import { retainCachedBlobUrl } from '@/app/features/timeline/message/mediaCache';
import { youtubeEmbedsAtom } from '@/app/store/atoms';
import { createYouTubePlayer } from '@/app/features/calls/watchTogether/youtube';
import type { YouTubeVideo } from '@/util/youtube';
import * as css from './LinkPreview.css';

interface YouTubeEmbedProps {
  url: string;
  video: YouTubeVideo;
  client: MudrixClient;
  isEncrypted: boolean;
  /** An earlier link of the message already asks about YouTube */
  repeat?: boolean;
}

/**
 * The player runs in the same page as watch together's: YouTube refuses to play (error 153) straight
 * on a page that has no web address, like the desktop app's.
 */
function Player({ video, onFail }: { video: YouTubeVideo; onFail: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onFailRef = useRef(onFail);
  onFailRef.current = onFail;
  const { id, start } = video;

  useEffect(() => {
    if (!hostRef.current) return undefined;
    const player = createYouTubePlayer(hostRef.current, {
      videoId: id,
      autoplay: true,
      start: () => start,
      controls: true,
      onReady: () => {},
      onStateChange: () => {},
      // The player says itself what is wrong with a video; only a page that never came needs help
      onError: (kind) => {
        if (kind === 'bridge') onFailRef.current();
      },
    });
    return () => player.destroy();
  }, [id, start]);

  return <div ref={hostRef} className={css.ytFrameHost} />;
}

/**
 * A YouTube link as a Discord-style card. Nothing is requested from YouTube until the video is
 * played: the title and thumbnail come from the homeserver's URL preview (so YouTube never sees
 * this device, and encrypted rooms get a plain card since previews are off there).
 *
 * Until the user has answered the "show YouTube embeds?" prompt only a small prompt box is
 * shown. Allowing turns the big cards on (playing then loads the privacy-enhanced
 * youtube-nocookie.com player); declining hides embeds until they are allowed in Settings.
 */
export function YouTubeEmbed({ url, video, client, isEncrypted, repeat }: YouTubeEmbedProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useAtom(youtubeEmbedsAtom);
  const { data, isLoading: previewLoading } = useLinkPreview(client, url, isEncrypted);
  const [playing, setPlaying] = useState(false);
  const toast = useToast();

  // In an encrypted room (or one whose encryption state is not known yet) nothing may reach
  // YouTube before the person clicks play: not the oEmbed lookup, not its thumbnail. After the
  // click the player and the details are both what they asked for.
  const mayContactYouTube = !isEncrypted || playing;

  // The homeserver has no preview (encrypted room, or it couldn't fetch one): once embeds are
  // allowed, ask YouTube's oEmbed endpoint for the title, channel and thumbnail instead.
  const { data: oembed } = useQuery({
    queryKey: ['youtubeOembed', video.id],
    queryFn: async (): Promise<{
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    }> => {
      const res = await fetch(
        `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${video.id}`)}`
      );
      if (!res.ok) throw new Error(`oEmbed ${res.status}`);
      return res.json();
    },
    enabled: mode === 'on' && mayContactYouTube && !previewLoading && !data?.title,
    staleTime: Infinity,
    gcTime: 30 * 60 * 1000,
    retry: false,
  });
  const [thumb, setThumb] = useState<string | null>(null);

  const ogImage = data?.imageUrl ?? undefined;
  useEffect(() => {
    setThumb(null);
    if (mode !== 'on' || !ogImage?.startsWith('mxc://')) return undefined; // never a direct third-party image
    let cancelled = false;
    fetchMediaBlobUrl(ogImage, client, 1).then((u) => {
      // The blob URL is owned by the shared media cache; never revoke it here.
      if (!u || cancelled) return;
      setThumb(u);
    });
    return () => {
      cancelled = true;
    };
  }, [ogImage, client, mode]);
  useEffect(() => (thumb ? retainCachedBlobUrl(thumb) : undefined), [thumb]);

  if (mode === 'off') return null;

  const title =
    data?.title || (mayContactYouTube ? oembed?.title : undefined) || t('timeline.youtube.video');
  // The i.ytimg.com thumbnail is a direct request to YouTube, so it waits for the same click.
  const oembedThumb =
    mayContactYouTube && oembed?.thumbnail_url?.startsWith('https://i.ytimg.com/')
      ? oembed.thumbnail_url
      : null;
  const thumbSrc = thumb ?? oembedThumb;

  if (mode === 'ask' && repeat) return null;
  if (mode === 'ask') {
    return (
      <div className={`${css.ytCard} ${css.ytPromptCard}`}>
        <span className={css.ytProvider}>YouTube</span>
        <span className={css.ytPromptText}>{t('timeline.youtube.consent')}</span>
        <div className={css.ytPromptActions}>
          <button type="button" className={css.ytBtnPrimary} onClick={() => setMode('on')}>
            {t('timeline.youtube.allow')}
          </button>
          <button type="button" className={css.ytBtn} onClick={() => setMode('off')}>
            {t('timeline.youtube.deny')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className={playing ? `${css.ytCard} ${css.ytCardPlaying}` : css.ytCard}>
      <span className={css.ytProvider}>YouTube</span>
      {mayContactYouTube && oembed?.author_name && (
        <span className={css.ytChannel}>{oembed.author_name}</span>
      )}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className={css.ytTitle}
        onClick={(e) => e.stopPropagation()}
      >
        {title}
      </a>
      <div className={css.ytPlayer}>
        {playing ? (
          <Player
            video={video}
            onFail={() => {
              setPlaying(false);
              toast.error(t('common.somethingWentWrong'));
            }}
          />
        ) : (
          <>
            {thumbSrc && (
              <img className={css.ytThumb} src={thumbSrc} alt="" referrerPolicy="no-referrer" />
            )}
            {!thumbSrc && !mayContactYouTube && (
              <span className={css.ytNotLoaded}>{t('timeline.youtube.notLoaded')}</span>
            )}
            <button
              type="button"
              className={css.ytPlay}
              onClick={() => setPlaying(true)}
              aria-label={t('timeline.youtube.play')}
            >
              <PlayIcon size={26} weight="fill" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
