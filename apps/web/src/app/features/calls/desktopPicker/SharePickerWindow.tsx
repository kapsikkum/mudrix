import { useEffect } from 'react';
import { useAtomValue } from 'jotai';
import { emit } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { customThemesAtom, effectiveThemeAtom } from '@/app/store/atoms';
import { THEMES, DEFAULT_THEME } from '@/theme/themes.css';
import {
  applyCustomThemeVars,
  isCustomThemeName,
  isLightTheme,
  resolveCustomTheme,
  resolveThemeColors,
  setCustomThemeRegistry,
} from '@/theme/customThemes';
import { SHARE_PICKER_EVENT } from '@/bridge/sharePicker';
import { useSourcePicker } from './useSourcePicker';
import * as css from './DesktopSourcePicker.css';

/** The desktop app's picker window: only the picker, in the app's theme */
export function SharePickerWindow() {
  const theme = useAtomValue(effectiveThemeAtom);
  const customThemes = useAtomValue(customThemesAtom);
  setCustomThemeRegistry(customThemes);
  const picker = useSourcePicker((choice) => {
    void emit(SHARE_PICKER_EVENT, choice).finally(() => void getCurrentWindow().close());
  });
  const { load, finish } = picker;

  useEffect(() => {
    const custom = isCustomThemeName(theme);
    const themeClass = custom
      ? THEMES[isLightTheme(theme) ? 'Ethereal' : DEFAULT_THEME]
      : (THEMES[theme] ?? THEMES[DEFAULT_THEME]);
    Object.values(THEMES).forEach((cls) => document.documentElement.classList.remove(cls));
    document.documentElement.classList.add(themeClass);
    applyCustomThemeVars(
      custom ? resolveThemeColors(theme) : null,
      custom ? resolveCustomTheme(theme)?.backdrop : null
    );
  }, [theme, customThemes]);

  useEffect(() => load(), [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') finish(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <div className={css.window}>
      <div className={css.windowBody}>{picker.body}</div>
      <div className={css.windowFooter}>{picker.footer}</div>
    </div>
  );
}
