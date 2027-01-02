import { atom, type WritableAtom } from 'jotai';
import { MOD_MODIFIER } from '@/app/util/platform';
import {
  LINK_EMBED_DEFAULT_MODES,
  type LinkEmbedMode,
  type LinkEmbedServiceId,
} from '@/util/linkEmbeds';
import {
  DEFAULT_EMOJI_ONLY_SIZE,
  DEFAULT_EMOJI_STYLE,
  type EmojiOnlySize,
  type EmojiStyle,
} from '@/util/emojiStyle';
import { atomWithStorage } from 'jotai/utils';
import { DEFAULT_THEME } from '@/theme/themes.css';
import type { CustomTheme } from '@/theme/customThemes';
import type { NoiseFilter } from '@/call/media';
import {
  screenShareSettings,
  type ScreenShareChoice,
  type ScreenShareFps,
  type ScreenShareQuality,
} from '@/call/screenShareQuality';
import { DEFAULT_SOUND_PACK, type SoundKind } from '@/util/notificationSounds';
import type { ThemeName } from '@/theme/themeTokens';
import { isMobileDevice } from '@/util/desktop';
import { effectiveNotificationBanners } from '@/util/notificationBanners';
import { dictionaryForLocale, isSpellcheckAvailable } from '@/util/spellcheck/languages';
import { detectBrowserLanguage } from '@/i18n/languages';
import {
  STORAGE_KEY_THEME,
  STORAGE_KEY_CUSTOM_THEMES,
  STORAGE_KEY_MESSAGE_LAYOUT,
  STORAGE_KEY_MESSAGE_LAYOUT_MOBILE,
  STORAGE_KEY_PREFERENCES,
  STORAGE_KEY_KEYBINDS,
  STORAGE_KEY_LANGUAGE,
  STORAGE_KEY_MIRROR_RTL,
  STORAGE_KEY_DEVELOPER_MODE,
  STORAGE_KEY_MIC_MUTED,
  STORAGE_KEY_DEAFENED,
} from '@/const/storageKeys';

/** What an avatar of a person without a picture shows. Rooms and spaces always show a letter. */
export type AvatarPlaceholder = 'logo' | 'letter';

export type MessageLayout = 'classic' | 'modern' | 'compact';
export type { ThemeName } from '@/theme/themeTokens';
export type TimeFormatPreference = 'auto' | '12h' | '24h';
export type DateFormatPreference = 'long' | 'dmy' | 'mdy' | 'ymd';
/** Streamer mode: hide private details always, or only while this device shares its screen. */
export type StreamerMode = 'off' | 'on' | 'auto';
export type MediaVisibility = 'always' | 'private' | 'never';
/** Which rooms get link previews from the homeserver attached to sent messages (MSC4095) */
export type LinkPreviews = 'off' | 'unencrypted' | 'all';
/** Videos sent as they are, shrunk to fit a size (smart), or shrunk to one fixed resolution. */
export type VideoUploadMode = 'original' | 'smart' | 'fixed';
export type VideoUploadHeight = '1080' | '720' | '480';
/** Size a smart upload aims for, in MB, or whatever the server allows. */
export type VideoUploadTarget = '25' | '50' | '100' | 'server';
/** Videos smaller than this many MB are never re-encoded. */
export type VideoUploadMinSize = '10' | '25' | '50' | '100';
/** Longest side, in pixels, bigger photos are scaled down to before sending; 'original' keeps them. */
export type PhotoUploadSize = 'original' | '2560' | '1920' | '1280';
/** Link embeds: asked once, then on (cards that can play) or off (no embed at all). */
export type YouTubeEmbeds = LinkEmbedMode;
/** Which service the GIF picker opens on. */
export type GifProviderPreference = 'giphy' | 'klipy';
export type ReducedMotion = 'system' | 'on' | 'off';
export type ChatDensity = 'compact' | 'default' | 'spacious';

