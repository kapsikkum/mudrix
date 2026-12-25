import { useAtom, useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { CheckIcon } from '@phosphor-icons/react';
import {
  SCREEN_SHARE_FPS,
  SCREEN_SHARE_MBPS,
  SCREEN_SHARE_PRESETS,
  SCREEN_SHARE_PRESET_NAMES,
  SCREEN_SHARE_SIZES,
  automaticMbps,
  presetOf,
  screenShareSettings,
  type ScreenShareChoice,
  type ScreenShareQuality,
} from '@/call/screenShareQuality';
import { callSessionAtom } from '@/app/store/atoms/call';
import { screenShareChoiceAtom, screenShareCursorAtom } from '@/app/store/atoms/settings';
import { ChoiceRow, useFlyout } from './DeviceMenu';
import * as css from './DeviceMenu.css';

const AUTOMATIC = 'automatic';

/** Quality of the next screen share, and of the running one */
export function ScreenShareQualityMenu({ onDone }: { onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const session = useAtomValue(callSessionAtom);
  const cursor = useAtomValue(screenShareCursorAtom);
  const [choice, setChoice] = useAtom(screenShareChoiceAtom);
  const flyout = useFlyout();
  const selected = presetOf(choice);

  const change = (patch: Partial<ScreenShareChoice>) => {
    const next = { ...choice, ...patch };
    setChoice(next);
    void session?.setScreenShareQuality(screenShareSettings(next, cursor));
  };
  const sizeName = (size: ScreenShareQuality) =>
    size === 'source' ? t('desktopPicker.qualitySource') : `${size}p`;
  const mbps = (value: number) =>
    t('call.shareQuality.mbps', { value: value.toLocaleString(i18n.language) });

  return (
    <div className={css.menu} role="group" aria-label={t('call.shareQuality.title')}>
      {SCREEN_SHARE_PRESET_NAMES.map((name) => {
        const { size, fps } = SCREEN_SHARE_PRESETS[name];
        return (
          <button
            key={name}
            type="button"
            role="menuitemradio"
            aria-checked={name === selected}
            className={css.item}
            onClick={() => {
              change({ size, fps, mbps: null });
              onDone();
            }}
          >
            <span className={css.rowText}>
              <span className={css.itemLabel}>{t(`call.shareQuality.${name}`)}</span>
              <span className={css.rowCurrent}>
                {t('call.streamQuality', { height: size, fps })}
              </span>
            </span>
            {name === selected && <CheckIcon size={16} weight="bold" className={css.check} />}
          </button>
        );
      })}
      <div className={css.divider} role="separator" />
      <ChoiceRow
        heading={t('call.shareQuality.resolution')}
        options={SCREEN_SHARE_SIZES.map((size) => ({ value: size, label: sizeName(size) }))}
        selected={choice.size}
        {...flyout('resolution')}
        onSelect={(value) => change({ size: SCREEN_SHARE_SIZES.find((size) => size === value) })}
      />
      <ChoiceRow
        heading={t('call.streamFrameRate')}
        options={SCREEN_SHARE_FPS.map((fps) => ({
          value: String(fps),
          label: t('call.streamFps', { fps }),
        }))}
        selected={String(choice.fps)}
        {...flyout('fps')}
        onSelect={(value) => change({ fps: SCREEN_SHARE_FPS.find((fps) => String(fps) === value) })}
      />
      <ChoiceRow
        heading={t('call.shareQuality.maxBitrate')}
        options={[
          {
            value: AUTOMATIC,
            label: t('call.shareQuality.automatic', {
              bitrate: mbps(automaticMbps(choice.size, choice.fps)),
            }),
          },
          ...SCREEN_SHARE_MBPS.map((value) => ({ value: String(value), label: mbps(value) })),
        ]}
        selected={choice.mbps === null ? AUTOMATIC : String(choice.mbps)}
        {...flyout('bitrate')}
        onSelect={(value) => change({ mbps: value === AUTOMATIC ? null : Number(value) })}
      />
    </div>
  );
}
