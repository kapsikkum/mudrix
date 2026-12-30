import { useState } from 'react';
import { DownloadSimpleIcon, PlayIcon, PauseIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import type { MediaInfo, MudrixClient } from '@mudrix/core';
import { AudioVolume } from '@/app/components/AudioVolume/AudioVolume';
import { Spinner } from '@/app/components/Spinner';
import { RangeInput } from '@/app/components/Slider';
import { Tooltip } from '@/app/components/Tooltip';
import { useSaveMedia } from '@/app/features/timeline/message/useSaveMedia';
import { useAudioPlayback, type AudioSource } from '@/app/hooks/useAudioPlayback';
import { formatFileSize } from '@/util/format';
import * as css from './AudioFilePlayer.css';

interface Props extends AudioSource {
  client: MudrixClient;
  media: MediaInfo;
  fileName: string;
  size?: number;
}

function formatTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function AudioFilePlayer({ client, media, fileName, size, ...source }: Props) {
  const { t } = useTranslation();
  const playback = useAudioPlayback(source);
  const { playing, loading, failure, currentTime, toggle } = playback;
  const duration = playback.duration ?? 0;

  const saveMedia = useSaveMedia(client);
  const [saving, setSaving] = useState(false);

  const handleDownload = async () => {
    if (saving) return;
    setSaving(true);
    await saveMedia(media);
    setSaving(false);
  };

  return (
    <div className={css.card}>
      <button
        type="button"
        className={css.playBtn}
        onClick={toggle}
        aria-busy={loading}
        aria-label={playing ? t('voiceMessagePlayer.pause') : t('voiceMessagePlayer.play')}
      >
        {loading ? (
          <Spinner size="sm" />
        ) : playing ? (
          <PauseIcon size={16} weight="fill" />
        ) : (
          <PlayIcon size={16} weight="fill" />
        )}
      </button>

      <div className={css.body}>
        <div className={css.titleRow}>
          <Tooltip content={fileName} multiline>
            <span className={css.name}>{fileName}</span>
          </Tooltip>
          {size !== undefined && <span className={css.size}>{formatFileSize(size)}</span>}
        </div>
        {failure ? (
          <span className={css.failure} role="alert">
            {t(failure === 'load' ? 'timeline.mediaRetry' : 'voiceMessagePlayer.unplayable')}
          </span>
        ) : (
          <div className={css.timelineRow}>
            <RangeInput
              max={duration > 0 ? duration : 1}
              step={0.1}
              value={duration > 0 ? currentTime : 0}
              disabled={duration <= 0}
              aria-label={t('call.watchTogether.seek')}
              aria-valuetext={formatTime(currentTime)}
              onChange={playback.seek}
            />
            <span className={css.time}>
              {duration > 0 ? formatTime(playing ? duration - currentTime : duration) : '--:--'}
            </span>
            <AudioVolume />
          </div>
        )}
      </div>

      <Tooltip content={t('common.download')}>
        <button
          type="button"
          className={css.downloadBtn}
          onClick={() => void handleDownload()}
          disabled={saving}
          aria-label={t('common.download')}
        >
          <DownloadSimpleIcon size={16} />
        </button>
      </Tooltip>
    </div>
  );
}
