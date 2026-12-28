import { useEffect, useLayoutEffect } from 'react';
import { Navigate, Routes, Route, useLocation } from 'react-router-dom';
import { useAtomValue } from 'jotai';
import {
  effectiveThemeAtom,
  customThemesAtom,
  themedAppIconAtom,
  uiZoomAtom,
  messageSendAnimationAtom,
  timeFormatAtom,
  dateFormatAtom,
  emojiStyleAtom,
  emojiOnlySizeAtom,
  useSystemAccentAtom,
  alignOwnRightAtom,
} from '@/app/store/atoms';
import { useSystemAccent } from '@/app/hooks/useSystemAccent';
import { useSystemHour12 } from '@/app/hooks/useSystemHour12';
import { withAccent } from '@/theme/themeTokens';
import { setDisplayFormats } from '@/util/format';
import { applyEmojiOnlySize, applyEmojiStyle } from '@/util/emojiStyle';
import { THEMES, DEFAULT_THEME, baseLogoClass } from '@/theme/themes.css';
import {
  applyCustomThemeVars,
  isCustomThemeName,
  isLightTheme,
  resolveCustomTheme,
  resolveThemeColors,
  resolveThemeTokens,
  setCustomThemeRegistry,
} from '@/theme/customThemes';
import { WelcomePage } from '@/app/pages/auth/WelcomePage';
import { ClientLayout } from '@/app/pages/client/ClientLayout';
import { RequireAuth } from '@/app/features/auth/RequireAuth';
import { ErrorBoundary } from '@/app/components/ErrorBoundary/ErrorBoundary';
import { useReducedMotionSync } from '@/app/hooks/useReducedMotion';
import { useChatDisplaySync } from '@/app/hooks/useChatDisplaySync';
import { useUiDensitySync } from '@/app/hooks/useUiDensitySync';
import { useMessageLayout } from '@/app/hooks/useMessageLayout';
import { useLinkContextMenu } from '@/app/hooks/useLinkContextMenu';
import { STORAGE_KEY_PENDING_LINK } from '@/const/storageKeys';

function MatrixToLink() {
  const { hash } = useLocation();
  if (hash) sessionStorage.setItem(STORAGE_KEY_PENDING_LINK, hash);
  return <Navigate to="/" replace />;
}

export function App() {
  const theme = useAtomValue(effectiveThemeAtom);
  const customThemes = useAtomValue(customThemesAtom);
  const useSystemAccentPref = useAtomValue(useSystemAccentAtom);
  const systemAccent = useSystemAccent(useSystemAccentPref && theme === 'Carbon');
  const themedAppIcon = useAtomValue(themedAppIconAtom);
  const uiZoom = useAtomValue(uiZoomAtom);
  const messageSendAnimation = useAtomValue(messageSendAnimationAtom);
  const messageLayout = useMessageLayout();
  const alignOwnRight = useAtomValue(alignOwnRightAtom);
  const timeFormat = useAtomValue(timeFormatAtom);
  const dateFormat = useAtomValue(dateFormatAtom);
  // On desktop, 'auto' follows the system's 12/24-hour choice, which the webview can't see
  const systemHour12 = useSystemHour12();
  const emojiStyle = useAtomValue(emojiStyleAtom);
  const emojiOnlySize = useAtomValue(emojiOnlySizeAtom);
  // Synchronous on purpose: descendants resolve custom themes by name during the same render pass.
  setCustomThemeRegistry(customThemes);
  setDisplayFormats(timeFormat, dateFormat, systemHour12);
  useReducedMotionSync();
  useChatDisplaySync();
  useUiDensitySync();
  useLinkContextMenu();

  useLayoutEffect(() => {
    const root = document.documentElement;
    // Everything takes its new colours at once instead of fading there at its own speed.
    root.toggleAttribute('data-theme-switching', true);
    // A custom theme sits on top of a built-in light or dark base class.
    const custom = isCustomThemeName(theme);
    const themeClass = custom
      ? THEMES[isLightTheme(theme) ? 'Ethereal' : DEFAULT_THEME]
      : (THEMES[theme] ?? THEMES[DEFAULT_THEME]);
    Object.values(THEMES).forEach((cls) => cls !== themeClass && root.classList.remove(cls));
    root.classList.add(themeClass);
    // Carbon can take the operating system's accent colour.
    const accented = theme === 'Carbon' && systemAccent !== null;
    applyCustomThemeVars(
      accented
        ? withAccent(resolveThemeColors(theme), systemAccent)
        : custom
          ? resolveThemeColors(theme)
          : null,
      custom ? resolveCustomTheme(theme)?.backdrop : null
    );
    root.setAttribute('data-theme-name', theme);
    const { color } = resolveThemeTokens(theme);
    window.desktopAPI?.setTitleBarTheme?.(color.bgPrimary, color.textPrimary);
    // Computes the new styles while transitions are off.
    void getComputedStyle(root).color;
    const frame = requestAnimationFrame(() => root.removeAttribute('data-theme-switching'));
    return () => cancelAnimationFrame(frame);
  }, [theme, customThemes, systemAccent]);

  useEffect(() => {
    const zoom = Number.isFinite(uiZoom) ? Math.min(Math.max(uiZoom, 75), 150) : 100;
    document.documentElement.style.fontSize = zoom === 100 ? '' : `${(16 * zoom) / 100}px`;
  }, [uiZoom]);

  useEffect(() => {
    document.documentElement.toggleAttribute('data-compact-layout', messageLayout === 'compact');
    document.documentElement.toggleAttribute('data-bubble-layout', messageLayout === 'classic');
    document.documentElement.toggleAttribute(
      'data-own-right',
      messageLayout === 'classic' && alignOwnRight
    );
  }, [messageLayout, alignOwnRight]);

  useEffect(() => {
    document.documentElement.toggleAttribute('data-no-send-anim', !messageSendAnimation);
  }, [messageSendAnimation]);

  useEffect(() => {
    applyEmojiStyle(emojiStyle);
  }, [emojiStyle]);

  useEffect(() => {
    applyEmojiOnlySize(emojiOnlySize);
  }, [emojiOnlySize]);

  useEffect(() => {
    document.documentElement.classList.toggle(baseLogoClass, !themedAppIcon);
  }, [themedAppIcon]);

  return (
    <ErrorBoundary>
      <Routes>
        {/* Public. `*`, not `:homeserver`, so a link may carry a scheme (`/welcome/http://host:6167`). */}
        <Route path="/welcome/*" element={<WelcomePage />} />
        <Route path="/to" element={<MatrixToLink />} />

        {/* Protected client routes */}
        <Route
          path="/*"
          element={
            <RequireAuth>
              <ClientLayout />
            </RequireAuth>
          }
        />
      </Routes>
    </ErrorBoundary>
  );
}
