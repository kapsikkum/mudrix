import {
  AudioPresets,
  ConnectionState,
  DisconnectReason,
  Encryption_Type,
  LocalVideoTrack,
  Room as LivekitRoom,
  RoomEvent,
  Track,
  VideoPresets,
  type AudioCaptureOptions,
  type LocalAudioTrack,
  type Participant,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type RoomOptions,
  type ScreenShareCaptureOptions,
  type VideoEncoding,
  isE2EESupported,
  version as livekitVersion,
  type TrackPublishOptions,
} from 'livekit-client';
import E2EEWorker from 'livekit-client/e2ee-worker?worker';
import type {
  CallEvent,
  CallMember,
  CallSession,
  CallStatus,
  MediaState,
  Subscription,
  MudrixClient,
} from '@mudrix/core';
import { createMicAudioContext, DENOISE_SAMPLE_RATE } from './denoise/denoise';
import { MicProcessor } from './micProcessor';
import { MatrixKeyProvider } from './keyProvider';
import {
  LEGACY_SOUNDBOARD_TOPIC,
  SOUNDBOARD_TOPIC,
  SoundboardPlayer,
  legacyPlayFromPayload,
  legacySoundboardPayload,
  parseSoundboardPlay,
  soundboardPayload,
  type SoundboardPlay,
} from './soundboard';
import { mudrixKey, upstreamKey } from '@/util/namespace';
import { screenShareSettings, type ScreenShareSettings } from './screenShareQuality';

export type CallPhase = 'joining' | 'joined' | 'left' | 'error';
export type RingState = 'ringing' | 'declined' | 'unanswered';
export type CallErrorKind =
  | 'noSfu'
  | 'unsupported'
  | 'unsupportedEncryption'
  | 'auth'
  | 'connection'
  | 'membership'
  | 'timeout'
  | 'disconnected'
  | 'replaced'
  | 'removed'
  | 'browser'
  | 'unknown';
export type { CallStatus };
export type LeaveReason = 'hangup' | 'switch' | 'unload' | 'signedOut' | 'alone';
export type DeviceKind = 'audioinput' | 'videoinput' | 'audiooutput';
export type PreferredDevices = Partial<Record<DeviceKind, string>>;

/** Something that can show a track: `track.attach(videoElement)` */
export interface TrackHandle {
  attach(element: HTMLMediaElement): HTMLMediaElement;
  detach(element: HTMLMediaElement): HTMLMediaElement;
  /** Sender or receiver stats, for the stream's resolution and frame rate */
  getRTCStatsReport(): Promise<RTCStatsReport | undefined>;
  readonly mediaStreamTrack: MediaStreamTrack;
}

export interface CallParticipant {
  identity: string;
  userId: string;
  deviceId: string;
  isLocal: boolean;
  /** Connected to the SFU (not just announced in the room) */
  connected: boolean;
  speaking: boolean;
  audioMuted: boolean;
  camera: TrackHandle | null;
  screen: TrackHandle | null;
  /** Shares a screen, watched or not */
  screenShared: boolean;
  /** Publishes a camera, even if hidden here */
  cameraShared: boolean;
  /** The shared screen carries audio */
  screenAudio: boolean;
  /** Volume of their screen's audio, 0-1 */
  streamVolume: number;
  watchingScreen: boolean;
  /** Their media can't be decrypted: no or a wrong key so far */
  keyMissing: boolean;
  /** In the call by their membership, but never showed up on the SFU: a client that vanished */
  stale: boolean;
  /** Who watches our own screen share (user IDs) */
  screenWatchers: string[];
  cameraHidden: boolean;
  volume: number;
  locallyMuted: boolean;
  handRaised: boolean;
  /** An emoji they just sent, shown for a few seconds */
  reaction: string | null;
}

/** One entry of an RTCStatsReport (id and type are always set). */
export type CallStatsEntry = { id: string; type: string } & Record<string, unknown>;

/** The WebRTC stats of one call-server connection. */
export interface CallConnectionStats {
  server: string | null;
  publisher: CallStatsEntry[];
  subscriber: CallStatsEntry[];
}

export interface CallSnapshot {
  roomId: string;
  phase: CallPhase;
  error: string | null;
  /** `noSfu` (no call server), `auth` (no token), `connection`, `membership` or `unknown` */
  errorKind: CallErrorKind | null;
  encrypted: boolean;
  microphone: boolean;
  camera: boolean;
  deafened: boolean;
  screenshare: boolean;
  /** Frame rate of our own screen share (30 unless 60 was picked) */
  screenShareFps: number;
  handRaised: boolean;
  pushToTalk: boolean;
  participants: CallParticipant[];
  ring: RingState | null;
  status: CallStatus;
}

/**
 * Background noise filtering: `standard` is the browser's own noise suppression, `enhanced` the
 * RNNoise filter (crates/denoise) in an AudioWorklet instead
 */
export type NoiseFilter = 'off' | 'standard' | 'enhanced';

/** What happens to the microphone before the call hears it */
export interface AudioProcessing {
  noiseFilter: NoiseFilter;
  echoCancellation: boolean;
  autoGainControl: boolean;
}

const DEFAULT_AUDIO_PROCESSING: AudioProcessing = {
  noiseFilter: 'standard',
  echoCancellation: true,
  autoGainControl: true,
};

/** The capture constraints the browser applies for this processing */
function captureProcessing(processing: AudioProcessing) {
  return {
    noiseSuppression: processing.noiseFilter === 'standard',
    echoCancellation: processing.echoCancellation,
    autoGainControl: processing.autoGainControl,
  };
}

export interface JoinOptions {
  video: boolean;
  microphone: boolean;
  deafened: boolean;
  devices: PreferredDevices;
  audioProcessing?: AudioProcessing;
  pushToTalk: boolean;
  inputVolume: number;
  outputVolume: number;
  /** Notify the others when nobody is in the call yet (rings in direct chats) */
  ring: boolean;
  serviceUrl?: string;
}

export type DataListener = (topic: string, payload: unknown, from: string) => void;

interface Connection {
  serviceUrl: string;
  room: LivekitRoom;
  publisher: boolean;
  worker?: Worker;
  keyProvider?: MatrixKeyProvider;
  sfuUrl: string;
  alias: string;
}

