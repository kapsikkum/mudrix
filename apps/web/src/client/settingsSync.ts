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
import {
  legacyMudrixKey,
  mudrixKey,
  UPSTREAM_LEGACY_SETTINGS_TYPE,
  upstreamKey,
} from '@/util/namespace';
import {
  FORM_FACTOR_SETTINGS_TYPE,
  UPSTREAM_FORM_FACTOR_SETTINGS_TYPE,
  combineFormFactor,
  mergeFormFactorForWrite,
  pickFormFactorContent,
  splitFormFactor,
  stableJson,
} from '@/client/formFactorSettings';

/**
 * Privacy model: this is Matrix *account data*. Other users can never read it (it is not part of
 * any room or profile), but it is not end-to-end encrypted, so the homeserver admin can. Only
 * non-secret appearance/behaviour choices belong here. Never add tokens, keys, GIF favourites
 * (an encrypted GIF favourite carries its decryption key) or anything that identifies private
 * rooms. Anything other users should see goes in the extended profile instead, deliberately.
 */
export const SETTINGS_ACCOUNT_DATA_TYPE = mudrixKey('settings');

/**
 * Where earlier Mudrix versions kept the settings. Every save also writes it, so a device that
 * has not updated yet keeps following the account's settings. Because current versions always
 * write both, the two only differ when one of those older devices changed something, which makes
 * this copy the fresher one: it is read first.
 */
export const PREVIOUS_SETTINGS_ACCOUNT_DATA_TYPE = legacyMudrixKey('settings');

/** Every name a save writes. */
export const SETTINGS_WRITE_TYPES = [
  SETTINGS_ACCOUNT_DATA_TYPE,
  PREVIOUS_SETTINGS_ACCOUNT_DATA_TYPE,
] as const;

/** The settings of the upstream base this app is built on (flat, not nested). */
export const UPSTREAM_SETTINGS_ACCOUNT_DATA_TYPE = upstreamKey('settings');

/** The upstream base's older web app event. */
export const LEGACY_SETTINGS_ACCOUNT_DATA_TYPE = UPSTREAM_LEGACY_SETTINGS_TYPE;

/**
 * Every account-wide settings event, best source first. The upstream ones are only a fallback
 * until the first save writes a Mudrix event, and are never written: an account signed in to both
 * apps must not have one overwrite the other's settings.
 */
export const ACCOUNT_SETTINGS_READ_TYPES = [
  PREVIOUS_SETTINGS_ACCOUNT_DATA_TYPE,
  SETTINGS_ACCOUNT_DATA_TYPE,
  UPSTREAM_SETTINGS_ACCOUNT_DATA_TYPE,
  LEGACY_SETTINGS_ACCOUNT_DATA_TYPE,
] as const;

/** Every settings event this device follows: the account-wide ones and its form factor's. */
export const SETTINGS_READ_TYPES = [
  ...ACCOUNT_SETTINGS_READ_TYPES,
  FORM_FACTOR_SETTINGS_TYPE,
  UPSTREAM_FORM_FACTOR_SETTINGS_TYPE,
] as const;

/** The content of each settings event the account has, by event type. */
export type SettingsContents = Partial<Record<string, unknown>>;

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

/** The first account-wide settings event the account has, in the order of `ACCOUNT_SETTINGS_READ_TYPES`. */
export function pickSettingsContent(contents: SettingsContents): unknown {
  return ACCOUNT_SETTINGS_READ_TYPES.map((type) => contents[type]).find(
    (content) => content && typeof content === 'object'
  );
}

/**
 * The settings the account has saved for this device (empty when it has none): the account-wide
 * ones, with this form factor's in place of the account-wide copies.
 */
export function readSettings(contents: SettingsContents): Partial<SyncedSettings> {
  const formFactor = parseSettings(
    pickFormFactorContent(contents, hasMudrixSettings(contents))
  ).preferences;
  return combineFormFactor(parseSettings(pickSettingsContent(contents)), formFactor);
}

/** Whether this account has saved Mudrix settings yet (as opposed to only the upstream base's). */
export function hasMudrixSettings(contents: SettingsContents): boolean {
  return SETTINGS_WRITE_TYPES.some((type) => contents[type] && typeof contents[type] === 'object');
}

export function settingsEqual(a: Partial<SyncedSettings>, b: Partial<SyncedSettings>): boolean {
  return stableJson(a) === stableJson(b);
}

/**
 * The settings in `after` that differ from `before`. Only these are applied when the account's
 * settings change, so a choice made here that is not saved yet is not undone by them.
 */
