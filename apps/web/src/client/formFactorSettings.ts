import type { Preferences } from '@/app/store/atoms';
import { mudrixKey, upstreamKey } from '@/util/namespace';

/**
 * Settings that suit a screen more than a person: how dense, how big and how laid out things
 * are. They are shared by the devices of one form factor instead of the whole account, so a phone
 * and a desktop can each keep their own. See docs/ACCOUNT-DATA-SYNC.md.
 */
export const FORM_FACTOR_PREFERENCES = [
  'groupImages',
  'chatDensity',
  'chatFontSize',
  'alignOwnRight',
  'sidebarZoom',
  'showLastMessage',
  'themedAppIcon',
] as const satisfies readonly (keyof Preferences)[];

export type FormFactor = 'desktop' | 'mobile';

/** Where the settings of one form factor are kept. */
export const formFactorSettingsType = (formFactor: FormFactor): string =>
  mudrixKey(`settings.${formFactor}`);

/** The upstream base's event for them, read only until Mudrix has saved settings. */
export const upstreamFormFactorSettingsType = (formFactor: FormFactor): string =>
  upstreamKey(`settings.${formFactor}`);

/** The web and desktop apps are one form factor; phones and tablets run the mobile apps. */
export const FORM_FACTOR: FormFactor = 'desktop';
export const FORM_FACTOR_SETTINGS_TYPE = formFactorSettingsType(FORM_FACTOR);
export const UPSTREAM_FORM_FACTOR_SETTINGS_TYPE = upstreamFormFactorSettingsType(FORM_FACTOR);

const FORM_FACTOR_KEYS: ReadonlySet<string> = new Set(FORM_FACTOR_PREFERENCES);

export function isFormFactorPreference(key: string): boolean {
  return FORM_FACTOR_KEYS.has(key);
}

/** The same text for equal values, whatever the key order. */
export function stableJson(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value ?? null);
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`)
    .join(',')}}`;
}

interface WithPreferences {
  preferences?: Partial<Preferences>;
}

/** The settings without the form factor ones, and the form factor ones on their own. */
export function splitFormFactor<T extends WithPreferences>(
  settings: T
): { account: T; formFactor: Partial<Preferences> } {
  if (!settings.preferences) return { account: settings, formFactor: {} };
  const account: Record<string, unknown> = {};
  const formFactor: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(settings.preferences)) {
    (isFormFactorPreference(key) ? formFactor : account)[key] = value;
  }
  return {
    account: { ...settings, preferences: account as Partial<Preferences> },
    formFactor: formFactor as Partial<Preferences>,
  };
}

/**
 * The account's settings with this form factor's on top. A form factor setting not saved for this
 * form factor yet keeps following the account-wide copy (where earlier versions saved it), and the
 * first save copies it over.
 */
export function combineFormFactor<T extends WithPreferences>(
  account: T,
  formFactor: Partial<Preferences> | undefined
): T {
  const own = Object.fromEntries(
    Object.entries(formFactor ?? {}).filter(([key]) => isFormFactorPreference(key))
  );
  if (Object.keys(own).length === 0) return account;
  return { ...account, preferences: { ...account.preferences, ...own } };
}

/**
 * The stored form factor event to read: Mudrix's, or the upstream base's while the account has no
 * Mudrix settings yet (the same rule as for the account-wide event).
 */
export function pickFormFactorContent(
  contents: Partial<Record<string, unknown>>,
  hasMudrixSettings: boolean
): unknown {
  const isObject = (content: unknown) => !!content && typeof content === 'object';
  const own = contents[FORM_FACTOR_SETTINGS_TYPE];
  if (isObject(own)) return own;
  const upstream = contents[UPSTREAM_FORM_FACTOR_SETTINGS_TYPE];
  return !hasMudrixSettings && isObject(upstream) ? upstream : undefined;
}

/**
 * What to write to this form factor's event: the stored content with the settings that differ
 * from `current` replaced, or every one of them when nothing is stored yet (`writeAll`).
 */
export function mergeFormFactorForWrite(
  stored: unknown,
  next: Partial<Preferences>,
  current: Partial<Preferences>,
  writeAll: boolean
): Record<string, unknown> {
  const base: Record<string, unknown> =
    stored && typeof stored === 'object' ? { ...(stored as Record<string, unknown>) } : {};
  const storedPrefs = base.preferences;
  const prefs: Record<string, unknown> =
    storedPrefs && typeof storedPrefs === 'object' ? { ...(storedPrefs as object) } : {};
  for (const [key, value] of Object.entries(next)) {
    if (!isFormFactorPreference(key)) continue;
    if (writeAll || stableJson(value) !== stableJson(current[key as keyof Preferences])) {
      prefs[key] = value;
    }
  }
  base.preferences = prefs;
  return base;
}
