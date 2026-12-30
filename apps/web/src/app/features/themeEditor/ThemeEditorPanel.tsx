import { useState } from 'react';
import { useAtom, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import {
  DiceFiveIcon,
  DownloadSimpleIcon,
  MinusIcon,
  MoonIcon,
  PlusIcon,
  SunIcon,
  TrashIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  customThemesAtom,
  settingsOpenAtom,
  settingsPageAtom,
  themeAtom,
  themeEditorAtom,
} from '@/app/store/atoms';
import { Button } from '@/app/components/Button/Button';
import { Slider } from '@/app/components/Slider';
import { Toggle } from '@/app/components/Toggle';
import { Tooltip } from '@/app/components/Tooltip';
import { useEscape } from '@/app/hooks/useEscape';
import { DEFAULT_THEME } from '@/theme/themes.css';
import { customThemeName, exportThemeFile, type CustomTheme } from '@/theme/customThemes';
import { isHexColor, isLightColor } from '@/theme/colorMath';
import {
  DEFAULT_BACKDROP,
  MAX_BACKDROP_COLORS,
  gradientOf,
  randomBackdropColors,
  specFromBackdrop,
  type ThemeBackdrop,
  type ThemeMode,
} from '@/theme/themeBackdrop';
import { THEME_SPEC_KEYS, type ThemeSpec } from '@/theme/themeTokens';
import { useDownloads } from '@/app/features/downloads/useDownloads';
import * as sidePanelCss from '@/app/pages/client/SidePanel.css';
import { ColorPicker } from './ColorPicker';
import * as css from './ThemeEditor.css';

const ANGLES = Array.from({ length: 25 }, (_, i) => i * 15);
const INTENSITIES = Array.from({ length: 21 }, (_, i) => i * 5);

const modeOf = (theme: CustomTheme): ThemeMode =>
  isLightColor(theme.colors.bgPrimary) ? 'light' : 'dark';

const sameSpec = (a: ThemeSpec, b: ThemeSpec) => THEME_SPEC_KEYS.every((key) => a[key] === b[key]);

/** Whether the theme's colours are still the ones its gradient gives (nobody fine-tuned them). */
const followsGradient = (theme: CustomTheme | undefined) =>
  !!theme?.backdrop && sameSpec(theme.colors, specFromBackdrop(theme.backdrop, modeOf(theme)));

/** A live editor for one custom theme's gradient, in the right-hand side panel */
export function ThemeEditorPanel() {
  const { t } = useTranslation();
  const { saveFile } = useDownloads();
  const [editingId, setEditingId] = useAtom(themeEditorAtom);
  const [customs, setCustoms] = useAtom(customThemesAtom);
  const [activeTheme, setTheme] = useAtom(themeAtom);
  const openSettings = useSetAtom(settingsOpenAtom);
  const setSettingsPage = useSetAtom(settingsPageAtom);
  const theme = customs.find((c) => c.id === editingId);
  const [selected, setSelected] = useState(0);
  const [hexText, setHexText] = useState<string | null>(null);
  // The panel is remounted per theme, so this starts from the theme being edited.
  const [matchColors, setMatchColors] = useState(() => followsGradient(theme));

  const close = () => setEditingId(null);
  useEscape(!!theme, close);
  if (!theme) return null;

  const mode = modeOf(theme);
  const backdrop = theme.backdrop;
  const update = (patch: Partial<CustomTheme>) =>
    setCustoms(customs.map((c) => (c.id === theme.id ? { ...c, ...patch } : c)));
  const setBackdrop = (next: ThemeBackdrop, match = matchColors) =>
    update({ backdrop: next, ...(match ? { colors: specFromBackdrop(next, mode) } : {}) });

  const backToSettings = () => {
    close();
    setSettingsPage('appearance');
    openSettings(true);
  };

  const remove = () => {
    setCustoms(customs.filter((c) => c.id !== theme.id));
    if (activeTheme === customThemeName(theme.id)) setTheme(DEFAULT_THEME);
    backToSettings();
  };

  const index = backdrop ? Math.min(selected, backdrop.colors.length - 1) : 0;
  const color = backdrop?.colors[index] ?? DEFAULT_BACKDROP.colors[0];
  const setColor = (value: string) => {
    if (!backdrop) return;
    setBackdrop({ ...backdrop, colors: backdrop.colors.map((c, i) => (i === index ? value : c)) });
  };

  return (
    <aside
      className={`${sidePanelCss.sidePanelOpen} ${css.panel}`}
      aria-label={t('themeEditor.title')}
    >
      <div className={sidePanelCss.sidePanelHeader}>
        <span className={sidePanelCss.sidePanelTitle}>{t('themeEditor.title')}</span>
        <button
          type="button"
          className={sidePanelCss.sidePanelClose}
          onClick={close}
          aria-label={t('common.close')}
        >
          <XIcon size={16} />
        </button>
      </div>

      <div className={css.body}>
        <section className={css.section}>
          <label className={css.sectionTitle} htmlFor="theme-editor-name">
            {t('themeEditor.name')}
          </label>
          <input
            id="theme-editor-name"
            className={css.textInput}
            value={theme.name}
            maxLength={40}
            onChange={(e) => update({ name: e.target.value })}
            onBlur={(e) => {
              if (!e.target.value.trim()) {
                update({ name: t('settings.appearance.customTheme.newName', { n: 1 }) });
              }
            }}
          />
        </section>

        <section className={css.section}>
          <span className={css.sectionTitle}>{t('themeEditor.appearance')}</span>
          <div className={css.segmented} role="radiogroup" aria-label={t('themeEditor.appearance')}>
            {(['dark', 'light'] as const).map((value) => (
              <Tooltip key={value} content={t(`themeEditor.${value}`)}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === value}
                  aria-label={t(`themeEditor.${value}`)}
                  className={mode === value ? css.segmentActive : css.segment}
                  onClick={() => {
                    if (mode === value) return;
                    // A light or dark set of colours tinted by the gradient (or the accent).
                    const source = backdrop ?? {
                      ...DEFAULT_BACKDROP,
                      colors: [theme.colors.accent],
                    };
                    update({ colors: specFromBackdrop(source, value) });
                  }}
                >
                  {value === 'dark' ? (
                    <MoonIcon size={16} weight="fill" />
                  ) : (
                    <SunIcon size={16} weight="fill" />
                  )}
                </button>
              </Tooltip>
            ))}
          </div>
        </section>

        <section className={css.section}>
          <div className={css.toggleRow}>
            <span>{t('themeEditor.gradient')}</span>
            <Toggle
              checked={!!backdrop}
              ariaLabel={t('themeEditor.gradient')}
              onChange={(on) => {
                setSelected(0);
                if (on) setBackdrop(DEFAULT_BACKDROP);
                else update({ backdrop: undefined });
              }}
            />
          </div>
          {backdrop && (
            <div className={css.toggleRow}>
              <span>{t('themeEditor.matchColors')}</span>
              <Toggle
                checked={matchColors}
                ariaLabel={t('themeEditor.matchColors')}
                onChange={(on) => {
                  setMatchColors(on);
                  if (on) setBackdrop(backdrop, true);
                }}
              />
            </div>
          )}
        </section>

        {backdrop && (
          <section className={css.section}>
            <span className={css.sectionTitle}>{t('themeEditor.colors')}</span>
            <div
              className={css.strip}
              style={{ background: gradientOf({ ...backdrop, angle: 90 }) }}
            >
              {backdrop.colors.map((c, i) => (
                <button
                  // Colours can repeat, so their place is their identity.
                  key={i}
                  type="button"
                  className={i === index ? css.stopActive : css.stop}
                  style={{ backgroundColor: c }}
                  aria-label={t('themeEditor.colorNumber', { number: i + 1 })}
                  aria-pressed={i === index}
                  onClick={() => {
                    setSelected(i);
                    setHexText(null);
                  }}
                />
              ))}
            </div>
            <ColorPicker
              value={color}
              onChange={setColor}
              label={t('themeEditor.colorNumber', { number: index + 1 })}
              hueLabel={t('themeEditor.hue')}
            />
            <div className={css.hexRow}>
              <span className={css.hexSwatch} style={{ backgroundColor: color }} />
              <input
                className={css.hexInput}
                value={hexText ?? color}
                maxLength={7}
                spellCheck={false}
                aria-label={t('themeEditor.hex')}
                onChange={(e) => {
                  const next = e.target.value.startsWith('#')
                    ? e.target.value
                    : `#${e.target.value}`;
                  setHexText(next);
                  if (isHexColor(next)) setColor(next.toLowerCase());
                }}
                onBlur={() => setHexText(null)}
              />
              {backdrop.colors.length > 1 && (
                <Tooltip content={t('themeEditor.removeColor')}>
                  <button
                    type="button"
                    className={css.iconButton}
                    aria-label={t('themeEditor.removeColor')}
                    onClick={() => {
                      setBackdrop({
                        ...backdrop,
                        colors: backdrop.colors.filter((_, i) => i !== index),
                      });
                      setSelected(Math.max(0, index - 1));
                      setHexText(null);
                    }}
                  >
                    <MinusIcon size={16} />
                  </button>
                </Tooltip>
              )}
            </div>
            {backdrop.colors.length < MAX_BACKDROP_COLORS && (
              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  setBackdrop({ ...backdrop, colors: [...backdrop.colors, color] });
                  setSelected(backdrop.colors.length);
                  setHexText(null);
                }}
              >
                <PlusIcon size={14} weight="bold" /> {t('themeEditor.addColor')}
              </Button>
            )}

            <div className={css.control}>
              <span className={css.controlLabel}>
                {t('themeEditor.direction')}
                <span className={css.controlValue}>{backdrop.angle}°</span>
              </span>
              <Slider
                value={backdrop.angle}
                stops={ANGLES}
                defaultValue={DEFAULT_BACKDROP.angle}
                onChange={(angle) => setBackdrop({ ...backdrop, angle })}
                onDoubleClick={() => setBackdrop({ ...backdrop, angle: DEFAULT_BACKDROP.angle })}
                format={(value) => `${value}°`}
                labels={false}
                className={css.slider}
                aria-label={t('themeEditor.direction')}
              />
            </div>
            <div className={css.control}>
              <span className={css.controlLabel}>
                {t('themeEditor.intensity')}
                <span className={css.controlValue}>{backdrop.intensity}%</span>
              </span>
              <Slider
                value={backdrop.intensity}
                stops={INTENSITIES}
                defaultValue={DEFAULT_BACKDROP.intensity}
                onChange={(intensity) => setBackdrop({ ...backdrop, intensity })}
                onDoubleClick={() =>
                  setBackdrop({ ...backdrop, intensity: DEFAULT_BACKDROP.intensity })
                }
                format={(value) => `${value}%`}
                labels={false}
                className={css.slider}
                aria-label={t('themeEditor.intensity')}
              />
            </div>
          </section>
        )}

        <section className={css.section}>
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              setSelected(0);
              setHexText(null);
              setMatchColors(true);
              setBackdrop(
                {
                  colors: randomBackdropColors(),
                  angle: ANGLES[Math.floor(Math.random() * ANGLES.length)],
                  intensity: backdrop?.intensity ?? DEFAULT_BACKDROP.intensity,
                },
                true
              );
            }}
          >
            <DiceFiveIcon size={16} /> {t('themeEditor.surprise')}
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              setSelected(0);
              setHexText(null);
              setMatchColors(true);
              setBackdrop(DEFAULT_BACKDROP, true);
            }}
          >
            {t('themeEditor.reset')}
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={() => {
              const { blob, filename } = exportThemeFile(theme);
              void saveFile(blob, filename);
            }}
          >
            <DownloadSimpleIcon size={16} /> {t('themeEditor.export')}
          </Button>
          <Button variant="danger" size="md" onClick={remove}>
            <TrashIcon size={16} /> {t('themeEditor.delete')}
          </Button>
        </section>
      </div>

      <div className={css.footer}>
        <Button variant="primary" size="md" onClick={backToSettings}>
          {t('themeEditor.backToSettings')}
        </Button>
      </div>
    </aside>
  );
}
