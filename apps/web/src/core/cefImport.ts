import {
  ACCOUNTS_KEY,
  readAccountsState,
  type AccountsState,
  type KeyValueStore,
} from './accountsState';
import { UPSTREAM_ACCOUNTS_KEY, UPSTREAM_SINGLE_ACCOUNT_KEY } from '@/util/namespace';
import {
  STORAGE_KEY_ACTIVE_ACCOUNT,
  STORAGE_KEY_CUSTOM_THEMES,
  STORAGE_KEY_KEYBINDS,
  STORAGE_KEY_LANGUAGE,
  STORAGE_KEY_LAST_HOMESERVER,
  STORAGE_KEY_MESSAGE_LAYOUT,
  STORAGE_KEY_MESSAGE_LAYOUT_MOBILE,
  STORAGE_KEY_MIRROR_RTL,
  STORAGE_KEY_PREFERENCES,
  STORAGE_KEY_THEME,
} from '@/const/storageKeys';

/**
 * One-time WebKitGTK -> CEF account import (#436), frontend half: pure validation and
 * application of the entries the native side (`cef_migration_import`) read from the
 * legacy profile. Kept free of Tauri and the DOM so it is unit-testable with synthetic
 * storage; `bridge/cefBootstrap.ts` drives it before any account enumeration.
 *
 * Rules: never overwrite a populated CEF profile; malformed input writes nothing;
 * a failed apply rolls back its own writes (the native durable marker is only set by
 * the caller after this returns an active user id).
 */

export interface CefImportEntry {
  key: string;
  value: string;
}

const MAX_ENTRIES = 1024;
const MAX_VALUE_CHARS = 262_144;
const MAX_TOTAL_CHARS = 4 * 1024 * 1024;

/** Keys copied verbatim when present; mirrors the native allowlist exactly. */
const GLOBAL_KEYS = new Set<string>([
  ACCOUNTS_KEY,
  UPSTREAM_ACCOUNTS_KEY,
  UPSTREAM_SINGLE_ACCOUNT_KEY,
  STORAGE_KEY_ACTIVE_ACCOUNT,
  STORAGE_KEY_PREFERENCES,
  STORAGE_KEY_THEME,
  STORAGE_KEY_CUSTOM_THEMES,
  STORAGE_KEY_MESSAGE_LAYOUT,
  STORAGE_KEY_MESSAGE_LAYOUT_MOBILE,
  STORAGE_KEY_KEYBINDS,
  STORAGE_KEY_LANGUAGE,
  STORAGE_KEY_MIRROR_RTL,
  STORAGE_KEY_LAST_HOMESERVER,
  'wz_sidebar_view',
  'wz_space_order',
  'wz_pinned_subspaces',
  'wz_closed_nav_categories',
  'wz_open_lobby_categories',
  'wz_members_panel',
  'wz_room_list_width',
  'wz_thread_panel_width',
  'wz_members_panel_width',
  'wz_widgets_panel_width',
  'wz_call_devices',
  'wz_spellcheck_words',
  'mudrix.updates.prereleases',
]);

/** Bases other code scopes per account as `base::userId`; imported users only. */
const SCOPED_PREFIXES = new Set<string>([
  'wz_current_space',
  'wz_last_rooms',
  'wz_whats_new_seen',
  'wz_custom_status',
  'wz_presence_support',
  'wz_space_children',
  'wz_autojoin_done',
  'wz_gif_recent',
]);

export function isCefImportKey(key: string, userIds: ReadonlySet<string>): boolean {
  if (GLOBAL_KEYS.has(key)) return true;
  if (key.startsWith('wz_oidc_client_id_')) return true;
  const scopedAt = key.indexOf('::');
  if (scopedAt > 0) {
    return SCOPED_PREFIXES.has(key.slice(0, scopedAt)) && userIds.has(key.slice(scopedAt + 2));
  }
  const flagged = 'mudrix.userFlagSet2.';
  if (key.startsWith(flagged)) return userIds.has(key.slice(flagged.length));
  return false;
}

/** Records that this CEF profile already verified the durable migration marker. */
export const CEF_SETTLED_KEY = 'mudrix.cefMigrationSettled';

