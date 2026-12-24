import type { CallMedia } from './media';

/**
 * The running call as the app drives it: the call's own media here, or, in the desktop app where the
 * webview has no WebRTC, a call running in the system browser (bridge/browserCall.ts).
 */
export type ActiveCall = { [K in keyof CallMedia]: CallMedia[K] } & {
  /** The call runs in the browser: its sounds and media are there, not here */
  readonly inBrowser?: boolean;
  /** Brings the browser's call window to the front */
  showWindow?(): void;
};
