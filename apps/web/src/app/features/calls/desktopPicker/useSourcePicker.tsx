import { useCallback, useId, useState } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { MonitorIcon } from '@phosphor-icons/react';
import { Button } from '@/app/components/Button';
import { EmptyState } from '@/app/components/EmptyState';
import { Select } from '@/app/components/Select';
import { Toggle } from '@/app/components/Toggle';
import { shareScreenAudioAtom } from '@/app/store/atoms/call';
import {
  screenShareChoiceAtom,
  screenShareCursorAtom,
  screenShareSettingsAtom,
} from '@/app/store/atoms/settings';
import {
  SCREEN_SHARE_FPS,
  SCREEN_SHARE_SIZES,
  type ScreenShareFps,
  type ScreenShareSettings,
} from '@/call/screenShareQuality';
import * as css from './DesktopSourcePicker.css';

type Tab = 'screen' | 'window';

export type SourceChoice = {
  id: string;
  name: string;
  audio: boolean;
  settings: ScreenShareSettings;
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
  const [noPermission, setNoPermission] = useState(false);
  const [tab, setTab] = useState<Tab>('screen');
  const [selected, setSelected] = useState<string | null>(null);
  const [shareAudio, setShareAudio] = useAtom(shareScreenAudioAtom);
  const [quality, setQuality] = useAtom(screenShareChoiceAtom);
  const settings = useAtomValue(screenShareSettingsAtom);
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
      .then(
        (found) => {
          setSources(found);
          setNoPermission(false);
        },
        (error: unknown) => {
          if (error !== 'no-permission') throw error;
          setSources([]);
          setNoPermission(true);
        }
      );
  }, [api]);

  const finish = (source: DesktopSource | null) =>
    onFinish(
      source
        ? {
            id: source.id,
            name: source.name,
            audio: shareAudio && audioSupported,
            settings,
          }
        : null
    );

  const visible = sources.filter((s) => s.id.startsWith(`${tab}:`));
  const chosen = sources.find((s) => s.id === selected) ?? null;

  const qualityOptions = SCREEN_SHARE_SIZES.map((value) => ({
    value,
    label: value === 'source' ? t('desktopPicker.qualitySource') : `${value}p`,
  }));
  const fpsOptions = SCREEN_SHARE_FPS.map((value) => ({
    value: String(value),
    label: t('call.streamFps', { fps: value }),
  }));

  const body = noPermission ? (
    <EmptyState
      icon={<MonitorIcon size={32} />}
      title={t('desktopPicker.noPermission')}
      action={
        <Button variant="secondary" onClick={() => void api?.openScreenCaptureSettings?.()}>
          {t('desktopPicker.openSettings')}
        </Button>
      }
    >
      {t('desktopPicker.noPermissionHint')}
    </EmptyState>
  ) : (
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
            value={quality.size}
            onChange={(size) => setQuality({ ...quality, size })}
            options={qualityOptions}
            aria-label={t('desktopPicker.quality')}
          />
        </div>
        <div className={css.optionSelect}>
          <span className={css.optionLabel} aria-hidden="true">
            {t('desktopPicker.frameRate')}
          </span>
          <Select
            value={String(quality.fps)}
            onChange={(value) => setQuality({ ...quality, fps: Number(value) as ScreenShareFps })}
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