export function changedSettings(
  before: Partial<SyncedSettings>,
  after: Partial<SyncedSettings>
): Partial<SyncedSettings> {
  const differs = (a: unknown, b: unknown) => stableJson(a) !== stableJson(b);
  const pick = <T extends object>(from: T, old: Partial<T>): Partial<T> =>
    Object.fromEntries(
      Object.entries(from).filter(([key, value]) => differs(value, old[key as keyof T]))
    ) as Partial<T>;
  const { preferences, ...rest } = after;
  const out: Partial<SyncedSettings> = pick(rest, before);
  const prefs = pick(preferences ?? {}, before.preferences ?? {});
  if (Object.keys(prefs).length > 0) out.preferences = prefs;
  return out;
}

/**
 * Remembers what this device saved until the server sends it back. Without it, the answer to an
 * earlier save would undo a choice made since.
 */
export class OwnSaves {
  private readonly pending = new Map<string, string[]>();

  add(type: string, content: unknown): void {
    this.pending.set(type, [...(this.pending.get(type) ?? []), stableJson(content)]);
  }

  /** The save did not reach the server. */
  remove(type: string, content: unknown): void {
    const text = stableJson(content);
    this.pending.set(
      type,
      (this.pending.get(type) ?? []).filter((saved) => saved !== text)
    );
  }

  /** Whether `content`, just received, is one of our saves with a newer one still on its way. */
  isOutdated(type: string, content: unknown): boolean {
    const saves = this.pending.get(type) ?? [];
    const index = saves.indexOf(stableJson(content));
    if (index < 0) return false;
    const newer = saves.slice(index + 1);
    this.pending.set(type, newer);
    return newer.length > 0;
  }
}

/**
 * What to write to the settings event `type`: the content already stored there with only the keys
 * that differ from `current` replaced. Keys this version does not know (written by another app or
 * a newer version) and values nothing here changed are kept instead of being overwritten with
 * this device's copy. With no saved Mudrix settings yet, everything is written.
 */
export function mergeSettingsForWrite(
  contents: SettingsContents,
  type: string,
  next: Partial<SyncedSettings>,
  current: Partial<SyncedSettings>,
  writeAll: boolean
): Record<string, unknown> {
  // A name nothing has been saved under yet starts from the other one, so it is not left partial.
  const stored = [type, ...SETTINGS_WRITE_TYPES]
    .map((name) => contents[name])
    .find((content) => content && typeof content === 'object');
  const base: Record<string, unknown> =
    stored && typeof stored === 'object' ? { ...(stored as Record<string, unknown>) } : {};
  const isChanged = (a: unknown, b: unknown) => writeAll || stableJson(a) !== stableJson(b);

  for (const key of Object.keys(next) as (keyof SyncedSettings)[]) {
    if (key === 'preferences') continue;
    if (isChanged(next[key], current[key])) base[key] = next[key];
  }

  const nextPrefs = next.preferences ?? {};
  const currentPrefs = current.preferences ?? {};
  const storedPrefs = base.preferences;
  const prefs: Record<string, unknown> =
    storedPrefs && typeof storedPrefs === 'object' ? { ...(storedPrefs as object) } : {};
  for (const key of Object.keys(nextPrefs) as (keyof Preferences)[]) {
    if (isChanged(nextPrefs[key], currentPrefs[key])) prefs[key] = nextPrefs[key];
  }
  if (next.preferences) base.preferences = prefs;
  return base;
}

/** One account data write: the event and its whole new content. */
export interface SettingsWrite {
  type: string;
  content: Record<string, unknown>;
}

/**
 * The writes that bring the account in line with `next`, this device's settings: the account-wide
 * events (under both names, see `SETTINGS_WRITE_TYPES`) when an account-wide setting changed, and
 * this form factor's event when one of its settings changed. Each carries only the keys that
 * changed. The first save writes everything, and so does the first one for this form factor.
 */
export function planSettingsWrites(
  contents: SettingsContents,
  next: Partial<SyncedSettings>
): SettingsWrite[] {
  const current = readSettings(contents);
  const hasSaved = hasMudrixSettings(contents);
  const nextParts = splitFormFactor(next);
  const currentParts = splitFormFactor(current);
  const writes: SettingsWrite[] = [];
  if (!hasSaved || !settingsEqual(nextParts.account, currentParts.account)) {
    for (const type of SETTINGS_WRITE_TYPES) {
      writes.push({
        type,
        content: mergeSettingsForWrite(
          contents,
          type,
          nextParts.account,
          currentParts.account,
          !hasSaved
        ),
      });
    }
  }
  const stored = contents[FORM_FACTOR_SETTINGS_TYPE];
  const hasFormFactor = !!stored && typeof stored === 'object';
  if (
    next.preferences &&
    (!hasFormFactor || stableJson(nextParts.formFactor) !== stableJson(currentParts.formFactor))
  ) {
    writes.push({
      type: FORM_FACTOR_SETTINGS_TYPE,
      content: mergeFormFactorForWrite(
        stored,
        nextParts.formFactor,
        currentParts.formFactor,
        !hasFormFactor
      ),
    });
  }
  return writes;
}
