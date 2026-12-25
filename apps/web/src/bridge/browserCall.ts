/**
 * Calls in the system browser, for the desktop app where the webview has no WebRTC (WebKitGTK
 * builds without it). The app opens the call page in the browser (src/browser_call.rs), which runs
 * the call with the app's own core; here a stand-in keeps the call's controls and state in sync.
 */
import { invoke } from '@tauri-apps/api/core';
import type { MudrixClient } from '@mudrix/core';
import type { ActiveCall } from '@/call/activeCall';
import type {
  AudioProcessing,
  CallConnectionStats,
  CallErrorKind,
  CallSnapshot,
  DeviceKind,
  JoinOptions,
  LeaveReason,
} from '@/call/media';
import type { ScreenShareSettings } from '@/call/screenShareQuality';
import {
  STORAGE_KEY_CALL_SERVER,
  STORAGE_KEY_CALL_SHOW_REACTIONS,
  STORAGE_KEY_CALL_USER_AUDIO,
  STORAGE_KEY_CALL_VOLUMES,
  STORAGE_KEY_CUSTOM_THEMES,
  STORAGE_KEY_DEAFENED,
  STORAGE_KEY_DEVELOPER_MODE,
  STORAGE_KEY_KEYBINDS,
  STORAGE_KEY_LANGUAGE,
  STORAGE_KEY_MESSAGE_LAYOUT,
  STORAGE_KEY_MESSAGE_LAYOUT_MOBILE,
  STORAGE_KEY_MIC_MUTED,
  STORAGE_KEY_PREFERENCES,
  STORAGE_KEY_SHARE_SCREEN_AUDIO,
  STORAGE_KEY_THEME,
  STORAGE_KEY_WATCH_VOLUME,
  STORAGE_KEY_YOUTUBE_CONSENT,
} from '@/const/storageKeys';
import { isDesktop } from './desktop';
import { onDesktopEvent } from './desktopApi';

const OPEN_TIMEOUT_MS = 90_000;
const LEAVE_TIMEOUT_MS = 5_000;

/**
 * Settings the call page takes from the app: the browser keeps its own storage. Not the chosen
 * devices, whose IDs are different in every browser.
 */
const SHARED_SETTINGS = [
  STORAGE_KEY_THEME,
  STORAGE_KEY_CUSTOM_THEMES,
  STORAGE_KEY_MESSAGE_LAYOUT,
  STORAGE_KEY_MESSAGE_LAYOUT_MOBILE,
  STORAGE_KEY_PREFERENCES,
  STORAGE_KEY_KEYBINDS,
  STORAGE_KEY_LANGUAGE,
  STORAGE_KEY_DEVELOPER_MODE,
  STORAGE_KEY_MIC_MUTED,
  STORAGE_KEY_DEAFENED,
  STORAGE_KEY_CALL_SERVER,
  STORAGE_KEY_CALL_USER_AUDIO,
  STORAGE_KEY_CALL_VOLUMES,
  STORAGE_KEY_CALL_SHOW_REACTIONS,
  STORAGE_KEY_SHARE_SCREEN_AUDIO,
  STORAGE_KEY_WATCH_VOLUME,
  STORAGE_KEY_YOUTUBE_CONSENT,
];

/**
 * Whether this webview can run a call itself: WebRTC, and the encoded-frame access encrypted calls
 * need (what livekit-client's isE2EESupported checks, without loading the call code here)
 */
export const webviewCanCall =
  typeof RTCPeerConnection !== 'undefined' &&
  (typeof (window as { RTCRtpScriptTransform?: unknown }).RTCRtpScriptTransform !== 'undefined' ||
    (typeof RTCRtpSender !== 'undefined' &&
      'createEncodedStreams' in (RTCRtpSender.prototype as object)));

/** Calls can be opened in the browser: the desktop app, in a webview that can't make them */
export const browserCallsAvailable = isDesktop && !webviewCanCall;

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

/** What the desktop shell adds: the page connected, or its connection closed */
type Incoming = CallWindowMessage | { type: 'connected' } | { type: 'closed' };

function sharedSettings(): Record<string, string> {
  const settings: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    // Settings per account are stored as `<key>::<user ID>`
    if (!key || !SHARED_SETTINGS.some((k) => key === k || key.startsWith(`${k}::`))) continue;
    const value = localStorage.getItem(key);
    if (value !== null) settings[key] = value;
  }
  return settings;
}

/** The call as the app sees it while it runs in the browser */
export class BrowserCall implements ActiveCall {
  readonly inBrowser = true;
  onNotice?: ActiveCall['onNotice'];
  // The soundboard plays in the browser, where the call's audio is
  soundboardEnabled: () => boolean = () => false;
  soundboardVolume: () => number = () => 0;
  soundboardMuted: (userId: string) => boolean = () => false;
  soundboardAllowed: ActiveCall['soundboardAllowed'] = null;
  onSoundboardPlay: ActiveCall['onSoundboardPlay'] = null;
  onSoundboardEnd: ActiveCall['onSoundboardEnd'] = null;
  private snapshot: CallSnapshot;
  private listeners = new Set<() => void>();
  private replies = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();
  private nextId = 1;
  private opened = false;
  private stopListening: (() => void) | null = null;
  private openTimer?: ReturnType<typeof setTimeout>;
  private finished = false;

