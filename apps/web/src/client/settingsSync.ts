import type { Keybinds, MessageLayout, Preferences, ThemeName } from '@/app/store/atoms';
import {
  DEFAULT_KEYBINDS,
  DEFAULT_PREFERENCES,
  legacySidebarZoom,
} from '@/app/store/atoms/settings';
import { isSidebarZoom } from '@/theme/uiDensity';
import { THEMES } from '@/theme/themes.css';
import { EMOJI_ONLY_SIZES, EMOJI_STYLES } from '@/util/emojiStyle';
import { isCustomThemeId, sanitizeCustomThemes, type CustomTheme } from '@/theme/customThemes';
import { SOUND_KINDS } from '@/util/notificationSounds';

/**
 * Privacy model: this is Matrix *account data*. Other users can never read it (it is not part of
 * any room or profile), but it is not end-to-end encrypted, so the homeserver admin can. Only
 * non-secret appearance/behaviour choices belong here. Never add tokens, keys, GIF favourites
 * (an encrypted GIF favourite carries its decryption key) or anything that identifies private
 * rooms. Anything other users should see goes in the extended profile instead, deliberately.
 *
 * The core owns the events and the merging (crates/core/src/settings_sync.rs); this file only
 * decides which values are fit to use here.
 */

/** Preferences that describe this device (screen size, ...) and so are not synced. */
const DEVICE_ONLY_PREFERENCES: ReadonlySet<keyof Preferences> = new Set([
  'uiZoom',
  // Whether this computer is being streamed is a fact about this computer.
  'streamerMode',
  'reducedMotionApplied',
  // Needs the operating system's permission, which is granted per device.
  'notificationBanners',
  // Whether this device plays soundboard clips, how loud, and who it silences are per-device
  // listening choices (a phone in a pocket and a desktop with speakers differ).
  'soundboardEnabled',
  'soundboardVolume',
  'soundboardMutedUsers',
  // Phones default to off (they keep the keyboard's own), and the dictionaries follow the display
  // language of this device.
  'spellcheckEnabled',
  'spellcheckLanguages',
  // Animations cost battery and data, which matters on a phone but not on a desktop.
  'autoplayGifs',
]);

export interface SyncedSettings {
  theme: ThemeName;
  customThemes: CustomTheme[];
  messageLayout: MessageLayout;
  /** Layout for phones, synced separately so a phone never changes the desktop layout or back. */
  messageLayoutMobile?: MessageLayout;
  language: string;
  preferences: Partial<Preferences>;
  keybinds: Keybinds;
}

const MESSAGE_LAYOUTS: MessageLayout[] = ['classic', 'modern', 'compact'];
const ENUM_VALUES: Partial<Record<keyof Preferences, readonly string[]>> = {
  mediaVisibility: ['always', 'private', 'never'],
  linkPreviews: ['off', 'unencrypted', 'all'],
  avatarPlaceholder: ['logo', 'letter'],
  videoUploadMode: ['original', 'smart', 'fixed'],
  videoUploadHeight: ['1080', '720', '480'],
  videoUploadTarget: ['25', '50', '100', 'server'],
  videoUploadMinSize: ['10', '25', '50', '100'],
  photoUploadSize: ['original', '2560', '1920', '1280'],
  youtubeEmbeds: ['ask', 'on', 'off'],
  spotifyEmbeds: ['ask', 'on', 'off'],
  spotifyCards: ['ask', 'on', 'off'],
  xEmbeds: ['ask', 'on', 'off'],
  instagramEmbeds: ['ask', 'on', 'off'],
  tiktokEmbeds: ['ask', 'on', 'off'],
  redditEmbeds: ['ask', 'on', 'off'],
  facebookEmbeds: ['ask', 'on', 'off'],
  threadsEmbeds: ['ask', 'on', 'off'],
  blueskyEmbeds: ['ask', 'on', 'off'],
  mastodonEmbeds: ['ask', 'on', 'off'],
  pinterestEmbeds: ['ask', 'on', 'off'],
  linkedinEmbeds: ['ask', 'on', 'off'],
  tumblrEmbeds: ['ask', 'on', 'off'],
  makerworldEmbeds: ['ask', 'on', 'off'],
  gifProvider: ['giphy', 'klipy'],
  reducedMotion: ['system', 'on', 'off'],
  chatDensity: ['compact', 'default', 'spacious'],
  streamerMode: ['off', 'on', 'auto'],
  noiseFilter: ['off', 'standard', 'enhanced'],
  timeFormat: ['auto', '12h', '24h'],
  dateFormat: ['long', 'dmy', 'mdy', 'ymd'],
  emojiStyle: EMOJI_STYLES,
  emojiOnlySize: EMOJI_ONLY_SIZES,
  systemDarkTheme: Object.keys(THEMES),
  systemLightTheme: Object.keys(THEMES),
};

