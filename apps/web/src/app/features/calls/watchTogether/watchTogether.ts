import { atom } from 'jotai';
import { atomWithStorage } from 'jotai/utils';
import { STORAGE_KEY_WATCH_VOLUME, STORAGE_KEY_YOUTUBE_CONSENT } from '@/const/storageKeys';
import { mudrixKey, upstreamKey } from '@/util/namespace';

export const WATCH_TOPIC = mudrixKey('watch');
/** The data topic of the upstream base: still understood so both apps can watch together */
export const UPSTREAM_WATCH_TOPIC = upstreamKey('watch');
/** The most videos that can wait in the queue, and how many played ones are remembered. */
export const QUEUE_LIMIT = 100;
export const HISTORY_LIMIT = 20;

/** A video waiting in the queue (or one that has played), and who put it there. */
export interface QueueItem {
  id: string;
  videoId: string;
  addedBy: string;
}

export interface WatchState {
  videoId: string;
  startedBy: string;
  playing: boolean;
  position: number;
  at: number;
  rate: number;
  version: number;
  by: string;
  waitingFor: string | null;
  /** Who queued the playing video (the person who started watching, for the first one). */
  addedBy: string;
  queue: QueueItem[];
  history: QueueItem[];
}

/** A state from another app, which may be from a version without the queue. */
export type IncomingWatchState = Omit<WatchState, 'addedBy' | 'queue' | 'history'> &
  Partial<Pick<WatchState, 'addedBy' | 'queue' | 'history'>>;

export interface WatchClock {
  version: number;
  by: string;
}

export type WatchMessage =
  | { t: 'state'; state: IncomingWatchState; sentAt: number }
  | { t: 'stop'; sentAt: number; version: number; by: string }
  | { t: 'request' }
  | { t: 'viewer'; videoId: string | null }
  | { t: 'who' };

export type WatchPatch = Partial<Pick<WatchState, 'playing' | 'position' | 'rate' | 'waitingFor'>>;

export interface WatchActions {
  /** Plays the first video and queues the rest. */
  start: (videoIds: string[]) => void;
  update: (patch: WatchPatch) => void;
  stop: () => void;
  /** Adds videos to the end of the queue; returns how many did not fit. */
  enqueue: (videoIds: string[]) => number;
  remove: (id: string) => void;
  reorder: (ids: string[]) => void;
  playNext: (id: string) => void;
  playNow: (item: QueueItem) => void;
  shuffle: () => void;
  clear: () => void;
  skip: () => void;
  /** The video ended: plays the next one in the queue. Returns whether there was one. */
  advance: (fromVideoId: string) => boolean;
}

export const watchStateAtom = atom<WatchState | null>(null);
export const watchActionsAtom = atom<WatchActions | null>(null);
export const watchDialogOpenAtom = atom(false);
/** Whether the queue panel is open on the call's stage. */
export const watchQueueOpenAtom = atom(false);

export const watchingVideoIdAtom = atom<string | null>(null);
/** Who in the call is watching the shared video, this person included. */
export const watchViewersAtom = atom<string[]>([]);
/** The playing video's length, reported by whoever is watching through this app. */
export const watchDurationAtom = atom(0);
/** The invitation to watch has been put away by this person (until the next video). */
export const watchInviteHiddenAtom = atom(false);
/** Counts up whenever something asks the stage to focus the shared video. */
export const watchFocusRequestAtom = atom(0);
/** Whether the stage is showing the shared video as its focus. */
export const watchFocusedAtom = atom(false);

export interface WatchVolume {
  volume: number;
  muted: boolean;
}

export const watchVolumeAtom = atomWithStorage<WatchVolume>(STORAGE_KEY_WATCH_VOLUME, {
  volume: 100,
  muted: false,
});

export const youtubeConsentAtom = atomWithStorage(STORAGE_KEY_YOUTUBE_CONSENT, false);

export function youtubeWatchUrl(videoId: string, seconds = 0): string {
  const t = Math.floor(seconds);
  return `https://www.youtube.com/watch?v=${videoId}${t > 0 ? `&t=${t}s` : ''}`;
}

/** A small still of the video, from YouTube (only shown to someone already watching it). */
export function youtubeThumbnail(videoId: string): string {
  return `https://i.ytimg.com/vi/${videoId}/mqdefault.jpg`;
}

const TOPIC_SUFFIX = / - Topic$/;
const TITLE_NOISE =
  /\s*[([](?:[^)\]]*\b(?:official|video|audio|lyrics?|visuali[sz]er|mv|hd|4k|remaster(?:ed)?)\b[^)\]]*)[)\]]/gi;

export interface TrackInfo {
  title: string;
  artist: string;
  music: boolean;
}

/** A YouTube title and channel, read as a track: `Artist - Title` videos, VEVO and Topic channels. */
// Titles and authors come from YouTube and are shown as text; drop control characters and cap them
function safeText(value: string): string {
  let clean = '';
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x20 && code !== 0x7f) clean += char;
  }
  return clean.trim().slice(0, 200);
}