export interface Keybinds {
  toggleMute: string;
  toggleDeafen: string;
  toggleVideo: string;
  disconnect: string;
  toggleScreenShare?: string;
  pushToTalk: string;
}

export const DEFAULT_KEYBINDS: Keybinds = {
  toggleMute: '',
  toggleDeafen: '',
  toggleVideo: '',
  disconnect: '',
  toggleScreenShare: `${MOD_MODIFIER}+Shift+KeyE`,
  pushToTalk: '',
};

export interface Preferences {
  slidingSync: boolean;
  typingIndicators: boolean;
  notificationSounds: boolean;
  /** Whether message sounds also play while the app is the window being looked at. */
  notificationSoundsWhenFocused: boolean;
  /** Sound pack for everything without an override of its own. */
  notificationSoundPack: string;
  /** Legacy mention pack; read as soundOverrides.mention (see soundOverridesAtom). */
  notificationMentionSoundPack: string;
  /** 0-100, for message, mention and call sounds. */
  notificationSoundVolume: number;
  /** Per sound: a pack id, or 'off'. A missing key follows notificationSoundPack. */
  soundOverrides: Partial<Record<SoundKind, string>>;
  notificationBanners: boolean;
  sendReadReceipts: boolean;
  prettifyLinks: boolean;
  linkPreviews: LinkPreviews;
  markdown: boolean;
  showRoomAvatars: boolean;
  /** What avatars of people without a picture show: the Mudrix logo or the name's first letter */
  avatarPlaceholder: AvatarPlaceholder;
  /** Sub-space headers in a space's room list show the sub-space's avatar */
  showSpaceAvatars: boolean;
  /** One-line preview of the latest message under a room's name */
  showLastMessage: boolean;
  /** Show direct chats in Home's list instead of a separate tab */
  mergeHomeAndDms: boolean;
  showPresenceDots: boolean;
  colorUsernames: boolean;
  autoplayGifs: boolean;
  /** Show images sent together as one gallery instead of one message each. */
  groupImages: boolean;
  /** Send pictures and videos picked together as one gallery message (MSC4274). */
  sendAsGallery: boolean;
  mediaVisibility: MediaVisibility;
  /** Show room and inviter pictures on invites before joining (MSC4278 `invite_avatars`). */
  inviteAvatars: boolean;
  videoUploadMode: VideoUploadMode;
  videoUploadHeight: VideoUploadHeight;
  videoUploadTarget: VideoUploadTarget;
  videoUploadMinSize: VideoUploadMinSize;
  /** Remove location, camera and other embedded details from photos before sending. */
  photoStripMetadata: boolean;
  photoUploadSize: PhotoUploadSize;
  youtubeEmbeds: YouTubeEmbeds;
  /** Per-service link embeds; YouTube uses youtubeEmbeds above. */
  /** Spotify's own player, in the browser */
  spotifyEmbeds: LinkEmbedMode;
  /** Spotify cards from embeds.now, in the apps: allowing the player doesn't allow these */
  spotifyCards: LinkEmbedMode;
  xEmbeds: LinkEmbedMode;
  instagramEmbeds: LinkEmbedMode;
  tiktokEmbeds: LinkEmbedMode;
  redditEmbeds: LinkEmbedMode;
  facebookEmbeds: LinkEmbedMode;
  threadsEmbeds: LinkEmbedMode;
  blueskyEmbeds: LinkEmbedMode;
  mastodonEmbeds: LinkEmbedMode;
  pinterestEmbeds: LinkEmbedMode;
  linkedinEmbeds: LinkEmbedMode;
  tumblrEmbeds: LinkEmbedMode;
  makerworldEmbeds: LinkEmbedMode;
  gifProvider: GifProviderPreference;
  reducedMotion: ReducedMotion;
  chatFontSize: number;
  chatDensity: ChatDensity;
  /** Room list and member list zoom in percent (synced, unlike the page zoom below). */
  sidebarZoom: number;
  reducedMotionApplied: boolean | null;
  themedAppIcon: boolean;
  excludeInsecureSessions: boolean;
  pushToTalk: boolean;
  /** Page zoom in percent (75-150); describes this device, so it is not synced. */
  uiZoom: number;
  timeFormat: TimeFormatPreference;
  dateFormat: DateFormatPreference;
  /** Keep your own messages on the right in the bubble (classic) layout. */
  alignOwnRight: boolean;
  useSystemAccent: boolean;
  hideMembershipEvents: boolean;
  hideProfileEvents: boolean;
  profileEffects: boolean;
  /** Which colour emoji font draws emoji */
  emojiStyle: EmojiStyle;
  /** Font size of messages that are only emoji */
  emojiOnlySize: EmojiOnlySize;
  /** Turn plain-text emoticons like :) into emoji when sending */
  emoticonsToEmoji: boolean;
  /** Shows message times in the modern layout without hovering. */
  alwaysShowTime: boolean;
  /** Fade new messages in as they arrive */
  messageSendAnimation: boolean;
  streamerMode: StreamerMode;
  /** Share whether you are online (off: you appear offline and nobody's presence is shown) */
  showPresence: boolean;
  /** Desktop app: show the game or music playing on this computer on your profile */
  shareActivity: boolean;
  shareActivityGames: boolean;
  shareActivityMusic: boolean;
  /** Games the person hid from their profile, by lower-case name */
  hiddenActivities: string[];
  /** Programs added by hand: when `exe` is running it counts as the game `name` */
  customActivityApps: { exe: string; name: string }[];
  /** Ask a person's homeserver what software it runs and show it as a badge on their profile */
  showHomeserverSoftware: boolean;
  followSystemTheme: boolean;
  systemDarkTheme: ThemeName;
  systemLightTheme: ThemeName;
  /** Microphone processing before the call hears you. Filters background noise when on (older
   * versions only know this one); `noiseFilter` picks which filter (see `noiseFilterOf`). */
  noiseSuppression: boolean;
  noiseFilter: NoiseFilter;
  echoCancellation: boolean;
  autoGainControl: boolean;
  screenShareQuality: ScreenShareQuality;
  screenShareFps: ScreenShareFps;
  /** null: automatic, from the quality and frame rate */
  screenShareMbps: number | null;
  screenShareCursor: boolean;
  /** Soundboard: hear and play clips in calls. Device-only (see settingsSync). */
  soundboardEnabled: boolean;
  /** 0-100, separate from voice and notification volume. Device-only. */
  soundboardVolume: number;
  /** User ids whose soundboard clips are muted on this device. Device-only. */
  soundboardMutedUsers: string[];
  /** Let people who manage a space move me from one of its voice channels to another. */
  allowVoiceMoves: boolean;
  voiceSounds: Partial<Record<string, boolean>>;
  /** Underline misspelled words in the composer (off on phones, which keep the keyboard's own). */
  spellcheckEnabled: boolean;
  /** Dictionary codes to check against; empty follows the display language. */
  spellcheckLanguages: string[];
  /** Draw cosmetics that come from packs; the built-in ones are always drawn. */
  showCosmeticPacks: boolean;
}