class CallError extends Error {
  constructor(
    readonly kind: CallErrorKind,
    message: string
  ) {
    super(message);
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

function errorText(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return name && name !== 'Error' ? `${name}: ${messageOf(error)}` : messageOf(error);
}

function printCallLog(line: string) {
  // eslint-disable-next-line no-console
  console.info(line);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const pendingLeaves = new Set<Promise<unknown>>();
const LEAVE_WAIT_MS = 5000;

/** Once the calls left here have told the server (or after a few seconds) */
export function leavesSettled(): Promise<unknown> {
  return Promise.race([Promise.allSettled([...pendingLeaves]), sleep(LEAVE_WAIT_MS)]);
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function waitForNetwork(): Promise<void> {
  if (navigator.onLine) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.removeEventListener('online', done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, 5000);
    window.addEventListener('online', done);
  });
}

const SCREEN_SHARE: ScreenShareCaptureOptions = {
  audio: { restrictOwnAudio: true } as AudioCaptureOptions,
  systemAudio: 'include',
};

const DEFAULT_SCREEN_SHARE = screenShareSettings({ size: '1080', fps: 30, mbps: null }, true);

/** Up to 30 fps a share is sent for reading, at 60 for watching */
const isMotion = ({ fps }: ScreenShareSettings) => fps >= 60;
const screenShareHint = (settings: ScreenShareSettings) =>
  isMotion(settings) ? 'motion' : 'detail';
const screenShareEncoding = ({ fps, mbps }: ScreenShareSettings): VideoEncoding => ({
  maxBitrate: mbps * 1_000_000,
  maxFramerate: fps,
  priority: 'medium',
});
const screenShareDegradation = (settings: ScreenShareSettings) =>
  isMotion(settings) ? 'maintain-framerate' : 'maintain-resolution';
const screenSharePublishOptions = (settings: ScreenShareSettings): TrackPublishOptions => ({
  source: Track.Source.ScreenShare,
  screenShareEncoding: screenShareEncoding(settings),
  degradationPreference: screenShareDegradation(settings),
  simulcast: false,
});
const screenShareConstraints = ({ maxHeight, fps, cursor }: ScreenShareSettings) =>
  ({
    frameRate: { ideal: fps },
    ...(maxHeight ? { height: { max: maxHeight } } : {}),
    cursor: cursor ? 'always' : 'never',
  }) as MediaTrackConstraints;
const SUBSCRIBE_RETRY_MS = 5000;
const STALE_MEMBER_MS = 20_000;
const ENCRYPTION_LOG_MS = 10_000;
const REACTION_VISIBLE_MS = 3000;
const NEW_JOINER_MIC_WINDOW_MS = 2000;
const KEY_CHECK_MS = 2000;
/** A press can arrive twice on the same topic (a retransmit): play it once. */
const SOUNDBOARD_DUPLICATE_MS = 700;
/** The old topic can arrive after the standard one a press was already heard on. */
const LEGACY_AFTER_STANDARD_MS = 10_000;
/** The most senders whose recent presses are remembered for deduplication. */
const SOUNDBOARD_SEEN_LIMIT = 200;

function roomOptions(
  devices: PreferredDevices,
  processing: AudioProcessing,
  e2ee?: { keyProvider: MatrixKeyProvider; worker: Worker }
): RoomOptions {
  return {
    adaptiveStream: true,
    dynacast: true,
    stopLocalTrackOnUnpublish: true,
    publishDefaults: {
      dtx: true,
      red: false,
      audioPreset: AudioPresets.music,
      videoCodec: 'vp8',
      backupCodec: { codec: 'vp8' },
      videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360],
      screenShareEncoding: screenShareEncoding(DEFAULT_SCREEN_SHARE),
      stopMicTrackOnMute: false,
    },
    videoCaptureDefaults: {
      resolution: VideoPresets.h720.resolution,
      deviceId: devices.videoinput,
    },
    audioOutput: devices.audiooutput ? { deviceId: devices.audiooutput } : undefined,
    audioCaptureDefaults: { deviceId: devices.audioinput, ...captureProcessing(processing) },
    ...(e2ee ? { encryption: { keyProvider: e2ee.keyProvider, worker: e2ee.worker } } : {}),
  };
}

interface InboundStats {
  type: string;
  framesDecoded?: number;
  totalSamplesReceived?: number;
  concealedSamples?: number;
}

const STREAM_WATCH_TOPIC = mudrixKey('stream-watch');
const UPSTREAM_STREAM_WATCH_TOPIC = upstreamKey('stream-watch');

export function listDevices(
  kind: DeviceKind,
  requestPermissions = true
): Promise<MediaDeviceInfo[]> {
  return LivekitRoom.getLocalDevices(kind, requestPermissions);
}

export class CallMedia {
  private snapshot: CallSnapshot;
  private listeners = new Set<() => void>();
  private dataListeners = new Set<DataListener>();
  private streamWatchers = new Set<string>();
  private keyIssues = new Set<string>();
  private decodedCounts = new Map<string, number>();
  private keyCheckTimer?: ReturnType<typeof setInterval>;
  private updateQueued = false;
  private session: CallSession | null = null;
  private run: Subscription | null = null;
  private members: CallMember[] = [];
  private connections = new Map<string, Connection>();
  private pending = new Set<string>();
  /** Services whose SFU room is the one we publish to */
  private sameRoomServices = new Set<string>();
  private subscribeRetry?: ReturnType<typeof setTimeout>;
  private joinedAfterUs = new Map<string, number>();
  private micGraceTimer?: ReturnType<typeof setTimeout>;
  private encrypted = false;
  private keys = new Map<string, { latest: number; byIndex: Map<number, string> }>();
  private publisherTask?: Promise<boolean>;
  private unconnectedSince = new Map<string, number>();
  private staleTimer?: ReturnType<typeof setTimeout>;
  private encryptionErrors = new Map<string, number>();
  private encryptionLogTimer?: ReturnType<typeof setTimeout>;
  private joinStartedAt = Date.now();
  onNotice?: (kind: 'microphone' | 'camera', message: string) => void;
  private audio = new Map<RemoteTrack, { elements: HTMLMediaElement[]; identity: string }>();
  private audioContainer?: HTMLDivElement;
  private userVolumes = new Map<string, number>();
  private streamVolumes = new Map<string, number>();
  private mutedUsers = new Set<string>();
  private watchedScreens = new Set<string>();
  private hiddenCameras = new Set<string>();
  private devices: PreferredDevices = {};
  private audioProcessing: AudioProcessing = DEFAULT_AUDIO_PROCESSING;
  private micWanted = false;
  private cameraWanted = false;
  private deafened = false;
  private pushToTalk = false;
  private transmitting = false;
  private inputVolume = 1;
  private outputVolume = 1;
  private mic?: MicProcessor;
  private audioContext?: AudioContext;
  /** Raised hands: identity -> the membership they were raised on */
  private hands = new Map<string, string | null>();
  private reactions = new Map<string, string>();
  private reactionTimers = new Set<ReturnType<typeof setTimeout>>();
  private disposed = false;
  private soundboard = new SoundboardPlayer((url) => this.client.soundboardSound(url));
  private soundboardKey = 0;
  private soundboardHeard = new Map<string, number>();
  /**
   * What the soundboard receiver (`useSoundboardReceiver`) knows: whether soundboard audio is on
   * here, at what volume, whose clips are muted, and whether a sender may play in this room. Until
   * it mounts, nobody's clip is heard.
   */
  soundboardEnabled: () => boolean = () => false;
  soundboardVolume: () => number = () => 0;
  soundboardMuted: (userId: string) => boolean = () => false;
  soundboardAllowed: ((userId: string) => boolean | Promise<boolean>) | null = null;
  /** For the "playing" chips in the call's UI. */
  onSoundboardPlay:
    | ((
        senderId: string,
        key: number,
        sound: SoundboardPlay & { name?: string; durationMs?: number }
      ) => void)
    | null = null;
  onSoundboardEnd: ((senderId: string, key: number) => void) | null = null;
  /** A screen share the app captures itself: the desktop picker's native capture, or the browser's */
  private manualShare: {
    video: MediaStreamTrack;
    audio: MediaStreamTrack | null;
    /** Native capture only: changes the running capture */
    setSettings?(settings: ScreenShareSettings): void;
    stop(): void;
  } | null = null;
  private screenShareSettings = DEFAULT_SCREEN_SHARE;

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