export function trackInfo(title: string, author: string): TrackInfo {
  const rawTitle = safeText(title);
  const channel = safeText(author);
  if (TOPIC_SUFFIX.test(channel)) {
    const artist = channel.replace(TOPIC_SUFFIX, '');
    return { title: rawTitle, artist: artist === 'Release' ? '' : artist, music: true };
  }
  const clean = rawTitle.replace(TITLE_NOISE, '').trim() || rawTitle;
  const musicVideo = clean !== rawTitle || /VEVO$/.test(channel);
  const split = musicVideo ? /^(.+?)\s+[-–—]\s+(.+)$/.exec(clean) : null;
  if (split) return { title: split[2], artist: split[1], music: false };
  return { title: clean, artist: channel.replace(/\s*VEVO$/, ''), music: false };
}

export function formatPlaybackTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function expectedPosition(state: WatchState, now = Date.now()): number {
  return state.playing ? state.position + ((now - state.at) / 1000) * state.rate : state.position;
}

export function isNewer(a: WatchClock, b: WatchClock | null): boolean {
  if (!b) return true;
  return a.version > b.version || (a.version === b.version && a.by > b.by);
}

export function sameClock(a: WatchClock, b: WatchClock | null): boolean {
  return !!b && a.version === b.version && a.by === b.by;
}

const ID_RE = /^[\w-]{11}$/;
const LIST_RE = /^[\w-]{10,64}$/;

export function newQueueId(): string {
  return Math.random().toString(36).slice(2, 10);
}

export interface YouTubeLink {
  videoId: string | null;
  listId: string | null;
}

/** A video link, a playlist link, or a video in a playlist. */
export function parseYouTubeLink(input: string): YouTubeLink | null {
  const text = input.trim();
  if (ID_RE.test(text)) return { videoId: text, listId: null };
  let url: URL;
  try {
    url = new URL(text.startsWith('http') ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '');
  const youtube = ['youtu.be', 'youtube.com', 'youtube-nocookie.com'].includes(host);
  const list = youtube ? url.searchParams.get('list') : null;
  const listId = list && LIST_RE.test(list) ? list : null;
  const videoId = parseYouTubeId(text);
  return videoId || listId ? { videoId, listId } : null;
}

function parseQueue(value: unknown, limit: number): QueueItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: QueueItem[] = [];
  for (const raw of value.slice(0, limit)) {
    const item = raw as Record<string, unknown> | null;
    if (
      item &&
      typeof item.id === 'string' &&
      item.id.length <= 64 &&
      typeof item.videoId === 'string' &&
      ID_RE.test(item.videoId) &&
      typeof item.addedBy === 'string'
    ) {
      items.push({ id: item.id, videoId: item.videoId, addedBy: item.addedBy });
    }
  }
  return items;
}

export function parseYouTubeId(input: string): string | null {
  const text = input.trim();
  if (ID_RE.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text.startsWith('http') ? text : `https://${text}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id: string | null = null;
  if (host === 'youtu.be') {
    id = url.pathname.slice(1).split('/')[0];
  } else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id =
      url.searchParams.get('v') ??
      /^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(url.pathname)?.[1] ??
      null;
  }
  return id && ID_RE.test(id) ? id : null;
}

export function parseWatchMessage(payload: unknown): WatchMessage | null {
  if (!payload || typeof payload !== 'object') return null;
  const msg = payload as Record<string, unknown>;
  if (msg.t === 'request') return { t: 'request' };
  if (msg.t === 'who') return { t: 'who' };
  if (msg.t === 'viewer') {
    return {
      t: 'viewer',
      videoId: typeof msg.videoId === 'string' && ID_RE.test(msg.videoId) ? msg.videoId : null,
    };
  }
  if (msg.t === 'stop' && typeof msg.sentAt === 'number') {
    return {
      t: 'stop',
      sentAt: msg.sentAt,
      version: typeof msg.version === 'number' ? msg.version : 0,
      by: typeof msg.by === 'string' ? msg.by : '',
    };
  }
  if (msg.t !== 'state' || typeof msg.sentAt !== 'number') return null;
  const s = msg.state as Record<string, unknown> | undefined;
  if (
    !s ||
    typeof s.videoId !== 'string' ||
    !ID_RE.test(s.videoId) ||
    typeof s.startedBy !== 'string' ||
    typeof s.playing !== 'boolean' ||
    typeof s.position !== 'number' ||
    !Number.isFinite(s.position) ||
    typeof s.at !== 'number'
  ) {
    return null;
  }
  return {
    t: 'state',
    sentAt: msg.sentAt,
    state: {
      videoId: s.videoId,
      startedBy: s.startedBy,
      playing: s.playing,
      position: Math.max(0, s.position),
      at: s.at,
      rate: typeof s.rate === 'number' && s.rate >= 0.25 && s.rate <= 2 ? s.rate : 1,
      version: typeof s.version === 'number' ? s.version : 0,
      by: typeof s.by === 'string' ? s.by : s.startedBy,
      waitingFor: typeof s.waitingFor === 'string' ? s.waitingFor : null,
      addedBy: typeof s.addedBy === 'string' ? s.addedBy : undefined,
      queue: parseQueue(s.queue, QUEUE_LIMIT),
      history: parseQueue(s.history, HISTORY_LIMIT),
    },
  };
}