export const themeAtom = atomWithStorage<ThemeName>(STORAGE_KEY_THEME, DEFAULT_THEME);

/** Themes the user made; the theme atom refers to one as custom:<id> */
export const customThemesAtom = atomWithStorage<CustomTheme[]>(STORAGE_KEY_CUSTOM_THEMES, []);

export const messageLayoutAtom = atomWithStorage<MessageLayout>(
  STORAGE_KEY_MESSAGE_LAYOUT,
  'modern'
);

/** Message layout used on phones; null until chosen, when phones follow the main layout. */
export const messageLayoutMobileAtom = atomWithStorage<MessageLayout | null>(
  STORAGE_KEY_MESSAGE_LAYOUT_MOBILE,
  null
);

export const keybindsAtom = atomWithStorage<Keybinds>(STORAGE_KEY_KEYBINDS, DEFAULT_KEYBINDS);

export const DEFAULT_PREFERENCES: Preferences = {
  slidingSync: false,
  typingIndicators: true,
  notificationSounds: true,
  notificationSoundsWhenFocused: false,
  notificationSoundPack: DEFAULT_SOUND_PACK,
  notificationMentionSoundPack: '',
  notificationSoundVolume: 70,
  soundOverrides: {},
  // The desktop app raises its own banners, so they start on there; a browser has to ask first
  notificationBanners: import.meta.env.DESKTOP === true,
  sendReadReceipts: true,
  prettifyLinks: false,
  linkPreviews: 'unencrypted',
  markdown: true,
  showRoomAvatars: true,
  avatarPlaceholder: 'logo',
  showSpaceAvatars: false,
  showLastMessage: false,
  mergeHomeAndDms: false,
  showPresenceDots: true,
  colorUsernames: true,
  autoplayGifs: true,
  groupImages: true,
  sendAsGallery: false,
  mediaVisibility: 'always',
  inviteAvatars: true,
  videoUploadMode: 'original',
  videoUploadHeight: '720',
  videoUploadTarget: '50',
  videoUploadMinSize: '25',
  photoStripMetadata: false,
  photoUploadSize: 'original',
  youtubeEmbeds: LINK_EMBED_DEFAULT_MODES.youtube,
  spotifyEmbeds: LINK_EMBED_DEFAULT_MODES.spotify,
  spotifyCards: 'ask',
  xEmbeds: LINK_EMBED_DEFAULT_MODES.x,
  instagramEmbeds: LINK_EMBED_DEFAULT_MODES.instagram,
  tiktokEmbeds: LINK_EMBED_DEFAULT_MODES.tiktok,
  redditEmbeds: LINK_EMBED_DEFAULT_MODES.reddit,
  facebookEmbeds: LINK_EMBED_DEFAULT_MODES.facebook,
  threadsEmbeds: LINK_EMBED_DEFAULT_MODES.threads,
  blueskyEmbeds: LINK_EMBED_DEFAULT_MODES.bluesky,
  mastodonEmbeds: LINK_EMBED_DEFAULT_MODES.mastodon,
  pinterestEmbeds: LINK_EMBED_DEFAULT_MODES.pinterest,
  linkedinEmbeds: LINK_EMBED_DEFAULT_MODES.linkedin,
  tumblrEmbeds: LINK_EMBED_DEFAULT_MODES.tumblr,
  makerworldEmbeds: LINK_EMBED_DEFAULT_MODES.makerworld,
  gifProvider: 'giphy',
  reducedMotion: 'system',
  chatFontSize: 15,
  chatDensity: 'default',
  sidebarZoom: 100,
  reducedMotionApplied: null,
  themedAppIcon: false,
  excludeInsecureSessions: false,
  pushToTalk: false,
  uiZoom: 100,
  useSystemAccent: false,
  hideMembershipEvents: false,
  hideProfileEvents: true,
  timeFormat: 'auto',
  dateFormat: 'long',
  alignOwnRight: true,
  profileEffects: true,
  emojiStyle: DEFAULT_EMOJI_STYLE,
  emojiOnlySize: DEFAULT_EMOJI_ONLY_SIZE,
  emoticonsToEmoji: true,
  alwaysShowTime: false,
  messageSendAnimation: false,
  streamerMode: 'auto',
  showPresence: false,
  shareActivity: false,
  shareActivityGames: true,
  shareActivityMusic: true,
  hiddenActivities: [],
  customActivityApps: [],
  showHomeserverSoftware: true,
  followSystemTheme: false,
  systemDarkTheme: 'Carbon',
  systemLightTheme: 'Ethereal',
  noiseSuppression: true,
  noiseFilter: 'standard',
  echoCancellation: true,
  autoGainControl: true,
  screenShareQuality: '1080',
  screenShareFps: 30,
  screenShareMbps: null,
  screenShareCursor: true,
  soundboardEnabled: true,
  soundboardVolume: 70,
  soundboardMutedUsers: [],
  allowVoiceMoves: true,
  voiceSounds: {},
  spellcheckEnabled: !isMobileDevice(),
  spellcheckLanguages: [],
  showCosmeticPacks: true,
};