export function cefMigrationSettled(storage: Pick<KeyValueStore, 'getItem'>): boolean {
  return storage.getItem(CEF_SETTLED_KEY) === '1';
}

/** A CEF profile that already holds an account registry is never overwritten. */
export function cefStoragePopulated(storage: KeyValueStore): boolean {
  return (
    storage.getItem(ACCOUNTS_KEY) !== null ||
    storage.getItem(UPSTREAM_ACCOUNTS_KEY) !== null ||
    storage.getItem(UPSTREAM_SINGLE_ACCOUNT_KEY) !== null
  );
}

/**
 * Whether this document must wait on the native migration check before the app may
 * enumerate accounts. False once the profile has verified the durable marker, and
 * false once it holds any account registry — including the empty registry a logout
 * leaves behind — because no import can happen in either case. Documents after a
 * sign-in, sign-out or account switch are always in that state, and they must not
 * gate first render on a Tauri invoke: on CEF hard-navigation documents such an
 * invoke can pend indefinitely, which left the loading shell up forever (#437).
 * The durable marker write itself is best-effort and retried on a later launch.
 */
export function cefMigrationCheckNeeded(storage: KeyValueStore): boolean {
  return !cefMigrationSettled(storage) && !cefStoragePopulated(storage);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function optionalString(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  return value === undefined || value === null || typeof value === 'string';
}

function validUserId(userId: string): boolean {
  if (!userId.startsWith('@')) return false;
  const at = userId.indexOf(':');
  if (at <= 1 || at === userId.length - 1) return false;
  return !/[\s@]/.test(userId.slice(1, at)) && !/\s/.test(userId.slice(at + 1));
}

const STORE_LOCATION =
  /^(mudrix|wizardchat)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Structural check of one stored account; returns its user id or null. Values stay opaque. */
function validateStoredAccount(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.session) || !isRecord(value.store)) return null;
  const session = value.session;
  const userId = nonEmptyString(session, 'userId');
  if (!userId || !validUserId(userId)) return null;
  if (!nonEmptyString(session, 'accessToken') || !nonEmptyString(session, 'deviceId')) return null;
  const homeserver = nonEmptyString(session, 'homeserverUrl');
  if (!homeserver) return null;
  try {
    const url = new URL(homeserver);
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.host) return null;
  } catch {
    return null;
  }
  if (!optionalString(session, 'refreshToken') || !optionalString(session, 'oauthClientId'))
    return null;
  const location = nonEmptyString(value.store, 'location');
  if (!location || !STORE_LOCATION.test(location)) return null;
  const passphrase = value.store.passphrase;
  if (
    passphrase !== undefined &&
    passphrase !== null &&
    !(typeof passphrase === 'string' && passphrase.length > 0)
  )
    return null;
  return userId;
}

interface ImportPlan {
  entries: Map<string, string>;
  active: string;
  userIds: Set<string>;
}