  /** Joins with the camera off: video calls only set the call's intent */
  async join(options: JoinOptions) {
    this.devices = { ...options.devices };
    this.audioProcessing = options.audioProcessing ?? DEFAULT_AUDIO_PROCESSING;
    this.deafened = options.deafened;
    this.micWanted = options.microphone && !options.deafened;
    this.pushToTalk = options.pushToTalk;
    this.inputVolume = options.inputVolume;
    this.outputVolume = options.outputVolume;
    this.joinStartedAt = Date.now();
    try {
      // A webview without WebRTC (the Linux desktop shell) cannot join at all; say so instead of
      // failing deep inside the call client with a connection error.
      if (typeof RTCPeerConnection === 'undefined') {
        throw new CallError('unsupported', 'This build has no WebRTC');
      }
      if (pendingLeaves.size) await leavesSettled();
      if (this.disposed) return;
      const serviceUrl =
        options.serviceUrl ?? (await this.client.rtcServiceUrl().catch(() => null));
      if (this.disposed) return;
      if (!serviceUrl) throw new CallError('noSfu', 'This homeserver has no call server (LiveKit)');
      const session = await this.client
        .joinCall(this.roomId, options.video, options.ring, serviceUrl)
        .catch((error: unknown) => {
          throw new CallError('membership', messageOf(error));
        });
      if (this.disposed) {
        void session.leave();
        return;
      }
      this.session = session;
      this.log(
        'client',
        `web livekit-client=${livekitVersion} online=${navigator.onLine} ${navigator.userAgent}`
      );
      this.encrypted = await session.encrypted();
      if (this.disposed) return;
      // Without encoded transforms (older WebKitGTK, for one) the media keys can't be applied
      if (this.encrypted && !isE2EESupported())
        throw new CallError(
          'unsupportedEncryption',
          'This browser cannot encrypt call media (no encoded transforms)'
        );
      this.patch({
        encrypted: this.encrypted,
        deafened: this.deafened,
        ring: session.rang() ? 'ringing' : null,
      });
      this.run = session.run((event) => this.onEvent(event));
      window.addEventListener('online', this.onOnline);
      window.addEventListener('offline', this.onOffline);
      if (!(await this.connectPublisher()) || this.disposed) return;
      this.patch({ phase: 'joined', pushToTalk: this.pushToTalk });
      this.syncConnections();
      this.scheduleUpdate();
    } catch (error) {
      this.fail(messageOf(error), error instanceof CallError ? error.kind : 'connection');
    }
  }

  /** The WebRTC stats of each call-server connection, for the connection info panel */
  async getStats(): Promise<CallConnectionStats[]> {
    const toEntries = async (
      transport: { getStats(): Promise<RTCStatsReport> | undefined } | undefined
    ) => {
      const report = await transport?.getStats();
      return report ? ([...report.values()] as CallStatsEntry[]) : [];
    };
    return Promise.all(
      [...this.connections.values()].map(async (c) => {
        const manager = c.room.engine?.pcManager;
        const publisher = await toEntries(manager?.publisher);
        const rawSubscriber = await toEntries(manager?.subscriber);
        // Under singlePeerConnection mode inbound-rtp reports live on the publisher transport.
        const subscriber = rawSubscriber.some((entry) => entry.type === 'inbound-rtp')
          ? rawSubscriber
          : publisher.filter((entry) => entry.type === 'inbound-rtp');
        return {
          server: c.sfuUrl,
          publisher,
          subscriber,
        };
      })
    );
  }

  /** Call steps on the media side, for telling from the console why a call dropped */
  private log(event: string, detail = '') {
    printCallLog(`[call] ${event} ${detail}`);
  }

  private connectPublisher(): Promise<boolean> {
    this.publisherTask ??= (async () => {
      const own = this.session?.serviceUrl();
      if (!own) return false;
      let backoff = 1000;
      for (let attempt = 1; !this.disposed; attempt += 1) {
        await waitForNetwork();
        if (this.disposed) break;
        const started = Date.now();
        let connection: Connection | undefined;
        try {
          connection = await this.connect(own, true);
          const info = connection.room.serverInfo;
          this.log(
            'media.connect',
            `ok attempt=${attempt} ${Date.now() - started}ms sfu=${connection.sfuUrl} region=${info?.region ?? '?'} version=${info?.version ?? '?'}`
          );
          await this.enableLocalMedia(connection);
          this.syncConnections();
          this.scheduleUpdate();
          return true;
        } catch (error) {
          if (connection && this.connections.get(own) === connection) this.close(connection);
          if (this.disposed) break;
          this.log(
            'media.connect',
            `failed attempt=${attempt} ${Date.now() - started}ms, retry in ${backoff}ms: ${errorText(error)}`
          );
          void this.session?.reportMedia('reconnecting', null).catch(() => false);
          await sleep(backoff);
          backoff = Math.min(backoff * 2, 10_000);
        }
      }
      return false;
    })().finally(() => {
      this.publisherTask = undefined;
    });
    return this.publisherTask;
  }

  private async enableLocalMedia(connection: Connection) {
    const local = connection.room.localParticipant;
    if (this.micWanted && !this.deafened) {
      try {
        await local.setMicrophoneEnabled(true);
        await this.applyMicProcessing();
        this.log('mic', `on device=${this.devices.audioinput ?? 'default'}`);
      } catch (error) {
        if (connection.room.state !== ConnectionState.Connected) throw error;
        this.micWanted = false;
        this.log('mic', `failed: ${errorText(error)}`);
        this.onNotice?.('microphone', messageOf(error));
      }
    }
    if (this.cameraWanted) {
      try {
        await local.setCameraEnabled(true);
      } catch (error) {
        if (connection.room.state !== ConnectionState.Connected) throw error;
        this.cameraWanted = false;
        this.log('camera', `failed: ${errorText(error)}`);
        this.onNotice?.('camera', messageOf(error));
      }
    }
    this.applyGate();
  }

  private get readyParticipant() {
    const publisher = this.publisher;
    return publisher?.room.state === ConnectionState.Connected
      ? publisher.room.localParticipant
      : undefined;
  }

  /** Rings again after nobody answered */
  async ringAgain() {
    if (await this.session?.ringAgain()) this.patch({ ring: 'ringing' });
  }

  setStreamVolume(userId: string, volume: number) {
    this.streamVolumes.set(userId, Math.min(Math.max(volume, 0), 1));
    this.applyAudio();
    this.scheduleUpdate();
  }

  async leave(reason: LeaveReason = 'hangup') {
    if (this.disposed) return;
    this.disposed = true;
    const session = this.session;
    this.log('leave', reason);
    this.stopManualShare();
    this.teardown();
    this.patch({ phase: 'left' });
    await this.leaveSession(session);
  }

  private leaveSession(session: CallSession | null): Promise<void> {
    if (!session) return Promise.resolve();
    const leaving = session.leave().catch(() => {});
    pendingLeaves.add(leaving);
    return leaving.finally(() => pendingLeaves.delete(leaving));
  }

  async setMicrophone(enabled: boolean) {
    this.micWanted = enabled;
    if (enabled && this.deafened) this.setDeafenedInternal(false);
    const local = this.readyParticipant;
    if (local) {
      try {
        await local.setMicrophoneEnabled(enabled);
        if (enabled) await this.applyMicProcessing();
      } catch (error) {
        this.log('mic', `failed: ${errorText(error)}`);
        if (enabled) this.micWanted = false;
        throw error;
      }
    }
    this.applyGate();
    this.scheduleUpdate();
  }

  /** In push-to-talk mode the microphone only sends while the key is held */
  setPushToTalk(enabled: boolean) {
    this.pushToTalk = enabled;
    this.transmitting = false;
    this.applyGate();
    this.patch({ pushToTalk: enabled });
    this.scheduleUpdate();
  }

  setTransmitting(transmitting: boolean) {
    if (!this.pushToTalk || this.transmitting === transmitting) return;
    this.transmitting = transmitting;
    this.applyGate();
    this.scheduleUpdate();
  }

  private applyGate() {
    const track = this.localParticipant?.getTrackPublication(Track.Source.Microphone)?.track;
    if (track) track.mediaStreamTrack.enabled = !this.pushToTalk || this.transmitting;
  }

  async setInputVolume(volume: number) {
    this.inputVolume = Math.min(Math.max(volume, 0), 2);
    await this.applyMicProcessing();
  }