/** The sidebar zoom that stands in for an interface density from before it existed. */
export function legacySidebarZoom(uiDensity: unknown): number {
  if (uiDensity === 'compact') return 90;
  if (uiDensity === 'spacious') return 110;
  return 100;
}

/** The interface density and size choices became the sidebar zoom. */
function migrateUiDensity() {
  try {
    const prefs = JSON.parse(localStorage.getItem(STORAGE_KEY_PREFERENCES) ?? 'null');
    if (!prefs || typeof prefs !== 'object' || !('uiDensity' in prefs || 'uiScale' in prefs)) {
      return;
    }
    if (!('sidebarZoom' in prefs)) prefs.sidebarZoom = legacySidebarZoom(prefs.uiDensity);
    delete prefs.uiDensity;
    delete prefs.uiScale;
    localStorage.setItem(STORAGE_KEY_PREFERENCES, JSON.stringify(prefs));
  } catch {
    // Unreadable preferences: start from the defaults
  }
}
migrateUiDensity();

export const preferencesAtom = atomWithStorage<Preferences>(
  STORAGE_KEY_PREFERENCES,
  DEFAULT_PREFERENCES
);

function preferenceFieldAtom<K extends keyof Preferences>(key: K) {
  return atom(
    (get) => get(preferencesAtom)[key] ?? DEFAULT_PREFERENCES[key],
    (_get, set, value: Preferences[K]) =>
      set(preferencesAtom, (prev) => ({ ...prev, [key]: value }))
  );
}

