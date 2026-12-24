/**
 * Calls in the system browser, for the desktop app where the webview has no WebRTC (WebKitGTK
 * builds without it). The app opens the call page in the browser (src/browser_call.rs), which runs
 * the call with the app's own core; the app keeps the call's controls and state in sync.
 */
import type { CallSnapshot } from '@/call/media';

/** What the app hands the call page when it connects */
export interface BrowserCallRequest {
  roomId: string;
  voiceOnly: boolean;
  ring: boolean;
  settings: Record<string, string>;
}

/** From the call page to the app */
export type CallWindowMessage =
  | { type: 'snapshot'; snapshot: CallSnapshot }
  | { type: 'reply'; id: number; error?: string }
  | { type: 'ended' };

/** From the app to the call page */
export type AppMessage =
  { type: 'command'; id: number; method: string; args: unknown[] } | { type: 'focus' };
