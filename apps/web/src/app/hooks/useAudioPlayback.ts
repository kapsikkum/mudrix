import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import { retainCachedBlobUrl } from '@/app/features/timeline/message/mediaCache';
import { STORAGE_KEY_AUDIO_VOLUME } from '@/const/storageKeys';

/** Why nothing plays: the file didn't arrive, or the player can't read it */
export type AudioFailure = 'load' | 'play';

/** Audio that plays while it downloads */
export interface AudioStream {
  url: string;
  /** The address for a second try after an error */
  retryUrl: string;
  close: () => void;
}

interface AudioPlaybackState {
  src: string | null;
  playing: boolean;
  /** Being fetched, or waiting for more of the stream */
  loading: boolean;
  failure: AudioFailure | null;
  currentTime: number;
  duration: number | null;
}

const IDLE: AudioPlaybackState = {
  src: null,
  playing: false,
  loading: false,
  failure: null,
  currentTime: 0,
  duration: null,
};

export interface AudioVolume {
  volume: number;
  muted: boolean;
}

function storedVolume(): AudioVolume {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY_AUDIO_VOLUME) ?? '{}');
    const { volume, muted } = stored as Partial<AudioVolume>;
    return {
      volume: typeof volume === 'number' && volume > 0 && volume <= 1 ? volume : 1,
      muted: muted === true,
    };
  } catch {
    return { volume: 1, muted: false };
  }
}

let audioVolume = storedVolume();
const volumeListeners = new Set<() => void>();

export function setAudioVolume(next: AudioVolume): void {
  audioVolume = next;
  current?.applyVolume?.();
  for (const listener of volumeListeners) listener();
  try {
    localStorage.setItem(STORAGE_KEY_AUDIO_VOLUME, JSON.stringify(next));
  } catch {
    // Storage is full or blocked: it lasts until the app closes
  }
}

export function useAudioVolume(): AudioVolume {
  return useSyncExternalStore(
    (listener) => {
      volumeListeners.add(listener);
      return () => volumeListeners.delete(listener);
    },
    () => audioVolume
  );
}

let current: { pause: () => void; applyVolume?: () => void } | null = null;

export function pausePlayback(): void {
  current?.pause();
  current = null;
}

export function pauseOtherPlayback(player: { pause: () => void }): void {
  if (current !== player) pausePlayback();
  current = player;
}

type LoadSrc = () => Promise<string | null>;

export class AudioPlayback {
  key: string;
  rows = 0;
  private audio = new Audio();
  private state = IDLE;
  private listeners = new Set<() => void>();
  private releaseBlob: (() => void) | null = null;
  private stream: AudioStream | null = null;
  private loadSrc: LoadSrc | undefined;
  private loadId = 0;

  constructor(key: string) {
    this.key = key;
    const { audio } = this;
    audio.preload = 'metadata';
    const onDuration = () => {
      if (isFinite(audio.duration) && audio.duration > 0) this.update({ duration: audio.duration });
    };
    audio.addEventListener('loadedmetadata', onDuration);
    audio.addEventListener('durationchange', onDuration);
    audio.addEventListener('timeupdate', () => {
      if (!audio.ended) this.update({ currentTime: audio.currentTime });
    });
    audio.addEventListener('ended', () => this.update({ playing: false, currentTime: 0 }));
    audio.addEventListener('play', () => {
      if (audio.paused) return;
      pauseOtherPlayback(this);
      this.update({ playing: true });
    });
    audio.addEventListener('pause', () => this.update({ playing: false, loading: false }));
    audio.addEventListener('waiting', () => {
      if (!audio.paused) this.update({ loading: true });
    });
    audio.addEventListener('playing', () => this.update({ loading: false }));
    audio.addEventListener('error', () => this.recover());
  }