const PACK_ID = /^[a-z0-9_-]{0,40}$/;

/** Keeps the sounds this version knows, each with a pack id or 'off'. */
function sanitizeSoundOverrides(raw: unknown): Preferences['soundOverrides'] | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  const out: Preferences['soundOverrides'] = {};
  for (const kind of SOUND_KINDS) {
    const value = input[kind];
    if (typeof value === 'string' && value !== '' && PACK_ID.test(value)) out[kind] = value;
  }
  return out;
}

export function isSyncedPreference(key: string): key is keyof Preferences {
  return key in DEFAULT_PREFERENCES && !DEVICE_ONLY_PREFERENCES.has(key as keyof Preferences);
}

/** Keeps only known, synced preference keys whose value has the right type and an allowed value. */
export function sanitizePreferences(raw: unknown): Partial<Preferences> {
  if (!raw || typeof raw !== 'object') return {};
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(DEFAULT_PREFERENCES)) {
    if (!isSyncedPreference(key) || !(key in input)) continue;
    const value = input[key];
    const expected = DEFAULT_PREFERENCES[key];
    if (typeof value !== typeof expected) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if (key === 'soundOverrides') {
      const overrides = sanitizeSoundOverrides(value);
      if (overrides) out[key] = overrides;
      continue;
    }
    if (
      (key === 'notificationSoundPack' || key === 'notificationMentionSoundPack') &&
      !PACK_ID.test(value as string)
    )
      continue;
    if (key === 'sidebarZoom' && !isSidebarZoom(value)) continue;
    if (key === 'notificationSoundVolume' && ((value as number) < 0 || (value as number) > 100))
      continue;
    // The upstream base calls its logo placeholder 'hat'
    if (key === 'avatarPlaceholder' && value === 'hat') {
      out[key] = 'logo';
      continue;
    }
    const allowed = ENUM_VALUES[key];
    const isCustomThemePick =
      (key === 'systemDarkTheme' || key === 'systemLightTheme') && isCustomThemeId(value);
    if (allowed && !isCustomThemePick && !allowed.includes(value as string)) continue;
    out[key] = value;
  }
  return out as Partial<Preferences>;
}

function sanitizeKeybinds(raw: unknown): Keybinds | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const input = raw as Record<string, unknown>;
  const out: Keybinds = { ...DEFAULT_KEYBINDS };
  let found = false;
  for (const key of Object.keys(out) as (keyof Keybinds)[]) {
    const value = input[key];
    if (typeof value === 'string' && value.length <= 64) {
      out[key] = value;
      found = true;
    }
  }
  return found ? out : undefined;
}

/** The synced subset of the current local preferences, filled with defaults for missing keys. */
export function syncablePreferences(prefs: Partial<Preferences>): Partial<Preferences> {
  return sanitizePreferences({ ...DEFAULT_PREFERENCES, ...prefs });
}

export function parseSettings(raw: unknown): Partial<SyncedSettings> {
  if (!raw || typeof raw !== 'object') return {};
  const content = raw as Record<string, unknown>;
  const settings: Partial<SyncedSettings> = {};

  if (
    typeof content.theme === 'string' &&
    (content.theme in THEMES || isCustomThemeId(content.theme))
  ) {
    settings.theme = content.theme as ThemeName;
  }

  if (Array.isArray(content.customThemes)) {
    settings.customThemes = sanitizeCustomThemes(content.customThemes);
  }

  if (
    typeof content.messageLayout === 'string' &&
    (MESSAGE_LAYOUTS as string[]).includes(content.messageLayout)
  ) {
    settings.messageLayout = content.messageLayout as MessageLayout;
  }

  if (
    typeof content.messageLayoutMobile === 'string' &&
    (MESSAGE_LAYOUTS as string[]).includes(content.messageLayoutMobile)
  ) {
    settings.messageLayoutMobile = content.messageLayoutMobile as MessageLayout;
  }

  if (typeof content.language === 'string' && content.language.trim() !== '') {
    settings.language = content.language;
  }

  // The upstream base keeps the preferences next to the theme instead of in a `preferences` object
  const nested =
    content.preferences && typeof content.preferences === 'object' ? content.preferences : {};
  const merged: Record<string, unknown> = { ...content, ...nested };
  const preferences = sanitizePreferences(merged);
  // Devices from before the sidebar zoom still send their interface density instead.
  if (preferences.sidebarZoom === undefined && typeof merged.uiDensity === 'string') {
    preferences.sidebarZoom = legacySidebarZoom(merged.uiDensity);
  }
  if (Object.keys(preferences).length > 0) settings.preferences = preferences;

  const keybinds = sanitizeKeybinds(content.keybinds);
  if (keybinds) settings.keybinds = keybinds;

  return settings;
}