export const shareActivityAtom = preferenceFieldAtom('shareActivity');
export const shareActivityGamesAtom = preferenceFieldAtom('shareActivityGames');
export const shareActivityMusicAtom = preferenceFieldAtom('shareActivityMusic');
export const hiddenActivitiesAtom = preferenceFieldAtom('hiddenActivities');
export const customActivityAppsAtom = preferenceFieldAtom('customActivityApps');
export const slidingSyncAtom = preferenceFieldAtom('slidingSync');
export const typingIndicatorsAtom = preferenceFieldAtom('typingIndicators');
export const notificationSoundsAtom = preferenceFieldAtom('notificationSounds');
export const notificationSoundsWhenFocusedAtom = preferenceFieldAtom(
  'notificationSoundsWhenFocused'
);
export const notificationSoundPackAtom = preferenceFieldAtom('notificationSoundPack');
export const notificationSoundVolumeAtom = preferenceFieldAtom('notificationSoundVolume');
export const notificationBannersAtom = atom(
  (get) =>
    effectiveNotificationBanners(
      get(preferencesAtom).notificationBanners,
      import.meta.env.DESKTOP === true
    ),
  (_get, set, value: boolean) =>
    set(preferencesAtom, (prev) => ({ ...prev, notificationBanners: value }))
);
export const sendReadReceiptsAtom = preferenceFieldAtom('sendReadReceipts');
export const prettifyLinksAtom = preferenceFieldAtom('prettifyLinks');
export const linkPreviewsAtom = preferenceFieldAtom('linkPreviews');
export const markdownAtom = preferenceFieldAtom('markdown');
export const showRoomAvatarsAtom = preferenceFieldAtom('showRoomAvatars');
export const avatarPlaceholderAtom = preferenceFieldAtom('avatarPlaceholder');
export const showSpaceAvatarsAtom = preferenceFieldAtom('showSpaceAvatars');
export const showLastMessageAtom = preferenceFieldAtom('showLastMessage');
export const mergeHomeAndDmsAtom = preferenceFieldAtom('mergeHomeAndDms');
export const showPresenceDotsAtom = preferenceFieldAtom('showPresenceDots');
export const colorUsernamesAtom = preferenceFieldAtom('colorUsernames');
export const autoplayGifsAtom = preferenceFieldAtom('autoplayGifs');
export const groupImagesAtom = preferenceFieldAtom('groupImages');
export const sendAsGalleryAtom = preferenceFieldAtom('sendAsGallery');
export const mediaVisibilityAtom = preferenceFieldAtom('mediaVisibility');
export const inviteAvatarsAtom = preferenceFieldAtom('inviteAvatars');
export const videoUploadModeAtom = preferenceFieldAtom('videoUploadMode');
export const videoUploadHeightAtom = preferenceFieldAtom('videoUploadHeight');
export const videoUploadTargetAtom = preferenceFieldAtom('videoUploadTarget');
export const videoUploadMinSizeAtom = preferenceFieldAtom('videoUploadMinSize');
export const photoStripMetadataAtom = preferenceFieldAtom('photoStripMetadata');
export const photoUploadSizeAtom = preferenceFieldAtom('photoUploadSize');
export const youtubeEmbedsAtom = preferenceFieldAtom('youtubeEmbeds');
export const spotifyEmbedsAtom = preferenceFieldAtom(
  import.meta.env.DESKTOP === true ? 'spotifyCards' : 'spotifyEmbeds'
);
export const xEmbedsAtom = preferenceFieldAtom('xEmbeds');
export const instagramEmbedsAtom = preferenceFieldAtom('instagramEmbeds');
export const tiktokEmbedsAtom = preferenceFieldAtom('tiktokEmbeds');
export const redditEmbedsAtom = preferenceFieldAtom('redditEmbeds');
export const facebookEmbedsAtom = preferenceFieldAtom('facebookEmbeds');
export const threadsEmbedsAtom = preferenceFieldAtom('threadsEmbeds');
export const blueskyEmbedsAtom = preferenceFieldAtom('blueskyEmbeds');
export const mastodonEmbedsAtom = preferenceFieldAtom('mastodonEmbeds');
export const pinterestEmbedsAtom = preferenceFieldAtom('pinterestEmbeds');
export const linkedinEmbedsAtom = preferenceFieldAtom('linkedinEmbeds');
export const tumblrEmbedsAtom = preferenceFieldAtom('tumblrEmbeds');
export const makerworldEmbedsAtom = preferenceFieldAtom('makerworldEmbeds');

