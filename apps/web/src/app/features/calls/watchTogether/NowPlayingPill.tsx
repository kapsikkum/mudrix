import { useLayoutEffect, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { PauseIcon, PlayIcon } from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { useTrack } from './useVideoInfo';
import {
  watchActionsAtom,
  watchStateAtom,
  watchingVideoIdAtom,
  youtubeThumbnail,
} from './watchTogether';
import * as css from './NowPlaying.css';
import * as barCss from '../CallBar.css';

export function Equalizer({ playing }: { playing: boolean }) {
  return (
    <span className={playing ? css.eqPlaying : css.eq} aria-hidden="true">
      <span className={css.eqBar} />
      <span className={css.eqBar} />
      <span className={css.eqBar} />
    </span>
  );
}

const MARQUEE_SPEED_PX_S = 30;
const MARQUEE_PAUSE_S = 2;

/** One line of text that slowly scrolls back and forth when it is too long to fit. */
export function Marquee({ text }: { text: string }) {
  const outerRef = useRef<HTMLSpanElement>(null);
  const innerRef = useRef<HTMLSpanElement>(null);
  const [distance, setDistance] = useState(0);

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner) return;
    const measure = () => setDistance(Math.max(0, inner.scrollWidth - outer.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [text]);

  const scrolling = distance > 0;
  const style = scrolling
    ? ({
        '--marquee-distance': `-${distance}px`,
        '--marquee-duration': `${distance / MARQUEE_SPEED_PX_S + MARQUEE_PAUSE_S * 2}s`,
      } as React.CSSProperties)
    : undefined;

  return (
    <span ref={outerRef} className={scrolling ? css.marqueeScrolling : css.marquee} title={text}>
      <span key={text} ref={innerRef} className={css.marqueeText} style={style}>
        {text}
      </span>
    </span>
  );
}

/** What the call is watching, with play and pause, for someone watching it from anywhere. */
export function NowPlayingPill() {
  const { t } = useTranslation();
  const state = useAtomValue(watchStateAtom);
  const actions = useAtomValue(watchActionsAtom);
  const watchingVideoId = useAtomValue(watchingVideoIdAtom);
  const track = useTrack(state?.videoId ?? '');
  if (!state || !actions || watchingVideoId !== state.videoId) return null;
  const playTitle = state.playing ? t('call.watchTogether.pause') : t('call.watchTogether.play');

  return (
    <div className={css.pill}>
      <img
        className={track?.music ? css.pillCoverSquare : css.pillCover}
        src={youtubeThumbnail(state.videoId)}
        alt=""
        referrerPolicy="no-referrer"
      />
      <span className={css.pillText}>
        <Marquee text={track?.title ?? '…'} />
        <span className={css.pillArtist}>
          <Equalizer playing={state.playing} />
          {track?.artist && <span className={css.pillArtistName}>{track.artist}</span>}
        </span>
      </span>
      <span className={css.pillControls}>
        <Tooltip content={playTitle}>
          <button
            type="button"
            className={barCss.ctrl}
            onClick={() => actions.update({ playing: !state.playing })}
            aria-label={playTitle}
          >
            {state.playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
          </button>
        </Tooltip>
      </span>
    </div>
  );
}