  /** Changes the microphone processing for the running call */
  async setAudioProcessing(processing: AudioProcessing) {
    const before = captureProcessing(this.audioProcessing);
    const capture = captureProcessing(processing);
    const filterChanged = processing.noiseFilter !== this.audioProcessing.noiseFilter;
    this.audioProcessing = processing;
    if (
      capture.noiseSuppression !== before.noiseSuppression ||
      capture.echoCancellation !== before.echoCancellation ||
      capture.autoGainControl !== before.autoGainControl
    ) {
      // Later microphone tracks (after a device change or a mute that stops it) start with these
      for (const { room } of this.connections.values()) {
        room.options.audioCaptureDefaults = { ...room.options.audioCaptureDefaults, ...capture };
      }
      await this.micTrack
        ?.restartTrack({ ...capture, deviceId: this.devices.audioinput })
        .catch(() => {});
      this.applyGate();
    }
    if (filterChanged) {
      this.log('noise filter', processing.noiseFilter);
      await this.applyMicProcessing();
    }
  }

  setOutputVolume(volume: number) {
    this.outputVolume = Math.min(Math.max(volume, 0), 1);
    this.applyAudio();
  }

  private get micTrack() {
    return this.localParticipant?.getTrackPublication(Track.Source.Microphone)?.audioTrack as
      LocalAudioTrack | undefined;
  }

  /** Puts the input volume and the enhanced noise filter between the microphone and the call */
  private async applyMicProcessing() {
    const track = this.micTrack;
    if (!track) return;
    const denoise = this.audioProcessing.noiseFilter === 'enhanced';
    if (this.mic && track.getProcessor() === this.mic) {
      this.mic.setGain(this.inputVolume);
      await this.mic.setDenoise(denoise);
      return;
    }
    if (this.inputVolume === 1 && !denoise) return;
    this.audioContext ??= createMicAudioContext();
    if (denoise && this.audioContext.sampleRate !== DENOISE_SAMPLE_RATE)
      this.log('noise filter', `unavailable at ${this.audioContext.sampleRate} Hz`);
    this.mic = new MicProcessor(this.inputVolume, denoise, (error) =>
      this.log('noise filter', `failed: ${errorText(error)}`)
    );
    await track.setAudioContext(this.audioContext);
    if (this.disposed) return;
    await track.setProcessor(this.mic);
    this.applyGate();
  }

  async sendReaction(emoji: string, name: string) {
    await this.session?.sendReaction(emoji, name);
  }

  async setHandRaised(raised: boolean) {
    await this.session?.setHandRaised(raised);
    this.patch({ handRaised: raised });
  }

  async setDeafened(deafened: boolean) {
    this.setDeafenedInternal(deafened);
    if (deafened) await this.readyParticipant?.setMicrophoneEnabled(false);
    else if (this.micWanted) await this.readyParticipant?.setMicrophoneEnabled(true);
    this.scheduleUpdate();
  }

  async setCamera(enabled: boolean) {
    this.cameraWanted = enabled;
    await this.readyParticipant?.setCameraEnabled(enabled);
    this.scheduleUpdate();
  }

  async setScreenShare(enabled: boolean, settings: ScreenShareSettings = DEFAULT_SCREEN_SHARE) {
    if (enabled) this.screenShareSettings = settings;
    try {
      if (await this.setNativeScreenShare(enabled, settings)) {
        this.scheduleUpdate();
        return;
      }
      if (await this.setBrowserScreenShare(enabled, settings)) {
        this.scheduleUpdate();
        return;
      }
      await this.localParticipant?.setScreenShareEnabled(enabled, SCREEN_SHARE);
    } catch (error) {
      const name = error instanceof Error ? error.name : '';
      if (name !== 'NotAllowedError' && name !== 'AbortError') throw error;
    }
    this.scheduleUpdate();
  }

  /**
   * The desktop app's own picker and native capture; false when this platform has none, so the
   * webview's `getDisplayMedia()` picker is used instead
   */
  private async setNativeScreenShare(
    enabled: boolean,
    settings: ScreenShareSettings
  ): Promise<boolean> {
    const start = window.desktopAPI?.startScreenShare;
    if (!start) return false;
    if (!enabled) {
      if (!this.manualShare) return false;
      this.stopManualShare();
      return true;
    }
    const participant = this.localParticipant;
    if (!participant) return true;
    const share = await start(settings);
    if (share === undefined) return false;
    if (share === null) return true;
    this.stopManualShare();
    this.manualShare = share;
    this.screenShareSettings = share.settings;
    share.video.contentHint = screenShareHint(share.settings);
    share.video.addEventListener('ended', () => void this.setScreenShare(false));
    await participant.publishTrack(share.video, screenSharePublishOptions(share.settings));
    if (share.audio) {
      await participant.publishTrack(share.audio, {
        source: Track.Source.ScreenShareAudio,
        audioPreset: AudioPresets.music,
        dtx: false,
      });
    }
    return true;
  }

  /**
   * The browser's own picker, with the quality, frame rate and cursor the settings ask for; false
   * when the browser has no `getDisplayMedia`
   */
  private async setBrowserScreenShare(
    enabled: boolean,
    settings: ScreenShareSettings
  ): Promise<boolean> {
    const getDisplayMedia = navigator.mediaDevices?.getDisplayMedia;
    if (!getDisplayMedia) return false;
    if (!enabled) {
      if (!this.manualShare) return false;
      this.stopManualShare();
      return true;
    }
    const participant = this.localParticipant;
    if (!participant) return true;
    const stream = await getDisplayMedia.call(navigator.mediaDevices, {
      video: screenShareConstraints(settings),
      audio: true,
    });
    const [videoTrack, audioTrack] = [
      stream.getVideoTracks()[0],
      stream.getAudioTracks()[0] ?? null,
    ];
    this.stopManualShare();
    const share = {
      video: videoTrack,
      audio: audioTrack,
      stop: () => stream.getTracks().forEach((track) => track.stop()),
    };
    this.manualShare = share;
    videoTrack.addEventListener('ended', () => void this.setScreenShare(false));
    videoTrack.contentHint = screenShareHint(settings);
    await participant.publishTrack(videoTrack, screenSharePublishOptions(settings));
    if (audioTrack) {
      await participant.publishTrack(audioTrack, {
        source: Track.Source.ScreenShareAudio,
        audioPreset: AudioPresets.music,
        dtx: false,
      });
    }
    return true;
  }

  /** Changes the quality of the running screen share */
  async setScreenShareQuality(settings: ScreenShareSettings) {
    const track = this.localParticipant?.getTrackPublication(Track.Source.ScreenShare)?.track;
    if (!(track instanceof LocalVideoTrack)) return;
    this.screenShareSettings = settings;
    this.scheduleUpdate();
    const native = this.manualShare;
    if (native?.setSettings) native.setSettings(settings);
    else
      await track.mediaStreamTrack
        .applyConstraints(screenShareConstraints(settings))
        .catch(() => {});
    track.mediaStreamTrack.contentHint = screenShareHint(settings);
    const sender = track.sender;
    if (!sender) return;
    const params = sender.getParameters();
    const { maxFramerate, maxBitrate } = screenShareEncoding(settings);
    for (const encoding of params.encodings) Object.assign(encoding, { maxFramerate, maxBitrate });
    await sender.setParameters(params).catch(() => {});
    await track.setDegradationPreference(screenShareDegradation(settings));
  }

  private stopManualShare() {
    const share = this.manualShare;
    if (!share) return;
    this.manualShare = null;
    const participant = this.localParticipant;
    for (const track of [share.video, share.audio]) {
      if (track) void participant?.unpublishTrack(track).catch(() => {});
    }
    share.stop();
  }