/** The setting behind each service, so the timeline and the settings list stay in step. */
export const linkEmbedModeAtoms = {
  youtube: youtubeEmbedsAtom,
  spotify: spotifyEmbedsAtom,
  x: xEmbedsAtom,
  instagram: instagramEmbedsAtom,
  tiktok: tiktokEmbedsAtom,
  reddit: redditEmbedsAtom,
  facebook: facebookEmbedsAtom,
  threads: threadsEmbedsAtom,
  bluesky: blueskyEmbedsAtom,
  mastodon: mastodonEmbedsAtom,
  pinterest: pinterestEmbedsAtom,
  linkedin: linkedinEmbedsAtom,
  tumblr: tumblrEmbedsAtom,
  makerworld: makerworldEmbedsAtom,
} as unknown as Record<LinkEmbedServiceId, WritableAtom<LinkEmbedMode, [LinkEmbedMode], void>>;
export const gifProviderAtom = preferenceFieldAtom('gifProvider');
export const reducedMotionAtom = preferenceFieldAtom('reducedMotion');
export const chatFontSizeAtom = preferenceFieldAtom('chatFontSize');
export const chatDensityAtom = preferenceFieldAtom('chatDensity');
export const sidebarZoomAtom = preferenceFieldAtom('sidebarZoom');
export const touchUiAtom = atom(false);
export const themedAppIconAtom = preferenceFieldAtom('themedAppIcon');
export const excludeInsecureSessionsAtom = preferenceFieldAtom('excludeInsecureSessions');
export const pushToTalkEnabledAtom = preferenceFieldAtom('pushToTalk');
export const uiZoomAtom = preferenceFieldAtom('uiZoom');
export const useSystemAccentAtom = preferenceFieldAtom('useSystemAccent');
export const hideMembershipEventsAtom = preferenceFieldAtom('hideMembershipEvents');
export const hideProfileEventsAtom = preferenceFieldAtom('hideProfileEvents');
export const timeFormatAtom = preferenceFieldAtom('timeFormat');
export const dateFormatAtom = preferenceFieldAtom('dateFormat');
export const alignOwnRightAtom = preferenceFieldAtom('alignOwnRight');
export const profileEffectsAtom = preferenceFieldAtom('profileEffects');
export const emojiStyleAtom = preferenceFieldAtom('emojiStyle');
export const emojiOnlySizeAtom = preferenceFieldAtom('emojiOnlySize');
export const emoticonsToEmojiAtom = preferenceFieldAtom('emoticonsToEmoji');
export const alwaysShowTimeAtom = preferenceFieldAtom('alwaysShowTime');
export const messageSendAnimationAtom = preferenceFieldAtom('messageSendAnimation');
export const streamerModeAtom = preferenceFieldAtom('streamerMode');
export const showPresenceAtom = preferenceFieldAtom('showPresence');
export const showHomeserverSoftwareAtom = preferenceFieldAtom('showHomeserverSoftware');
export const followSystemThemeAtom = preferenceFieldAtom('followSystemTheme');
export const systemDarkThemeAtom = preferenceFieldAtom('systemDarkTheme');
export const systemLightThemeAtom = preferenceFieldAtom('systemLightTheme');
/** The noise filter picked: off when `noiseSuppression` is off, so older versions stay in step. */
export function noiseFilterOf(prefs: Partial<Preferences>): NoiseFilter {
  if (prefs.noiseSuppression === false) return 'off';
  return prefs.noiseFilter === 'enhanced' ? 'enhanced' : 'standard';
}
export const NOISE_FILTERS: readonly NoiseFilter[] = ['off', 'standard', 'enhanced'];
export const noiseFilterAtom = atom(
  (get) => noiseFilterOf(get(preferencesAtom)),
  (_get, set, value: NoiseFilter) =>
    set(preferencesAtom, (prev) => ({
      ...prev,
      noiseSuppression: value !== 'off',
      noiseFilter: value,
    }))
);
export const echoCancellationAtom = preferenceFieldAtom('echoCancellation');
export const autoGainControlAtom = preferenceFieldAtom('autoGainControl');
export const screenShareCursorAtom = preferenceFieldAtom('screenShareCursor');
export const screenShareChoiceAtom = atom(
  (get): ScreenShareChoice => {
    const prefs = get(preferencesAtom);
    return {
      size: prefs.screenShareQuality ?? DEFAULT_PREFERENCES.screenShareQuality,
      fps: prefs.screenShareFps ?? DEFAULT_PREFERENCES.screenShareFps,
      mbps: prefs.screenShareMbps ?? null,
    };
  },
  (_get, set, { size, fps, mbps }: ScreenShareChoice) =>
    set(preferencesAtom, (prev) => ({
      ...prev,
      screenShareQuality: size,
      screenShareFps: fps,
      screenShareMbps: mbps,
    }))
);
/** What the next screen share is captured and sent with */
export const screenShareSettingsAtom = atom((get) =>
  screenShareSettings(get(screenShareChoiceAtom), get(screenShareCursorAtom))
);
export const soundboardEnabledAtom = preferenceFieldAtom('soundboardEnabled');
export const soundboardVolumeAtom = preferenceFieldAtom('soundboardVolume');
export const soundboardMutedUsersAtom = preferenceFieldAtom('soundboardMutedUsers');
export const allowVoiceMovesAtom = preferenceFieldAtom('allowVoiceMoves');