  get idle(): boolean {
    return !this.state.loading && !this.state.playing && this.state.currentTime === 0;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = () => this.state;

  open(src: string): void {
    if (this.state.src === src) return;
    this.releaseBlob?.();
    this.releaseBlob = retainCachedBlobUrl(src);
    if (src !== this.stream?.url && src !== this.stream?.retryUrl) this.closeStream();
    this.audio.src = src;
    this.update({ src, failure: null });
  }

  toggle(loadSrc?: LoadSrc, openStream?: () => Promise<AudioStream | null>): void {
    if (this.state.src) {
      if (this.audio.paused) this.play();
      else this.audio.pause();
      return;
    }
    if (!loadSrc || this.state.loading) return;
    pauseOtherPlayback(this);
    this.loadSrc = loadSrc;
    void this.load(openStream);
  }

  seek(time: number): void {
    this.audio.currentTime = time;
    this.update({ currentTime: this.audio.currentTime });
  }

  pause(): void {
    this.loadId++;
    this.audio.pause();
    this.update({ loading: false });
  }

  stop(): void {
    this.pause();
    this.audio.removeAttribute('src');
    this.releaseBlob?.();
    this.releaseBlob = null;
    this.closeStream();
    this.update(IDLE);
  }

  applyVolume(): void {
    this.audio.volume = audioVolume.volume;
    this.audio.muted = audioVolume.muted;
  }

  private async load(
    openStream?: () => Promise<AudioStream | null>,
    startAt = 0,
    autoPlay = true
  ): Promise<void> {
    const id = ++this.loadId;
    this.update({ loading: true, failure: null });
    const stream = (await openStream?.().catch(() => null)) ?? null;
    if (id !== this.loadId) {
      stream?.close();
      return;
    }
    if (stream) this.stream = stream;
    const src = stream?.url ?? (await this.loadSrc?.().catch(() => null)) ?? null;
    if (id !== this.loadId) return;
    this.update({ loading: false });
    if (!src) {
      this.update({ failure: 'load' });
      return;
    }
    this.open(src);
    if (startAt > 0) this.audio.currentTime = startAt;
    if (autoPlay) this.play();
  }

  /** A stream gets a second try, then the whole file is loaded; anything else can't be played. */
  private recover(): void {
    const { stream } = this;
    const { src, playing } = this.state;
    if (!src) return;
    const at = this.audio.currentTime;
    if (stream && src === stream.url) {
      this.open(stream.retryUrl);
      if (at > 0) this.audio.currentTime = at;
      if (playing) this.play();
      return;
    }
    this.audio.removeAttribute('src');
    this.releaseBlob?.();
    this.releaseBlob = null;
    this.closeStream();
    this.update({ src: null, playing: false, loading: false, currentTime: 0 });
    if (stream) void this.load(undefined, at, playing);
    else this.update({ failure: 'play' });
  }

  private closeStream(): void {
    this.stream?.close();
    this.stream = null;
  }

  private play(): void {
    this.applyVolume();
    this.audio.play().catch(() => {});
  }

  private update(patch: Partial<AudioPlaybackState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
}

/** The audio of an open room. It lives here because the timeline drops rows that scroll away. */
export class AudioPlaybacks {
  private items = new Map<string, AudioPlayback>();

  get(entryId: string, eventId: string | null): AudioPlayback {
    const galleryIndex = /#\d+$/.exec(entryId)?.[0] ?? '';
    const key = eventId ? eventId + galleryIndex : entryId;
    let playback = this.items.get(key);
    if (!playback) {
      // While it was still sending, the message had no event ID
      playback = this.items.get(entryId) ?? new AudioPlayback(key);
      this.items.delete(entryId);
      playback.key = key;
      this.items.set(key, playback);
    }
    return playback;
  }

  attach(playback: AudioPlayback): () => void {
    this.items.set(playback.key, playback);
    playback.rows++;
    return () => {
      playback.rows--;
      this.stopWhere((item) => item.rows === 0 && item.idle);
    };
  }

  stopDeleted(isDeleted: (eventId: string) => boolean): void {
    this.stopWhere((item) => isDeleted(item.key.replace(/#\d+$/, '')));
  }

  stopAll(): void {
    this.stopWhere(() => true);
  }

  private stopWhere(matches: (playback: AudioPlayback) => boolean): void {
    for (const playback of Array.from(this.items.values())) {
      if (!matches(playback)) continue;
      this.items.delete(playback.key);
      playback.stop();
    }
  }
}

export const AudioPlaybacksContext = createContext<AudioPlaybacks | null>(null);

export interface AudioSource {
  entryId: string;
  eventId: string | null;
  src: string | null;
  loadSrc?: LoadSrc;
  /** Null when the audio should be loaded whole instead */
  openStream?: () => Promise<AudioStream | null>;
  durationMs?: number;
}

export function useAudioPlayback({
  entryId,
  eventId,
  src,
  loadSrc,
  openStream,
  durationMs,
}: AudioSource) {
  const shared = useContext(AudioPlaybacksContext);
  const [own] = useState(() => new AudioPlaybacks());
  const playback = (shared ?? own).get(entryId, eventId);
  const state = useSyncExternalStore(playback.subscribe, playback.getState);

  useEffect(() => (shared ?? own).attach(playback), [shared, own, playback]);
  useEffect(() => () => own.stopAll(), [own]);
  useEffect(() => {
    if (src && (playback.idle || !playback.getState().src)) playback.open(src);
  }, [playback, src]);

  const duration =
    state.duration ?? (durationMs !== undefined && durationMs > 0 ? durationMs / 1000 : null);
  return {
    ...state,
    duration,
    toggle: () => playback.toggle(loadSrc, openStream),
    seek: (time: number) => playback.seek(time),
  };
}
