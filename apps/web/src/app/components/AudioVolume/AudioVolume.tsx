import { SpeakerHighIcon, SpeakerLowIcon, SpeakerSlashIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { RangeInput } from '@/app/components/Slider';
import { setAudioVolume, useAudioVolume } from '@/app/hooks/useAudioPlayback';
import * as css from './AudioVolume.css';

/** Mutes on a click, and slides open for the volume. One volume for all music and voice messages. */
export function AudioVolume() {
  const { t } = useTranslation();
  const { volume, muted } = useAudioVolume();
  const heard = muted ? 0 : volume;
  const Icon = heard === 0 ? SpeakerSlashIcon : heard < 0.5 ? SpeakerLowIcon : SpeakerHighIcon;
  const percent = Math.round(heard * 100);

  return (
    <div className={css.wrap}>
      <div className={css.slider}>
        <RangeInput
          max={100}
          value={percent}
          aria-label={t('call.volume')}
          aria-valuetext={`${percent}%`}
          onChange={(next) =>
            // Dragged to nothing is muted, and unmuting goes back to what it was
            setAudioVolume(
              next === 0 ? { volume, muted: true } : { volume: next / 100, muted: false }
            )
          }
        />
      </div>
      <button
        type="button"
        className={css.button}
        onClick={() => setAudioVolume({ volume, muted: !muted })}
        aria-label={muted ? t('call.unmute') : t('call.mute')}
      >
        <Icon size={16} />
      </button>
    </div>
  );
}
