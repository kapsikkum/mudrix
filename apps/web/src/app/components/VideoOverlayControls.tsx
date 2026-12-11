import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import {
  CornersOutIcon,
  PauseIcon,
  PlayIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import * as css from './VideoOverlayControls.css';

interface VideoOverlayControlsProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  onFullscreen: () => void;
}

/** `m:ss`, or `h:mm:ss` from an hour up. Unknown lengths (NaN, Infinity, negative) are `--:--`. */
export function formatVideoTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '--:--';
  const total = Math.floor(seconds);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const ss = s.toString().padStart(2, '0');
  if (h > 0) return `${h}:${m.toString().padStart(2, '0')}:${ss}`;
  return `${m}:${ss}`;
}

/**
 * The control bar WebKitGTK cannot draw itself: its native `controls` never render there, so
 * the Linux desktop app gets this one instead. Rendered inside a relatively-positioned wrapper
 * around the video; the bar itself only takes pointer events along the bottom edge.
 */
export function VideoOverlayControls({ videoRef, onFullscreen }: VideoOverlayControlsProps) {
  const { t } = useTranslation();
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(Number.NaN);
  // While the slider is being dragged, timeupdate must not overwrite the value under the thumb.
  const scrubbingRef = useRef(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;
    const syncDuration = () => setDuration(video.duration);
    const syncTime = () => {
      if (!scrubbingRef.current) setCurrentTime(video.currentTime);
    };
    const syncPlay = () => setPlaying(!video.paused && !video.ended);
    const syncEnded = () => setPlaying(false);
    const syncMuted = () => setMuted(video.muted);
    syncDuration();
    syncTime();
    syncPlay();
    syncMuted();
    video.addEventListener('loadedmetadata', syncDuration);
    video.addEventListener('durationchange', syncDuration);
    video.addEventListener('timeupdate', syncTime);
    video.addEventListener('seeked', syncTime);
    video.addEventListener('play', syncPlay);
    video.addEventListener('pause', syncPlay);
    video.addEventListener('ended', syncEnded);
    video.addEventListener('volumechange', syncMuted);
    return () => {
      video.removeEventListener('loadedmetadata', syncDuration);
      video.removeEventListener('durationchange', syncDuration);
      video.removeEventListener('timeupdate', syncTime);
      video.removeEventListener('seeked', syncTime);
      video.removeEventListener('play', syncPlay);
      video.removeEventListener('pause', syncPlay);
      video.removeEventListener('ended', syncEnded);
      video.removeEventListener('volumechange', syncMuted);
    };
  }, [videoRef]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) {
      const result = video.play() as Promise<void> | undefined;
      result?.catch(() => undefined);
    } else {
      video.pause();
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  };

  const endScrub = () => {
    scrubbingRef.current = false;
    const video = videoRef.current;
    if (video) setCurrentTime(video.currentTime);
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    scrubbingRef.current = true;
    const value = Number(e.currentTarget.value);
    setCurrentTime(value);
    const video = videoRef.current;
    if (!video) return;
    try {
      video.currentTime = value;
    } catch {
      // No metadata yet: the slider shows the value, the video catches up on its own.
    }
  };

  const hasDuration = Number.isFinite(duration) && duration > 0;
  const seekMax = hasDuration ? duration : 0;
  const seekValue = Math.min(Math.max(currentTime, 0), seekMax);

  return (
    <div className={css.root} data-paused={!playing ? 'true' : undefined}>
      <div className={css.bar} onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={css.button}
          onClick={togglePlay}
          aria-label={playing ? t('voiceMessagePlayer.pause') : t('voiceMessagePlayer.play')}
        >
          {playing ? (
            <PauseIcon size={18} weight="fill" />
          ) : (
            <PlayIcon size={18} weight="fill" />
          )}
        </button>
        <span className={css.time}>{formatVideoTime(currentTime)}</span>
        <input
          type="range"
          className={css.seek}
          min={0}
          max={seekMax}
          step={0.1}
          value={seekValue}
          disabled={!hasDuration}
          onChange={handleSeek}
          onPointerDown={() => {
            scrubbingRef.current = true;
          }}
          onPointerUp={endScrub}
          onPointerCancel={endScrub}
          onKeyUp={endScrub}
          onBlur={endScrub}
        />
        <span className={css.time}>{formatVideoTime(duration)}</span>
        <button
          type="button"
          className={css.button}
          onClick={toggleMute}
          aria-label={muted ? t('call.unmute') : t('call.mute')}
        >
          {muted ? <SpeakerSlashIcon size={18} /> : <SpeakerHighIcon size={18} weight="fill" />}
        </button>
        <button
          type="button"
          className={css.button}
          onClick={(e) => {
            e.stopPropagation();
            onFullscreen();
          }}
          aria-label={t('common.fullscreen')}
        >
          <CornersOutIcon size={18} />
        </button>
      </div>
    </div>
  );
}