  getActiveDevice(kind: DeviceKind): string | undefined {
    return this.publisher?.room.getActiveDevice(kind) ?? this.devices[kind];
  }

  async switchDevice(kind: DeviceKind, deviceId: string) {
    this.devices = { ...this.devices, [kind]: deviceId };
    this.log('device', `${kind}=${deviceId}`);
    await Promise.all(
      [...this.connections.values()].map((c) =>
        kind === 'audiooutput' || c.publisher ? c.room.switchActiveDevice(kind, deviceId) : null
      )
    );
    this.applyGate(); // a new device means a new track
    this.scheduleUpdate();
  }

  /** Browsers only play audio after a user gesture */
  async startAudio() {
    await Promise.all([...this.connections.values()].map((c) => c.room.startAudio()));
  }

  private resumeAudio = () => {
    window.removeEventListener('pointerdown', this.resumeAudio);
    window.removeEventListener('keydown', this.resumeAudio);
    void this.startAudio().catch((error) => console.warn('[call] could not start audio', error));
  };

  setUserVolume(userId: string, volume: number) {
    this.userVolumes.set(userId, Math.min(Math.max(volume, 0), 1));
    this.applyAudio();
    this.scheduleUpdate();
  }

  setUserMuted(userId: string, muted: boolean) {
    if (muted) this.mutedUsers.add(userId);
    else this.mutedUsers.delete(userId);
    this.applyAudio();
    this.scheduleUpdate();
  }

  setWatchingScreen(identity: string, watch: boolean) {
    if (watch) this.watchedScreens.add(identity);
    else this.watchedScreens.delete(identity);
    this.resubscribe(identity);
    void this.sendData(STREAM_WATCH_TOPIC, { owner: identity, watching: watch }).catch(() => {});
  }

  private onStreamWatch(payload: unknown, from: string) {
    const msg = payload as { owner?: unknown; watching?: unknown } | null;
    if (!msg || msg.owner !== this.localParticipant?.identity) return;
    if (msg.watching === true) this.streamWatchers.add(from);
    else this.streamWatchers.delete(from);
    this.scheduleUpdate();
  }

  setCameraHidden(identity: string, hidden: boolean) {
    if (hidden) this.hiddenCameras.add(identity);
    else this.hiddenCameras.delete(identity);
    this.resubscribe(identity);
  }

  /**
   * Presses a soundboard clip: plays it here at once and tells the call on the standard
   * `moe.crafty.soundboard` topic. The old Mudrix packet goes out on the data channel too, with the
   * same sound as a URL, so 26.12.4 clients play it.
   */
  async playSound(
    url: string,
    shortcode: string,
    emoji?: string | null,
    info?: { name?: string; mimetype?: string; durationMs?: number }
  ) {
    if (!url.startsWith('mxc://')) return;
    const me = this.client.userId() ?? '';
    this.hearSound(url, shortcode, emoji ?? undefined, me, {
      name: info?.name,
      durationMs: info?.durationMs,
    });
    const standard = this.sendData(SOUNDBOARD_TOPIC, soundboardPayload(url, shortcode, emoji));
    const legacy =
      LEGACY_SOUNDBOARD_TOPIC === SOUNDBOARD_TOPIC
        ? Promise.resolve()
        : this.sendData(
            LEGACY_SOUNDBOARD_TOPIC,
            legacySoundboardPayload({
              url,
              shortcode,
              name: info?.name,
              emoji: emoji ?? undefined,
              mimetype: info?.mimetype,
              durationMs: info?.durationMs,
            })
          );
    // The sound is already playing here: a failed send must not break the press.
    await Promise.allSettled([standard, legacy]);
  }

  /** Warms a clip so a press plays at once. */
  prefetchSound(url: string) {
    if (url.startsWith('mxc://')) this.soundboard.prefetch(url);
  }

  private hearSound(
    url: string,
    shortcode: string | undefined,
    emoji: string | undefined,
    userId: string,
    info?: { name?: string; durationMs?: number }
  ) {
    if (this.deafened || !this.soundboardEnabled() || this.soundboardMuted(userId)) return;
    const volume = Math.min(1, Math.max(0, this.soundboardVolume()));
    if (volume <= 0) return;
    const key = ++this.soundboardKey;
    void this.soundboard.play(url, userId, volume, this.devices.audiooutput, {
      onStart: () => {
        if (this.disposed) return;
        this.onSoundboardPlay?.(userId, key, {
          url,
          shortcode,
          emoji,
          name: info?.name,
          durationMs: info?.durationMs,
        });
      },
      onEnd: () => this.onSoundboardEnd?.(userId, key),
    });
  }

  /** Stops every soundboard clip now (deafened or the soundboard was turned off). */
  stopSounds() {
    this.soundboard.stopAll();
  }

  /** Whether a press from `identity` with this URL was already heard on the standard topic. */
  private heardRecently(identity: string, url: string, windowMs: number): boolean {
    const seenAt = this.soundboardHeard.get(`${identity}:${url}`);
    return seenAt !== undefined && Date.now() - seenAt < windowMs;
  }

  private rememberHeard(identity: string, url: string) {
    const seen = this.soundboardHeard;
    seen.delete(`${identity}:${url}`);
    seen.set(`${identity}:${url}`, Date.now());
    while (seen.size > SOUNDBOARD_SEEN_LIMIT) {
      const oldest = seen.keys().next().value as string;
      seen.delete(oldest);
    }
  }

  private async onSoundboardPacket(play: SoundboardPlay, participant: Participant): Promise<void> {
    const identity = participant.identity;
    const userId = this.userOf(identity);
    if (this.heardRecently(identity, play.url, SOUNDBOARD_DUPLICATE_MS)) return;
    this.rememberHeard(identity, play.url);
    if (!this.soundboardEnabled() || this.deafened || this.soundboardMuted(userId)) return;
    if (this.soundboardAllowed && !(await this.soundboardAllowed(userId))) return;
    // The state may have changed while the room's settings were read.
    if (this.disposed || this.deafened || !this.soundboardEnabled()) return;
    this.hearSound(play.url, play.shortcode, play.emoji, userId);
  }

  async sendData(topic: string, payload: unknown) {
    // LiveKit on Android and iOS loses the sender of encrypted data, so messages name it themselves
    const sender = this.localParticipant?.identity;
    const stamped =
      sender && payload && typeof payload === 'object' && !Array.isArray(payload)
        ? { ...payload, sender }
        : payload;
    await this.localParticipant?.publishData(new TextEncoder().encode(JSON.stringify(stamped)), {
      reliable: true,
      topic,
    });
  }

  onData(listener: DataListener) {
    this.dataListeners.add(listener);
    return () => void this.dataListeners.delete(listener);
  }

