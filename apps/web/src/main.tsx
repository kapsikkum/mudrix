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
import { registerNotificationServiceWorker } from '@/app/hooks/useNotifications';
import { installNativeAppHooks } from '@/util/nativeApp';
import { installFileDropGuard } from '@/util/fileDrop';
import { installCompositionGuard } from '@/util/composition';
import { installDesktopHooks } from '@/bridge/desktop';
import { ROUTER_BASENAME } from '@/util/publicUrl';

// Fonts (must be in .tsx, not in .css.ts - VE esbuild can't handle woff2)
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';

import '@/theme/reset.css';
import '@/theme/global.css';
import '@/theme/touch.css';

import { i18nReady } from '@/i18n';

window.addEventListener('vite:preloadError', () => {
  if (!sessionStorage.getItem('chunk_reload_attempted')) {
    sessionStorage.setItem('chunk_reload_attempted', '1');
    window.location.reload();
  }
});
window.addEventListener('load', () => sessionStorage.removeItem('chunk_reload_attempted'));

// config.json only feeds startup defaults (the homeserver list and featured communities); the
// fetch gives up after 1.5 s, so a missing or slow file costs at most that before the app starts.

// The sign-in popup only hands its URL back and closes
if (!handleAuthCallbackPopup()) {
  void loadCore();
  void registerNotificationServiceWorker();
  installNativeAppHooks();
  installDesktopHooks();
  installFileDropGuard();
  installCompositionGuard();

  const root = document.getElementById('root');
  if (!root) throw new Error('Root element not found');
  void Promise.all([loadClientConfig(), i18nReady]).then(() =>
    createRoot(root).render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter basename={ROUTER_BASENAME}>
            <SessionProvider>
              <App />
            </SessionProvider>
          </BrowserRouter>
        </QueryClientProvider>
      </StrictMode>
    )
  );
}