/**
 * Per-sound pack overrides. Reads fold in the legacy notificationMentionSoundPack as the mention
 * override; writes clear it so removing the override sticks.
 */
export const soundOverridesAtom = atom(
  (get) => {
    const prefs = get(preferencesAtom);
    const overrides = prefs.soundOverrides ?? DEFAULT_PREFERENCES.soundOverrides;
    const legacy = prefs.notificationMentionSoundPack;
    return legacy && !overrides.mention ? { ...overrides, mention: legacy } : overrides;
  },
  (_get, set, value: Preferences['soundOverrides']) =>
    set(preferencesAtom, (prev) => ({
      ...prev,
      soundOverrides: value,
      notificationMentionSoundPack: '',
    }))
);

const prefersDarkQuery =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

/** Live view of the OS colour scheme (true = dark). */
export const systemPrefersDarkAtom = (() => {
  const base = atom<boolean>(prefersDarkQuery?.matches ?? true);
  base.onMount = (set) => {
    if (!prefersDarkQuery) return undefined;
    set(prefersDarkQuery.matches);
    const listener = (e: MediaQueryListEvent) => set(e.matches);
    prefersDarkQuery.addEventListener('change', listener);
    return () => prefersDarkQuery.removeEventListener('change', listener);
  };
  return base;
})();

