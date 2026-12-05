import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '@mudrix/design-tokens/tokens.css';
import { App } from './App';
import { SessionProvider } from '@/app/SessionProvider';
import { handleAuthCallbackPopup, loadCore } from '@/core/client';
import { loadClientConfig } from '@/client/config';
import { registerNotificationServiceWorker } from '@/app/hooks/useNotifications';
import { installNativeAppHooks } from '@/util/nativeApp';
import { installFileDropGuard } from '@/util/fileDrop';
import { installDesktopHooks } from '@/bridge/desktop';
import { ROUTER_BASENAME } from '@/util/publicUrl';

// Fonts (must be in .tsx, not in .css.ts - VE esbuild can't handle woff2)
import '@fontsource/roboto/400.css';
import '@fontsource/roboto/500.css';
import '@fontsource/roboto/700.css';

import '@/theme/reset.css';
import '@/theme/global.css';
import '@/theme/touch.css';

import '@/i18n';

window.addEventListener('vite:preloadError', () => {
  if (!sessionStorage.getItem('chunk_reload_attempted')) {
    sessionStorage.setItem('chunk_reload_attempted', '1');
    window.location.reload();
  }
});
window.addEventListener('load', () => sessionStorage.removeItem('chunk_reload_attempted'));

// config.json only feeds startup defaults (the homeserver list and featured communities), but a
// hanging fetch must not leave the static logo up: the app starts after this short wait, and a
// fetch that finishes later still fills in the config for the screens that read it.
const CONFIG_WAIT_MS = 1500;

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 2,
      refetchOnWindowFocus: false,
    },
  },
});

// The sign-in popup only hands its URL back and closes
if (!handleAuthCallbackPopup()) {
  void loadCore();
  void registerNotificationServiceWorker();
  installNativeAppHooks();
  installDesktopHooks();
  installFileDropGuard();

  const root = document.getElementById('root');
  if (!root) throw new Error('Root element not found');
  void Promise.race([
    loadClientConfig(),
    new Promise<void>((resolve) => window.setTimeout(resolve, CONFIG_WAIT_MS)),
  ]).then(() =>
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