  private onEvent(event: CallEvent) {
    switch (event.type) {
      case 'members': {
        this.members = event.members;
        const membership = new Map(event.members.map((m) => [m.identity, m.membershipEventId]));
        for (const [identity, raisedOn] of this.hands) {
          if (membership.get(identity) !== raisedOn) this.hands.delete(identity);
        }
        for (const identity of this.watchedScreens) {
          if (!membership.has(identity)) this.watchedScreens.delete(identity);
        }
        const me = this.client.userId();
        if (this.snapshot.ring === 'ringing' && event.members.some((m) => m.userId !== me))
          this.patch({ ring: null });
        this.syncConnections();
        this.applyAudio();
        this.scheduleUpdate();
        break;
      }
      case 'key': {
        const known = this.keys.get(event.identity) ?? { latest: event.index, byIndex: new Map() };
        known.latest = event.index;
        known.byIndex.set(event.index, event.key);
        this.keys.set(event.identity, known);
        for (const connection of this.connections.values())
          void connection.keyProvider?.setKey(event.identity, event.index, event.key);
        break;
      }
      case 'status':
        this.patch({ status: event.status });
        this.scheduleUpdate();
        break;
      case 'declined':
        if (this.snapshot.ring === 'ringing') this.patch({ ring: 'declined' });
        break;
      case 'unanswered':
        if (this.snapshot.ring === 'ringing') this.patch({ ring: 'unanswered' });
        break;
      case 'reaction': {
        this.reactions.set(event.identity, event.emoji);
        const timer = setTimeout(() => {
          this.reactionTimers.delete(timer);
          if (this.reactions.get(event.identity) === event.emoji)
            this.reactions.delete(event.identity);
          this.scheduleUpdate();
        }, REACTION_VISIBLE_MS);
        this.reactionTimers.add(timer);
        this.scheduleUpdate();
        break;
      }
      case 'handRaised':
        if (event.raised)
          this.hands.set(
            event.identity,
            this.members.find((m) => m.identity === event.identity)?.membershipEventId ?? null
          );
        else this.hands.delete(event.identity);
        this.scheduleUpdate();
        break;
      case 'error':
        if (event.fatal) this.fail(event.message, event.kind, false);
        else console.warn('[call]', event.message);
        break;
    }
  }

  private get publisher() {
    return [...this.connections.values()].find((c) => c.publisher);
  }

  private get localParticipant() {
    return this.publisher?.room.localParticipant;
  }

  private async connect(serviceUrl: string, publisher: boolean): Promise<Connection> {
    const session = this.session;
    if (!session) throw new CallError('unknown', 'Not in a call');
    const sfu = await session.sfuConfig(serviceUrl, publisher).catch((error: unknown) => {
      const message = messageOf(error);
      const refused = message.includes('SFU token request failed');
      throw new CallError(refused ? 'auth' : 'connection', message);
    });
    // Hung up while the server was being asked: nothing is left to tear this connection down
    if (this.disposed) throw new CallError('unknown', 'The call ended');
    // Another service can lead to the SFU room we publish to
    const own = this.publisher;
    if (
      !publisher &&
      own &&
      normalizeUrl(own.sfuUrl) === normalizeUrl(sfu.url) &&
      own.alias === sfu.alias
    ) {
      this.sameRoomServices.add(serviceUrl);
      return own;
    }
    const keyProvider = this.encrypted ? await this.newKeyProvider() : undefined;
    const worker = keyProvider ? new E2EEWorker() : undefined;
    const room = new LivekitRoom(
      roomOptions(
        this.devices,
        this.audioProcessing,
        keyProvider && worker ? { keyProvider, worker } : undefined
      )
    );
    const connection: Connection = {
      serviceUrl,
      room,
      publisher,
      worker,
      keyProvider,
      sfuUrl: sfu.url,
      alias: sfu.alias,
    };
    const previous = this.connections.get(serviceUrl);
    if (previous) this.close(previous);
    this.connections.set(serviceUrl, connection);
    this.listen(room);
    try {
      await room.connect(sfu.url, sfu.jwt, { autoSubscribe: false });
      if (this.disposed) throw new CallError('unknown', 'The call ended');
      for (const participant of room.remoteParticipants.values())
        for (const publication of participant.trackPublications.values())
          this.applySubscription(publication, participant);
      if (keyProvider) await room.setE2EEEnabled(true);
    } catch (error) {
      if (this.connections.get(serviceUrl) === connection) this.close(connection);
      throw error;
    }
    if (publisher) void this.session?.reportMedia('connected', null).catch(() => false);
    this.scheduleUpdate();
    return connection;
  }

  private async newKeyProvider() {
    const provider = new MatrixKeyProvider();
    provider.onKey = (identity) => {
      if (this.keyIssues.delete(identity)) this.scheduleUpdate();
    };
    for (const [identity, { latest, byIndex }] of this.keys) {
      for (const [index, key] of byIndex)
        if (index !== latest) await provider.setKey(identity, index, key);
      const key = byIndex.get(latest);
      if (key) await provider.setKey(identity, latest, key);
    }
    return provider;
  }

  /** Subscribes to the SFUs others publish to (MatrixRTC multi-SFU) */
  private syncConnections() {
    const own = this.session?.serviceUrl();
    if (!own || this.disposed || this.snapshot.phase !== 'joined') return;
    const wanted = new Set(
      this.members
        .map((m) => m.serviceUrl)
        .filter((url): url is string => !!url && url !== own && !this.sameRoomServices.has(url))
    );
    for (const url of wanted) {
      if (this.connections.has(url) || this.pending.has(url)) continue;
      this.pending.add(url);
      void this.connect(url, false)
        .catch((error) => {
          console.warn('[call] could not subscribe on', url, error);
          this.retrySubscribeSoon();
        })
        .finally(() => this.pending.delete(url));
    }
    for (const [url, connection] of this.connections)
      if (!connection.publisher && !wanted.has(url)) this.close(connection);
  }