  constructor(
    private readonly client: MudrixClient,
    readonly roomId: string
  ) {
    this.snapshot = {
      roomId,
      phase: 'joining',
      error: null,
      errorKind: null,
      encrypted: false,
      microphone: false,
      camera: false,
      deafened: false,
      screenshare: false,
      screenShareFps: 30,
      handRaised: false,
      pushToTalk: false,
      participants: [],
      ring: null,
      status: 'joiningMedia',
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private patch(change: Partial<CallSnapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach((listener) => listener());
  }

  private finish(change: Partial<CallSnapshot> = { phase: 'left' }) {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.openTimer);
    this.stopListening?.();
    this.stopListening = null;
    this.replies.forEach(({ reject }) => reject(new Error('the call ended')));
    this.replies.clear();
    this.patch(change);
  }

  private fail(kind: CallErrorKind, message: string) {
    void invoke('browser_call_close').catch(() => {});
    this.finish({ phase: 'error', errorKind: kind, error: message });
  }

  private onMessage(message: Incoming) {
    if (this.finished) return;
    switch (message.type) {
      case 'connected':
        clearTimeout(this.openTimer);
        break;
      case 'snapshot':
        if (message.snapshot.phase === 'left' || message.snapshot.phase === 'error') {
          void invoke('browser_call_close').catch(() => {});
          this.finish(message.snapshot);
        } else {
          this.patch(message.snapshot);
        }
        break;
      case 'reply': {
        const reply = this.replies.get(message.id);
        this.replies.delete(message.id);
        if (message.error) reply?.reject(new Error(message.error));
        else reply?.resolve();
        break;
      }
      case 'ended':
      case 'closed':
        this.finish();
        break;
    }
  }

  private send(message: AppMessage) {
    return invoke('browser_call_send', { message });
  }

  /** Runs a method of the call in the browser; nothing to do before the page is opened */
  private command(method: string, ...args: unknown[]): Promise<void> {
    if (this.finished || !this.opened) return Promise.resolve();
    const id = this.nextId++;
    return new Promise<void>((resolve, reject) => {
      this.replies.set(id, { resolve, reject });
      this.send({ type: 'command', id, method, args }).catch((error: unknown) => {
        this.replies.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }

  async join(options: JoinOptions) {
    this.stopListening = onDesktopEvent<Incoming>('browser-call', (message) =>
      this.onMessage(message)
    );
    const request: BrowserCallRequest = {
      roomId: this.roomId,
      voiceOnly: !options.video,
      ring: options.ring,
      settings: sharedSettings(),
    };
    try {
      await invoke('browser_call_open', { client: await this.client.ready, request });
    } catch (error) {
      this.fail('browser', String(error));
      return;
    }
    if (this.finished) return;
    this.opened = true;
    this.openTimer = setTimeout(
      () => this.fail('browser', 'The call window did not open'),
      OPEN_TIMEOUT_MS
    );
  }

  showWindow() {
    void this.send({ type: 'focus' }).catch(() => {});
  }

  async leave(reason: LeaveReason = 'hangup') {
    if (this.finished) return;
    const left = this.command('leave', reason).catch(() => {});
    this.finish();
    await Promise.race([left, new Promise((resolve) => setTimeout(resolve, LEAVE_TIMEOUT_MS))]);
    await invoke('browser_call_close').catch(() => {});
  }

  getStats = (): Promise<CallConnectionStats[]> => Promise.resolve([]);
  ringAgain = () => this.command('ringAgain');
  setStreamVolume = (userId: string, volume: number) =>
    void this.command('setStreamVolume', userId, volume);
  setMicrophone = (enabled: boolean) => this.command('setMicrophone', enabled);
  setPushToTalk = (enabled: boolean) => void this.command('setPushToTalk', enabled);
  setTransmitting = (transmitting: boolean) => void this.command('setTransmitting', transmitting);
  setInputVolume = (volume: number) => this.command('setInputVolume', volume);
  setAudioProcessing = (processing: AudioProcessing) =>
    this.command('setAudioProcessing', processing);
  setOutputVolume = (volume: number) => void this.command('setOutputVolume', volume);
  sendReaction = (emoji: string, name: string) => this.command('sendReaction', emoji, name);
  setHandRaised = (raised: boolean) => this.command('setHandRaised', raised);
  setDeafened = (deafened: boolean) => this.command('setDeafened', deafened);
  setCamera = (enabled: boolean) => this.command('setCamera', enabled);
  setScreenShare = (enabled: boolean, settings?: ScreenShareSettings) =>
    this.command('setScreenShare', enabled, settings);
  setScreenShareQuality = (settings: ScreenShareSettings) =>
    this.command('setScreenShareQuality', settings);
  getActiveDevice = (_kind: DeviceKind): string | undefined => undefined;
  switchDevice = (kind: DeviceKind, deviceId: string) =>
    this.command('switchDevice', kind, deviceId);
  startAudio = () => this.command('startAudio');
  setUserVolume = (userId: string, volume: number) =>
    void this.command('setUserVolume', userId, volume);
  setUserMuted = (userId: string, muted: boolean) =>
    void this.command('setUserMuted', userId, muted);
  setWatchingScreen = (identity: string, watch: boolean) =>
    void this.command('setWatchingScreen', identity, watch);
  setCameraHidden = (identity: string, hidden: boolean) =>
    void this.command('setCameraHidden', identity, hidden);
  playSound = (
    url: string,
    shortcode: string,
    emoji?: string | null,
    info?: { name?: string; mimetype?: string; durationMs?: number }
  ) => this.command('playSound', url, shortcode, emoji, info);
  prefetchSound = (url: string) => void this.command('prefetchSound', url);
  stopSounds = () => void this.command('stopSounds');
  sendData = (topic: string, payload: unknown) => this.command('sendData', topic, payload);
  onData = () => () => undefined;
}