/** The theme actually applied: the manual choice, or the system-mapped one when following the OS. */
export const effectiveThemeAtom = atom<ThemeName>((get) => {
  if (!get(followSystemThemeAtom)) return get(themeAtom);
  return get(systemPrefersDarkAtom) ? get(systemDarkThemeAtom) : get(systemLightThemeAtom);
});
export const voiceSoundsAtom = preferenceFieldAtom('voiceSounds');

const rawStringStorage = {
  getItem: (key: string, init: string) => localStorage.getItem(key) ?? init,
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
  removeItem: (key: string) => localStorage.removeItem(key),
};

/** Starts as the language i18n shows, because the first sign-in saves it to the account */
export const languageAtom = atomWithStorage<string>(
  STORAGE_KEY_LANGUAGE,
  detectBrowserLanguage(),
  rawStringStorage
);

/** Right-to-left languages mirror the layout unless this is off; read by i18n at startup too */
export const mirrorRtlAtom = atomWithStorage<boolean>(STORAGE_KEY_MIRROR_RTL, true);

export const spellcheckEnabledAtom = preferenceFieldAtom('spellcheckEnabled');
export const showCosmeticPacksAtom = preferenceFieldAtom('showCosmeticPacks');

const storedSpellcheckLanguagesAtom = preferenceFieldAtom('spellcheckLanguages');

/** The dictionaries in use: the chosen ones, or the display language's (else English) when none. */
export const spellcheckLanguagesAtom = atom(
  (get) => {
    const chosen = get(storedSpellcheckLanguagesAtom).filter(isSpellcheckAvailable);
    return chosen.length > 0 ? chosen : [dictionaryForLocale(get(languageAtom)) ?? 'en'];
  },
  (_get, set, codes: string[]) =>
    set(storedSpellcheckLanguagesAtom, codes.filter(isSpellcheckAvailable))
);

export const developerModeAtom = atomWithStorage<boolean>(STORAGE_KEY_DEVELOPER_MODE, false);

export const micMutedAtom = atomWithStorage<boolean>(STORAGE_KEY_MIC_MUTED, false);

export const deafenedAtom = atomWithStorage<boolean>(STORAGE_KEY_DEAFENED, false);