  private listen(room: LivekitRoom) {
    const update = () => this.scheduleUpdate();
    room
      .on(RoomEvent.ParticipantConnected, (participant) => {
        this.joinedAfterUs.set(participant.identity, Date.now());
        update();
      })
      .on(RoomEvent.ParticipantDisconnected, (participant) => {
        this.joinedAfterUs.delete(participant.identity);
        this.streamWatchers.delete(participant.identity);
        update();
      })
      .on(RoomEvent.TrackPublished, (publication, participant) => {
        this.applySubscription(publication, participant);
        update();
      })
      .on(RoomEvent.TrackUnpublished, (publication, participant) => {
        // The next stream asks again. Also fires for a lost connection, but then the participant is
        // already gone and their stream goes on
        if (
          publication.source === Track.Source.ScreenShare &&
          room.remoteParticipants.has(participant.identity)
        )
          this.watchedScreens.delete(participant.identity);
        update();
      })
      .on(RoomEvent.TrackMuted, update)
      .on(RoomEvent.TrackUnmuted, update)
      .on(RoomEvent.LocalTrackPublished, update)
      .on(RoomEvent.LocalTrackUnpublished, (publication) => {
        if (publication.source === Track.Source.ScreenShare) this.streamWatchers.clear();
        update();
      })
      .on(RoomEvent.ActiveSpeakersChanged, update)
      .on(RoomEvent.EncryptionError, (error: Error, participant?: Participant) => {
        const reason = /^(InvalidKey|MissingKey|InternalError):/.exec(error.message)?.[1];
        const identity = participant?.identity;
        this.countEncryptionError(`${identity ?? '?'} ${reason ?? error.message}`);
        if (identity && (reason === 'MissingKey' || reason === 'InvalidKey')) {
          if (!this.keyIssues.has(identity)) {
            this.keyIssues.add(identity);
            this.decodedCounts.delete(identity);
            this.keyCheckTimer ??= setInterval(() => void this.checkKeyIssues(), KEY_CHECK_MS);
            update();
          }
        }
      })
      .on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
        if (track.kind === Track.Kind.Audio) this.playAudio(track, participant.identity);
        update();
      })
      .on(RoomEvent.TrackUnsubscribed, (track) => {
        this.stopAudio(track);
        update();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (room.canPlaybackAudio) return;
        window.addEventListener('pointerdown', this.resumeAudio);
        window.addEventListener('keydown', this.resumeAudio);
      })
      .on(RoomEvent.DataReceived, (data, participant, _kind, topic, encryption, identity) => {
        const from = participant?.identity ?? identity;
        if (!topic || !from) return;
        if (topic === SOUNDBOARD_TOPIC) {
          // In an encrypted call an unencrypted packet is a downgrade: ignore it.
          if (!participant || (this.snapshot.encrypted && encryption === Encryption_Type.NONE))
            return;
          const play = parseSoundboardPlay(data);
          if (play) void this.onSoundboardPacket(play, participant);
          return;
        }
        let payload: unknown;
        try {
          payload = JSON.parse(new TextDecoder().decode(data));
        } catch {
          return;
        }
        if (topic === LEGACY_SOUNDBOARD_TOPIC) {
          // New senders also send the old packet: the standard one was already heard.
          const legacy = legacyPlayFromPayload(payload);
          if (legacy?.url) {
            if (this.heardRecently(from, legacy.url, LEGACY_AFTER_STANDARD_MS)) return;
            if (this.heardRecently(`legacy:${from}`, legacy.url, SOUNDBOARD_DUPLICATE_MS)) return;
            this.rememberHeard(`legacy:${from}`, legacy.url);
          }
          for (const listener of this.dataListeners) listener(topic, payload, from);
          return;
        }
        if (topic === STREAM_WATCH_TOPIC || topic === UPSTREAM_STREAM_WATCH_TOPIC) {
          this.onStreamWatch(payload, from);
          return;
        }
        for (const listener of this.dataListeners) listener(topic, payload, from);
      })
      .on(RoomEvent.ConnectionStateChanged, (state) => {
        const connection = this.connectionOf(room);
        if (connection?.publisher && !this.disposed) {
          const media: MediaState | null =
            state === ConnectionState.Connected
              ? 'connected'
              : state === ConnectionState.Reconnecting ||
                  state === ConnectionState.SignalReconnecting
                ? 'reconnecting'
                : null;
          if (media === 'reconnecting' || (media === 'connected' && !this.publisherTask))
            void this.session?.reportMedia(media, null).catch(() => false);
        }
        update();
      })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        const connection = this.connectionOf(room);
        if (!connection || this.disposed) return;
        this.close(connection);
        const name = reason === undefined ? 'UNKNOWN_REASON' : DisconnectReason[reason];
        if (!connection.publisher) {
          this.log('media.subscriber', `disconnected ${connection.serviceUrl} reason=${name}`);
          this.retrySubscribeSoon();
        } else {
          void this.session
            ?.reportMedia('disconnected', name)
            .catch(() => true)
            .then((reconnect) => {
              if (reconnect && !this.disposed && this.snapshot.phase === 'joined')
                void this.connectPublisher();
            });
        }
        update();
      });
  }

  private connectionOf(room: LivekitRoom) {
    return [...this.connections.values()].find((c) => c.room === room);
  }

  private countEncryptionError(key: string) {
    this.encryptionErrors.set(key, (this.encryptionErrors.get(key) ?? 0) + 1);
    this.encryptionLogTimer ??= setTimeout(() => {
      this.encryptionLogTimer = undefined;
      const summary = [...this.encryptionErrors].map(([k, n]) => `${k} x${n}`).join(', ');
      this.encryptionErrors.clear();
      this.log('e2ee.errors', summary);
    }, ENCRYPTION_LOG_MS);
  }

  private retrySubscribeSoon() {
    if (this.disposed || this.subscribeRetry) return;
    this.subscribeRetry = setTimeout(() => {
      this.subscribeRetry = undefined;
      this.syncConnections();
    }, SUBSCRIBE_RETRY_MS);
  }

  private onOnline = () => {
    this.log('network', 'online');
    if (!this.disposed) this.syncConnections();
  };

  private onOffline = () => {
    this.log('network', 'offline');
  };

  private applySubscription(publication: RemoteTrackPublication, participant: RemoteParticipant) {
    const identity = participant.identity;
    if (
      publication.source === Track.Source.ScreenShare ||
      publication.source === Track.Source.ScreenShareAudio
    )
      publication.setSubscribed(this.watchedScreens.has(identity));
    else if (publication.source === Track.Source.Camera)
      publication.setSubscribed(!this.hiddenCameras.has(identity));
    else publication.setSubscribed(true);
  }

  private async checkKeyIssues() {
    for (const identity of this.keyIssues) {
      const decoded = await this.decodedMedia(identity);
      if (decoded === undefined) continue;
      const before = this.decodedCounts.get(identity);
      this.decodedCounts.set(identity, decoded);
      if (before !== undefined && decoded > before && this.keyIssues.delete(identity))
        this.scheduleUpdate();
    }
    for (const identity of this.decodedCounts.keys())
      if (!this.keyIssues.has(identity)) this.decodedCounts.delete(identity);
    if (!this.keyIssues.size) this.stopKeyCheck();
  }

  private async decodedMedia(identity: string): Promise<number | undefined> {
    const tracks = [...this.connections.values()].flatMap((connection) => {
      const participant = connection.room.remoteParticipants.get(identity);
      if (!participant) return [];
      return [...participant.trackPublications.values()].flatMap((p) => (p.track ? [p.track] : []));
    });
    if (!tracks.length) return undefined;
    let total = 0;
    for (const track of tracks) {
      const report = await track.getRTCStatsReport().catch(() => undefined);
      report?.forEach((stats: InboundStats) => {
        if (stats.type !== 'inbound-rtp') return;
        total +=
          (stats.framesDecoded ?? 0) +
          (stats.totalSamplesReceived ?? 0) -
          (stats.concealedSamples ?? 0);
      });
    }
    return total;
  }

  private stopKeyCheck() {
    if (this.keyCheckTimer) clearInterval(this.keyCheckTimer);
    this.keyCheckTimer = undefined;
    this.decodedCounts.clear();
  }

  private resubscribe(identity: string) {
    for (const connection of this.connections.values()) {
      const participant = connection.room.remoteParticipants.get(identity);
      if (!participant) continue;
      for (const publication of participant.trackPublications.values())
        this.applySubscription(publication, participant);
    }
    this.scheduleUpdate();
  }

  private playAudio(track: RemoteTrack, identity: string) {
    if (!this.audioContainer) {
      this.audioContainer = document.createElement('div');
      this.audioContainer.hidden = true;
      document.body.appendChild(this.audioContainer);
    }
    const element = track.attach();
    this.audioContainer.appendChild(element);
    const entry = this.audio.get(track) ?? { elements: [], identity };
    entry.elements.push(element);
    this.audio.set(track, entry);
    this.applyAudio();
  }

  private stopAudio(track: RemoteTrack) {
    for (const element of this.audio.get(track)?.elements ?? []) {
      track.detach(element);
      element.remove();
    }
    this.audio.delete(track);
  }

  private userOf(identity: string) {
    return (
      this.members.find((m) => m.identity === identity)?.userId ?? identity.replace(/:[^:]+$/, '')
    );
  }

  private applyAudio() {
    for (const [track, { elements, identity }] of this.audio) {
      const userId = this.userOf(identity);
      const isScreen = track.source === Track.Source.ScreenShareAudio;
      const muted = this.deafened || (!isScreen && this.mutedUsers.has(userId));
      for (const element of elements) {
        element.muted = muted;
        const volumes = isScreen ? this.streamVolumes : this.userVolumes;
        element.volume = (volumes.get(userId) ?? 1) * this.outputVolume;
      }
    }
  }

  private setDeafenedInternal(deafened: boolean) {
    this.deafened = deafened;
    this.applyAudio();
  }

  private close(connection: Connection) {
    if (this.connections.get(connection.serviceUrl) === connection)
      this.connections.delete(connection.serviceUrl);
    void connection.room
      .disconnect()
      .catch(() => {})
      .finally(() => connection.worker?.terminate());
  }

  private fail(message: string, kind: CallErrorKind = 'connection', leave = true) {
    if (this.disposed) return;
    this.log('failed', `${kind}: ${message}`);
    this.disposed = true;
    const session = this.session;
    this.teardown();
    this.patch({ phase: 'error', error: message, errorKind: kind });
    if (leave) void this.leaveSession(session);
  }

  private teardown() {
    this.run?.cancel();
    this.run = null;
    this.keyIssues.clear();
    this.stopKeyCheck();
    window.removeEventListener('online', this.onOnline);
    window.removeEventListener('offline', this.onOffline);
    if (this.staleTimer) clearTimeout(this.staleTimer);
    this.staleTimer = undefined;
    if (this.encryptionLogTimer) clearTimeout(this.encryptionLogTimer);
    this.encryptionLogTimer = undefined;
    window.removeEventListener('pointerdown', this.resumeAudio);
    window.removeEventListener('keydown', this.resumeAudio);
    if (this.subscribeRetry) clearTimeout(this.subscribeRetry);
    this.subscribeRetry = undefined;
    if (this.micGraceTimer) clearTimeout(this.micGraceTimer);
    this.micGraceTimer = undefined;
    for (const connection of [...this.connections.values()]) this.close(connection);
    for (const track of [...this.audio.keys()]) this.stopAudio(track);
    this.audioContainer?.remove();
    this.audioContainer = undefined;
    for (const timer of this.reactionTimers) clearTimeout(timer);
    this.reactionTimers.clear();
    this.soundboard.dispose();
    this.soundboardHeard.clear();
    this.onSoundboardPlay = null;
    this.onSoundboardEnd = null;
    this.soundboardAllowed = null;
    void this.audioContext?.close();
    this.audioContext = undefined;
    this.mic = undefined;
  }

  private patch(partial: Partial<CallSnapshot>) {
    this.snapshot = { ...this.snapshot, ...partial };
    for (const listener of this.listeners) listener();
  }

  private scheduleUpdate() {
    if (this.updateQueued) return;
    this.updateQueued = true;
    queueMicrotask(() => {
      this.updateQueued = false;
      if (this.snapshot.phase === 'left' || this.snapshot.phase === 'error') return;
      const local = this.localParticipant;
      this.patch({
        microphone: !!local?.isMicrophoneEnabled,
        camera: !!local?.isCameraEnabled,
        screenshare: !!local?.isScreenShareEnabled,
        screenShareFps: this.screenShareSettings.fps,
        deafened: this.deafened,
        participants: this.readParticipants(),
      });
    });
  }

  private readParticipants(): CallParticipant[] {
    const livekit = new Map<string, Participant>();
    for (const connection of this.connections.values()) {
      for (const participant of connection.room.remoteParticipants.values())
        livekit.set(participant.identity, participant);
      if (connection.publisher) {
        const local = connection.room.localParticipant;
        livekit.set(local.identity, local);
      }
    }
    const seen = new Set<string>();
    const result: CallParticipant[] = [];
    const userIdOf = new Map(this.members.map((m) => [m.identity, m.userId]));
    const watchers = [
      ...new Set(
        [...this.streamWatchers].map((id) => userIdOf.get(id)).filter((u): u is string => !!u)
      ),
    ];
    // Show ourselves as soon as we're connected, before our membership is published
    const members = [...this.members];
    const local = this.localParticipant;
    const identity = this.session?.identity();
    if (local && identity && !members.some((m) => m.isOwnDevice)) {
      members.push({
        userId: this.client.userId() ?? '',
        deviceId: identity.slice(identity.lastIndexOf(':') + 1),
        identity: local.identity,
        serviceUrl: null,
        intent: null,
        joinedAt: this.joinStartedAt,
        isOwnDevice: true,
        membershipEventId: null,
        displayName: null,
        avatarUrl: null,
      });
    }
    const now = Date.now();
    let graceEndsIn = Infinity;
    const mediaUp = this.publisher?.room.state === ConnectionState.Connected;
    const before = new Map(this.snapshot.participants.map((p) => [p.identity, p]));
    let staleIn = Infinity;
    for (const member of members) {
      if (seen.has(member.identity)) continue;
      seen.add(member.identity);
      const participant = livekit.get(member.identity);
      let stale = false;
      if (member.isOwnDevice || participant || !mediaUp) {
        if (participant) this.unconnectedSince.delete(member.identity);
      } else {
        const since = this.unconnectedSince.get(member.identity) ?? now;
        this.unconnectedSince.set(member.identity, since);
        stale = now - since >= STALE_MEMBER_MS;
        if (!stale) staleIn = Math.min(staleIn, since + STALE_MEMBER_MS - now);
      }
      const publication = (source: Track.Source) => participant?.getTrackPublication(source);
      const track = (source: Track.Source) => {
        const p = publication(source);
        return p?.track && !p.isMuted ? p.track : null;
      };
      const screen = publication(Track.Source.ScreenShare);
      const mic = publication(Track.Source.Microphone);
      let audioMuted = false;
      if (member.isOwnDevice) {
        audioMuted = !this.micWanted || this.deafened;
      } else if (participant && mic) {
        audioMuted = mic.isMuted;
      } else if (participant) {
        // Newcomers publish their microphone a moment after connecting: don't flash them muted
        const joinedAt = this.joinedAfterUs.get(member.identity);
        const waited = joinedAt === undefined ? Infinity : now - joinedAt;
        audioMuted = waited >= NEW_JOINER_MIC_WINDOW_MS;
        if (!audioMuted) graceEndsIn = Math.min(graceEndsIn, NEW_JOINER_MIC_WINDOW_MS - waited);
      }
      result.push({
        identity: member.identity,
        userId: member.userId,
        deviceId: member.deviceId,
        isLocal: member.isOwnDevice,
        connected:
          !!participant ||
          (!mediaUp && !member.isOwnDevice && !!before.get(member.identity)?.connected),
        stale,
        speaking:
          !!participant?.isSpeaking &&
          !audioMuted &&
          !(member.isOwnDevice && this.pushToTalk && !this.transmitting),
        audioMuted,
        keyMissing: !!participant && this.keyIssues.has(member.identity),
        camera: track(Track.Source.Camera),
        screen: track(Track.Source.ScreenShare),
        screenShared: !!screen && !screen.isMuted,
        cameraShared: (() => {
          const camera = publication(Track.Source.Camera);
          return !!camera && !camera.isMuted;
        })(),
        screenAudio: !!publication(Track.Source.ScreenShareAudio),
        streamVolume: this.streamVolumes.get(member.userId) ?? 1,
        watchingScreen: member.isOwnDevice || this.watchedScreens.has(member.identity),
        screenWatchers: member.isOwnDevice ? watchers : [],
        cameraHidden: !member.isOwnDevice && this.hiddenCameras.has(member.identity),
        volume: this.userVolumes.get(member.userId) ?? 1,
        locallyMuted: this.mutedUsers.has(member.userId),
        handRaised: this.hands.has(member.identity),
        reaction: this.reactions.get(member.identity) ?? null,
      });
    }
    for (const identity of this.unconnectedSince.keys())
      if (!seen.has(identity)) this.unconnectedSince.delete(identity);
    if (staleIn !== Infinity && !this.staleTimer) {
      this.staleTimer = setTimeout(() => {
        this.staleTimer = undefined;
        this.scheduleUpdate();
      }, staleIn + 50);
    }
    if (graceEndsIn !== Infinity && !this.micGraceTimer) {
      this.micGraceTimer = setTimeout(() => {
        this.micGraceTimer = undefined;
        this.scheduleUpdate();
      }, graceEndsIn + 50);
    }
    return result;
  }
}
