/** `@mudrix/core` in the desktop app: the core runs natively in the Tauri process */
import { Channel, invoke } from '@tauri-apps/api/core';
import { dispatchEvent, ensure, setTransport, withTimeout } from './runtime';
import { frame, unframe } from './framing';

export * from './api.gen';

/** The native side only resets the old page's objects and swaps the event channel, so
 * a connect that takes longer than this is wedged, not slow (#437) */
const CONNECT_TIMEOUT_MS = 3000;

setTransport(async () => {
  const events = new Channel<string>();
  events.onmessage = (message) => {
    const split = message.indexOf(':');
    dispatchEvent(Number(message.slice(0, split)), message.slice(split + 1));
  };
  // Also drops whatever a previous page load left behind. Bounded: on CEF
  // hard-navigation documents this invoke can pend forever, and every core call
  // waits on it, so a timeout here fails the connect (retryable) instead of
  // leaving the app on its loading screen.
  await withTimeout(invoke('rpc_connect', { events }), CONNECT_TIMEOUT_MS, 'core connect');
  return {
    async call(method, self, args) {
      return unframe(await invoke<ArrayBuffer>('rpc_call', frame(method, self, args)));
    },
    release: (handle) => void invoke('rpc_release', { handle }).catch(() => {}),
    // Acknowledged form: `rpc_release` returns only after the native side removed the
    // handle, so awaiting the invoke is awaiting that removal — not just dispatch.
    releaseAsync: async (handle) => {
      await invoke('rpc_release', { handle });
    },
    cancel: (listener) => void invoke('rpc_cancel', { listener }).catch(() => {}),
  };
});

/** Attaches to the core; every call also waits for it */
export default function init(): Promise<void> {
  return ensure();
}
