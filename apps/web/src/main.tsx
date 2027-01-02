import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/app/queryClient';
import '@mudrix/design-tokens/tokens.css';
import { App } from './App';
import { SessionProvider } from '@/app/SessionProvider';
import { handleAuthCallbackPopup, loadCore } from '@/core/client';
import { loadClientConfig } from '@/client/config';
import { applyRequestedAddress } from '@/client/accounts';
import { registerNotificationServiceWorker } from '@/app/hooks/useNotifications';
import { installFileDropGuard } from '@/util/fileDrop';
import { installCompositionGuard } from '@/util/composition';
import { installContextMenuGuard } from '@/util/contextMenuGuard';
import { printConsoleWelcome } from '@/util/consoleWelcome';
import { installDesktopHooks } from '@/bridge/desktop';
import { bootstrapCefAccounts } from '@/bridge/cefBootstrap';
import { isSharePickerWindow } from '@/bridge/sharePicker';
import { ROUTER_BASENAME } from '@/util/publicUrl';
import { installLogCapture } from '@/util/appLog';

// Fonts (must be in .tsx, not in .css.ts - VE esbuild can't handle woff2)
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';

import '@/theme/reset.css';
import '@/theme/global.css';
import '@/theme/touch.css';

import { i18nReady } from '@/i18n';

const CHUNK_RELOAD_INTERVAL_MS = 60_000;
window.addEventListener('vite:preloadError', () => {
  // After an update the old files are gone from the server, and a reload fetches the new ones. Not
  // when the server can't be reached (that would replace a working app with an error page), and not
  // over and over.
  const last = Number(sessionStorage.getItem('chunk_reload_attempted'));
  if (Date.now() - last < CHUNK_RELOAD_INTERVAL_MS) return;
  void fetch(import.meta.env.BASE_URL, { method: 'HEAD', cache: 'no-store' }).then(
    (response) => {
      if (!response.ok) return;
      sessionStorage.setItem('chunk_reload_attempted', String(Date.now()));
      window.location.reload();
    },
    () => {}
  );
});

// A call the desktop app opened in the system browser: the desktop build, outside Tauri
const isBrowserCallWindow =
  import.meta.env.DESKTOP &&
  new URLSearchParams(location.search).get('window') === 'call' &&
  !('__TAURI_INTERNALS__' in window);

// config.json only feeds startup defaults (the homeserver list and featured communities); the
// fetch gives up after 1.5 s, so a missing or slow file costs at most that before the app starts.
// The desktop app's share picker window shows only the picker (it starts no client of its own)
if (isSharePickerWindow) {
  const root = document.getElementById('root');
  if (!root) throw new Error('Root element not found');
  void Promise.all([
    import('@/bridge/desktopApi'),
    import('@/app/features/calls/desktopPicker/SharePickerWindow'),
    i18nReady,
  ]).then(([{ desktopApi }, { SharePickerWindow }]) => {
    window.desktopAPI = desktopApi;
    installCompositionGuard();
    createRoot(root).render(
      <StrictMode>
        <SharePickerWindow />
      </StrictMode>
    );
  });
  // The browser's call window shows only the call, on the app's own client
} else if (isBrowserCallWindow) {
  installCompositionGuard();
  void Promise.all([
    import('@/app/features/calls/browserCall/BrowserCallWindow'),
    loadClientConfig(),
    i18nReady,
  ]).then(([{ startBrowserCallWindow }]) => startBrowserCallWindow());
  // The sign-in popup only hands its URL back and closes
} else if (!handleAuthCallbackPopup()) {
  // First, so the core's start and the lazy translations are in the logs
  installLogCapture();
  applyRequestedAddress();
  void loadCore();
  void registerNotificationServiceWorker();
  installDesktopHooks();
  installFileDropGuard();
  installCompositionGuard();
  installContextMenuGuard();
  printConsoleWelcome();

  const root = document.getElementById('root');
  if (!root) throw new Error('Root element not found');
  // Startup work must never hold first paint hostage to transport that a CEF hard
  // navigation can wedge (#437): config and translations degrade to their fallbacks.
  const renderAfter = <T,>(work: Promise<T>, ms: number): Promise<T | void> =>
    Promise.race([work, new Promise<void>((resolve) => setTimeout(resolve, ms))]);
  // The CEF account import (#436) must land before anything enumerates accounts.
  // It owns its 3.5 s total deadline and resolves with no post-deadline mutation,
  // so await it outright — racing it here rendered under a late import.
  void Promise.all([
    renderAfter(loadClientConfig(), 2000),
    renderAfter(i18nReady, 2000),
    bootstrapCefAccounts(),
  ]).then(() =>
    createRoot(root).render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <SessionProvider>
            <BrowserRouter basename={ROUTER_BASENAME}>
              <App />
            </BrowserRouter>
          </SessionProvider>
        </QueryClientProvider>
      </StrictMode>
    )
  );
}
