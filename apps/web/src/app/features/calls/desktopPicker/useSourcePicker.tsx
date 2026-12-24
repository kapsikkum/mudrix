import { useCallback, useId, useState } from 'react';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import { Button } from '@/app/components/Button';
import { Select } from '@/app/components/Select';
import { Toggle } from '@/app/components/Toggle';
import { shareScreenAudioAtom } from '@/app/store/atoms/call';
import {
  screenShareCursorAtom,
  screenShareFpsAtom,
  screenShareQualityAtom,
  type ScreenShareFps,
  type ScreenShareQuality,
} from '@/app/store/atoms/settings';
import * as css from './DesktopSourcePicker.css';

type Tab = 'screen' | 'window';

const QUALITY_OPTIONS: ScreenShareQuality[] = ['720', '1080', 'source'];
const FPS_OPTIONS: ScreenShareFps[] = [15, 30, 60];

export type SourceChoice = {
  id: string;
  name: string;
  audio: boolean;
  maxHeight: number | null;
  fps: ScreenShareFps;
  cursor: boolean;
} | null;

/**
 * The picker's sources, tabs, options and buttons, shared by the in-app modal and the desktop
 * app's picker window; `onFinish` gets the choice, or null when cancelled
 */
export function useSourcePicker(onFinish: (choice: SourceChoice) => void) {
  const { t } = useTranslation();
  const idBase = useId();
  const api = window.desktopAPI;
  const [sources, setSources] = useState<DesktopSource[]>([]);
  const [tab, setTab] = useState<Tab>('screen');
  const [selected, setSelected] = useState<string | null>(null);
  const [shareAudio, setShareAudio] = useAtom(shareScreenAudioAtom);
  const [quality, setQuality] = useAtom(screenShareQualityAtom);
  const [fps, setFps] = useAtom(screenShareFpsAtom);
  const [cursor, setCursor] = useAtom(screenShareCursorAtom);
  const [audioSupported, setAudioSupported] = useState(true);

  const load = useCallback(() => {
    setSelected(null);
    setTab('screen');
    void api?.screenShareAudioSupported?.().then(setAudioSupported);
    void api
      ?.getDesktopSources?.({
        types: ['screen', 'window'],
        thumbnailSize: { width: 320, height: 180 },
      })
      .then(setSources);
  }, [api]);

  const finish = (source: DesktopSource | null) =>
    onFinish(
      source
        ? {
            id: source.id,
            name: source.name,
            audio: shareAudio && audioSupported,
            maxHeight: quality === 'source' ? null : Number(quality) || 1080,
            fps,
            cursor,
          }
        : null
    );

  const visible = sources.filter((s) => s.id.startsWith(`${tab}:`));
  const chosen = sources.find((s) => s.id === selected) ?? null;

  const qualityOptions = QUALITY_OPTIONS.map((value) => ({
    value,
    label: value === 'source' ? t('desktopPicker.qualitySource') : `${value}p`,
  }));
  const fpsOptions = FPS_OPTIONS.map((value) => ({
    value: String(value),
    label: `${value} fps`,
  }));

  const body = (
    <>
      <div className={css.tabs} role="tablist">
        {(['screen', 'window'] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? css.tabActive : css.tab}
            onClick={() => setTab(value)}
          >
            {value === 'screen' ? t('desktopPicker.screens') : t('desktopPicker.windows')}
          </button>
        ))}
      </div>
      <div className={css.grid}>
        {visible.map((source) => (
          <button
            key={source.id}
            type="button"
            className={source.id === selected ? css.sourceSelected : css.source}
            onClick={() => setSelected(source.id)}
            onDoubleClick={() => finish(source)}
          >
            <img className={css.thumbnail} src={source.thumbnail.dataUrl} alt="" />
            <span className={css.sourceName}>
              {source.appIcon && <img className={css.appIcon} src={source.appIcon} alt="" />}
              <span className={css.sourceNameText}>
                <bdi>{source.name}</bdi>
              </span>
            </span>
          </button>
        ))}
      </div>
      <div className={css.options}>
        <div className={css.optionSelect}>
          <span className={css.optionLabel} aria-hidden="true">
            {t('desktopPicker.quality')}
          </span>
          <Select
            value={quality}
            onChange={setQuality}
            options={qualityOptions}
            aria-label={t('desktopPicker.quality')}
          />
        </div>
        <div className={css.optionSelect}>
          <span className={css.optionLabel} aria-hidden="true">
            {t('desktopPicker.frameRate')}
          </span>
          <Select
            value={String(fps)}
            onChange={(value) => setFps(Number(value) as ScreenShareFps)}
            options={fpsOptions}
            aria-label={t('desktopPicker.frameRate')}
          />
        </div>
        <div className={css.optionToggle}>
          <Toggle id={`${idBase}-cursor`} size="sm" checked={cursor} onChange={setCursor} />
          <label className={css.optionToggleLabel} htmlFor={`${idBase}-cursor`}>
            {t('desktopPicker.showCursor')}
          </label>
        </div>
      </div>
    </>
  );

  const footer = (
    <>
      {audioSupported && (
        <label className={css.audioToggle}>
          <Toggle
            size="sm"
            checked={shareAudio}
            onChange={setShareAudio}
            ariaLabel={t('desktopPicker.shareAudio')}
          />
          {t('desktopPicker.shareAudio')}
        </label>
      )}
      <Button variant="secondary" onClick={() => finish(null)}>
        {t('common.cancel')}
      </Button>
      <Button variant="primary" disabled={!chosen} onClick={() => finish(chosen)}>
        {t('desktopPicker.share')}
      </Button>
    </>
  );

  return { load, finish, body, footer };
}