function planImport(entries: CefImportEntry[]): ImportPlan | null {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_ENTRIES) return null;
  const byKey = new Map<string, string>();
  let total = 0;
  for (const entry of entries) {
    if (
      !isRecord(entry) ||
      typeof entry.key !== 'string' ||
      entry.key.length === 0 ||
      entry.key.length > 512 ||
      typeof entry.value !== 'string' ||
      entry.value.length > MAX_VALUE_CHARS ||
      entry.value.includes('\0') ||
      byKey.has(entry.key)
    )
      return null;
    total += entry.value.length;
    if (total > MAX_TOTAL_CHARS) return null;
    byKey.set(entry.key, entry.value);
  }

  const sourceKey = [ACCOUNTS_KEY, UPSTREAM_ACCOUNTS_KEY, UPSTREAM_SINGLE_ACCOUNT_KEY].find((key) =>
    byKey.has(key)
  );
  if (!sourceKey) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(byKey.get(sourceKey) as string);
  } catch {
    return null;
  }

  let userIds: Set<string>;
  let active: string | null;
  if (sourceKey === UPSTREAM_SINGLE_ACCOUNT_KEY) {
    const userId = validateStoredAccount(parsed);
    if (!userId) return null;
    userIds = new Set([userId]);
    active = userId;
  } else {
    if (!isRecord(parsed)) return null;
    const accounts = parsed.accounts;
    if (!isRecord(accounts)) return null;
    const ids = Object.keys(accounts);
    if (ids.length === 0) return null;
    for (const [key, account] of Object.entries(accounts)) {
      if (validateStoredAccount(account) !== key) return null;
    }
    userIds = new Set(ids);
    const rawActive = parsed.active;
    if (rawActive !== undefined && rawActive !== null && typeof rawActive !== 'string') return null;
    const wzActive = byKey.get(STORAGE_KEY_ACTIVE_ACCOUNT);
    if (typeof rawActive === 'string' && userIds.has(rawActive)) active = rawActive;
    else if (wzActive !== undefined && userIds.has(wzActive)) active = wzActive;
    else return null;
  }

  const wzActive = byKey.get(STORAGE_KEY_ACTIVE_ACCOUNT);
  if (wzActive !== undefined && !userIds.has(wzActive)) return null;

  const planned = new Map<string, string>();
  // A repaired active pointer is written back into the registry entry itself, so the
  // stored state (not just the wz mirror) names the same account.
  const sourceValue =
    sourceKey !== UPSTREAM_SINGLE_ACCOUNT_KEY && isRecord(parsed) && parsed.active !== active
      ? JSON.stringify({ ...parsed, active })
      : (byKey.get(sourceKey) as string);
  planned.set(sourceKey, sourceValue);
  planned.set(STORAGE_KEY_ACTIVE_ACCOUNT, active);
  for (const [key, value] of byKey) {
    // Exactly one registry entry is imported (the effective source); the other
    // registry keys are stale alternates, never co-imported.
    if (
      key === sourceKey ||
      key === STORAGE_KEY_ACTIVE_ACCOUNT ||
      key === ACCOUNTS_KEY ||
      key === UPSTREAM_ACCOUNTS_KEY ||
      key === UPSTREAM_SINGLE_ACCOUNT_KEY
    )
      continue;
    if (isCefImportKey(key, userIds)) planned.set(key, value);
  }
  return { entries: planned, active, userIds };
}

function sameAccounts(state: AccountsState, plan: ImportPlan): boolean {
  if (state.active !== plan.active) return false;
  const ids = Object.keys(state.accounts);
  return ids.length === plan.userIds.size && ids.every((id) => plan.userIds.has(id));
}

/**
 * Validates and writes the import into `storage`, returning the active user id on
 * verified success and null (with storage restored) otherwise.
 */
export function applyCefImport(storage: KeyValueStore, entries: CefImportEntry[]): string | null {
  if (cefStoragePopulated(storage)) return null;
  const plan = planImport(entries);
  if (!plan) return null;

  const snapshotKeys = new Set<string>([
    ...plan.entries.keys(),
    ACCOUNTS_KEY,
    UPSTREAM_ACCOUNTS_KEY,
    UPSTREAM_SINGLE_ACCOUNT_KEY,
    STORAGE_KEY_ACTIVE_ACCOUNT,
  ]);
  const snapshot = new Map<string, string | null>();
  try {
    for (const key of snapshotKeys) snapshot.set(key, storage.getItem(key));
    for (const [key, value] of plan.entries) storage.setItem(key, value);
    if (!sameAccounts(readAccountsState(storage), plan)) throw new Error('unverified import');
    // Non-registry entries must have landed verbatim (the registry entry itself is
    // compared structurally above: reading it may migrate a legacy key).
    for (const [key, value] of plan.entries) {
      if (
        key === ACCOUNTS_KEY ||
        key === UPSTREAM_ACCOUNTS_KEY ||
        key === UPSTREAM_SINGLE_ACCOUNT_KEY
      )
        continue;
      if (storage.getItem(key) !== value) throw new Error('unverified import');
    }
  } catch {
    for (const [key, value] of snapshot) {
      try {
        if (value === null) storage.removeItem(key);
        else storage.setItem(key, value);
      } catch {
        // Best-effort rollback of our own writes; the legacy profile is untouched.
      }
    }
    return null;
  }
  return plan.active;
}
