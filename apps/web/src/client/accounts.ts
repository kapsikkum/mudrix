import type { MatrixCredentials } from './types';
import { SESSION_KEY_OPEN_URL, STORAGE_KEY_ACCOUNT_PROFILE } from '@/const/storageKeys';
import { publicUrl } from '@/util/publicUrl';
import {
  activeAccount,
  listAccounts as listStored,
  removeAccount as removeStored,
  setActive,
  storedAccount,
  type StoredAccount,
} from '@/core/storage';

export type AccountsMap = Record<string, MatrixCredentials>;

export function toCredentials(account: StoredAccount): MatrixCredentials {
  const { session, store } = account;
  return {
    userId: session.userId,
    accessToken: session.accessToken,
    deviceId: session.deviceId,
    homeserverUrl: session.homeserverUrl,
    session,
    store,
  };
}

export function loadAccounts(): AccountsMap {
  return Object.fromEntries(listStored().map((a) => [a.session.userId, toCredentials(a)]));
}

export function listAccounts(): MatrixCredentials[] {
  return listStored().map(toCredentials);
}

export function getActiveAccountId(): string | null {
  return activeAccount()?.session.userId ?? null;
}

/**
 * Has the next page load open `url`. The load itself can't be given the address: an open dialog
 * takes its own history entry back while the page goes away, which cancels the navigation.
 */
export function openAfterReload(url: string): void {
  sessionStorage.setItem(SESSION_KEY_OPEN_URL, url);
}

/**
 * Before anything reads the address or the active account: goes where `openAfterReload` asked, and
 * makes the account in `?account=` active. push-sw.js adds that when a notification opens a room,
 * as it need not be for the active account.
 */
export function applyRequestedAddress(): void {
  const requested = sessionStorage.getItem(SESSION_KEY_OPEN_URL);
  sessionStorage.removeItem(SESSION_KEY_OPEN_URL);
  if (requested) window.history.replaceState(null, '', requested);

  const url = new URL(window.location.href);
  const userId = url.searchParams.get('account');
  if (userId === null) return;
  url.searchParams.delete('account');
  const known = storedAccount(userId) !== null;
  if (known) setActive(userId);
  // Signed out since: the room isn't the other accounts' business
  window.history.replaceState(null, '', known ? url : publicUrl(''));
}

export function removeAccount(userId: string): void {
  removeStored(userId);
}

export interface AccountProfile {
  displayName: string | null;
  avatarUrl: string | null;
}

const profileKey = (userId: string) => `${STORAGE_KEY_ACCOUNT_PROFILE}::${userId}`;

export function storedAccountProfile(userId: string): AccountProfile | null {
  try {
    const raw = localStorage.getItem(profileKey(userId));
    return raw ? (JSON.parse(raw) as AccountProfile) : null;
  } catch {
    return null;
  }
}

export function rememberAccountProfile(userId: string, profile: AccountProfile): void {
  try {
    localStorage.setItem(profileKey(userId), JSON.stringify(profile));
  } catch {
    // storage full or blocked
  }
}
