import { MudrixClient, type LoginIdentifier, type PendingLogin } from '@mudrix/core';
import { setStoredUserId } from '@/const/accountStorage';
import {
  DEVICE_NAME,
  appInfo,
  forgetAccount,
  loadCore,
  rememberSignIn,
  signInWithPassword,
  signInWithPopup,
} from '@/core/client';
import {
  ACCOUNTS_KEY,
  activeAccount,
  newStoreConfig,
  setActive,
  storedAccount,
  updateSession,
  deleteStore,
} from '@/core/storage';
import { clearMediaCache, mediaCacheDbName } from '@/app/features/timeline/message/mediaCache';
import { clearCoreMediaCache } from '@/core/media';
import { queryClient } from '@/app/queryClient';
import { publicUrl } from '@/util/publicUrl';
import { toCredentials } from './accounts';
import type { MatrixCredentials } from './types';

export { DEVICE_NAME, appInfo, loadCore };

const SESSION_END_TIMEOUT_MS = 3000;
const LOGOUT_TIMEOUT_MS = 10_000;

let client: MudrixClient | null = null;
const sessionEndHandlers = new Set<() => Promise<void> | void>();
const subscriptions: { cancel(): void }[] = [];
const invalidHandlers = new Set<(softLogout: boolean) => void>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Native work still running against a client. The timeouts below only bound how long the caller
 * waits; `free()` must not run while the work is still going, so it waits for the real thing.
 */
const pendingClientWork = new WeakMap<MudrixClient, Promise<void>>();

function trackClientWork(target: MudrixClient, work: Promise<unknown>): void {
  const tracked = Promise.resolve(work).then(
    () => undefined,
    () => undefined
  );
  const prior = pendingClientWork.get(target);
  pendingClientWork.set(target, prior ? prior.then(() => tracked) : tracked);
}

async function freeClient(target: MudrixClient): Promise<void> {
  const pending = pendingClientWork.get(target);
  if (pending) await pending;
  pendingClientWork.delete(target);
  target.free();
}

/** Runs `handler` when the server ends the session (signed out elsewhere, token revoked) */
export function onSessionInvalid(handler: (softLogout: boolean) => void): () => void {
  invalidHandlers.add(handler);
  return () => invalidHandlers.delete(handler);
}

/** Runs `handler` before the session ends (sign-out, account switch) */
export function onSessionEnd(handler: () => Promise<void> | void): () => void {
  sessionEndHandlers.add(handler);
  return () => sessionEndHandlers.delete(handler);
}

async function endSession() {
  const target = client;
  const handlers = [...sessionEndHandlers];
  const handlersDone = Promise.allSettled(handlers.map(async (handler) => handler()));
  if (target) trackClientWork(target, handlersDone);
  await Promise.race([handlersDone, sleep(SESSION_END_TIMEOUT_MS)]);
  subscriptions.splice(0).forEach((s) => s.cancel());
  clearCoreMediaCache();
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'clearSession' });
    const registration = await navigator.serviceWorker?.getRegistration();
    (await registration?.getNotifications())?.forEach((n) => n.close());
  } catch {
    // best effort
  }
  if (target) {
    const stopping = target.stopSync();
    trackClientWork(target, stopping);
    await Promise.race([stopping.catch(() => {}), sleep(SESSION_END_TIMEOUT_MS)]);
  }
  client = null;
}

export function getMatrixClient(): MudrixClient {
  if (!client) throw new Error('Not signed in');
  return client;
}

export function getMatrixClientOrNull(): MudrixClient | null {
  return client;
}

/** The browser's call page (bridge/browserCall.ts) uses the app's signed-in client */
export function adoptClient(adopted: MudrixClient) {
  client = adopted;
}

export function normalizeUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return /^https?:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function loadCredentials(): MatrixCredentials | null {
  const account = activeAccount();
  return account ? toCredentials(account) : null;
}

/** Calls `onLoaded` once the account's data can be shown: stored from before, or synced */
function whenLoaded(loaded: MudrixClient, onLoaded: () => void) {
  let done = false;
  const subscription = loaded.watchLoadState((state) => {
    if (done || state === 'loading') return;
    done = true;
    queueMicrotask(() => subscription.cancel());
    onLoaded();
  });
  subscriptions.push(subscription);
}

/**
 * Restores a stored account, starts syncing and calls `onFirstSync` once its data is there
 * (from this device's store, or the first sync). Token refreshes are saved as they happen.
 */
export async function resume(
  credentials: MatrixCredentials,
  onFirstSync?: () => void
): Promise<MudrixClient> {
  await loadCore();
  if (resuming?.userId !== credentials.userId && client?.userId() === credentials.userId) {
    if (onFirstSync) whenLoaded(client, onFirstSync);
    return client;
  }
  // A second caller (React runs effects twice in development) shares the restore in flight,
  // which only resolves once the sync is running
  if (resuming?.userId !== credentials.userId) {
    resuming = { userId: credentials.userId, client: restore(credentials) };
    resuming.client.catch(() => {}).finally(() => (resuming = null));
  }
  const restored = await resuming.client;
  if (onFirstSync) whenLoaded(restored, onFirstSync);
  return restored;
}

let resuming: { userId: string; client: Promise<MudrixClient> } | null = null;

/** Another tab refreshed the tokens: newer than what this client uses */
function storedSessionIsNewer(current: MudrixClient): boolean {
  const userId = current.userId();
  const stored = userId ? storedAccount(userId) : null;
  return !!stored && stored.session.accessToken !== current.session().accessToken;
}

async function restore(credentials: MatrixCredentials): Promise<MudrixClient> {
  const previous = client;
  if (previous) {
    await endSession();
    await freeClient(previous);
  }
  const restored = await MudrixClient.restore(credentials.session, {
    ...credentials.store,
    manualEncryptionSetup: true,
  });
  client = restored;
  setActive(credentials.userId);
  setStoredUserId(credentials.userId);
  subscriptions.push(
    restored.watchSession((event) => {
      if (event.type === 'refreshed') updateSession(event.session);
      // The server rejected tokens another tab or process already replaced: start over with the
      // new ones
      else if (event.type === 'superseded' || storedSessionIsNewer(restored))
        window.location.reload();
      else invalidHandlers.forEach((handler) => handler(event.softLogout));
    })
  );
  // OAuth sign-ins often leave the session unnamed; a name the user chose is kept
  void restored.ensureDeviceName(DEVICE_NAME).catch(() => {});
  await restored.startSync();
  return restored;
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== ACCOUNTS_KEY || !client) return;
    const userId = client.userId();
    const stored = userId ? storedAccount(userId) : null;
    if (stored && stored.session.accessToken !== client.session().accessToken)
      void client.adoptSession(stored.session).catch(() => {});
  });
}

/** Signs in with a password and stores the account */
export async function login(
  server: string,
  identifier: LoginIdentifier,
  password: string
): Promise<MatrixCredentials> {
  await signInWithPassword(server, identifier, password);
  return loadCredentials()!;
}

/** Signs in on the server's page (OAuth or SSO) in a popup opened synchronously by the caller */
export async function loginWithPopup(
  popup: Window | null,
  start: (store: ReturnType<typeof newStoreConfig>, redirectUri: string) => Promise<PendingLogin>
): Promise<MatrixCredentials> {
  await signInWithPopup(popup, start);
  return loadCredentials()!;
}

/** Creates an account and stores it */
export async function register(
  server: string,
  username: string,
  password: string,
  token?: string
): Promise<MatrixCredentials> {
  await loadCore();
  const store = newStoreConfig();
  try {
    const created = await MudrixClient.register(
      server,
      username,
      password,
      DEVICE_NAME,
      token,
      store
    );
    rememberSignIn(created.session(), store);
    created.free();
    return loadCredentials()!;
  } catch (error) {
    await deleteStore(store);
    throw error;
  }
}

let switching = false;

/**
 * CEF on Linux reloads its renderer with a wedged browser transport after some hard
 * navigations (#437). Account changes rebuild the React session in place instead:
 * `SessionProvider` keys every session store by the stored user id, and the remounted
 * router reads the URL reset here. Other shells keep the full page reload.
 */
function usesSoftAccountTransition(): boolean {
  return (
    Boolean(import.meta.env.DESKTOP) &&
    typeof navigator !== 'undefined' &&
    /Linux/.test(navigator.userAgent) &&
    /Chrome\//.test(navigator.userAgent)
  );
}

function resetSessionInPlace(userId: string | null): void {
  queryClient.clear();
  try {
    window.history.replaceState(null, '', publicUrl(''));
  } catch {
    // BrowserRouter still remounts; a remaining path routes through RequireAuth.
  }
  setStoredUserId(userId);
}

/** Switches to another stored account (the page reloads into it) */
export async function switchAccount(userId: string): Promise<void> {
  if (switching || activeAccount()?.session.userId === userId || !storedAccount(userId)) return;
  switching = true;
  try {
    const previous = client;
    await endSession();
    if (usesSoftAccountTransition()) {
      if (previous) await freeClient(previous);
      setActive(userId);
      resetSessionInPlace(userId);
      return;
    }
    setActive(userId);
    window.location.assign(publicUrl(''));
  } finally {
    switching = false;
  }
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error(`Could not delete ${name}`));
    // Another tab still has the database open: the data is still there, so this has failed.
    request.onblocked = () => reject(new Error(`Deleting ${name} is blocked by another tab`));
  });
}

/** What this device keeps for an account besides the core's store */
async function deleteAccountData(userId: string): Promise<void> {
  if (activeAccount()?.session.userId === userId) await clearMediaCache();
  await deleteDatabase(mediaCacheDbName(userId));
  Object.keys(localStorage)
    .filter((key) => key.endsWith(`::${userId}`))
    .forEach((key) => localStorage.removeItem(key));
}

/**
 * Signs out (on the server when possible) and forgets the account. Signing out the active
 * account continues with another stored account, or the welcome page.
 */
export async function logout(fallbackUserId?: string | null): Promise<void> {
  const current = client;
  const activeId = activeAccount()?.session.userId ?? null;
  const userId = fallbackUserId ?? current?.userId() ?? activeId;
  const currentId = current?.userId() ?? null;
  const isCurrent = !!userId && (currentId ? userId === currentId : userId === activeId);
  const stored = userId ? storedAccount(userId) : null;

  if (isCurrent) await endSession();
  if (isCurrent && current) {
    const loggingOut = current.logout();
    trackClientWork(current, loggingOut);
    await Promise.race([loggingOut.catch(() => {}), sleep(LOGOUT_TIMEOUT_MS)]);
    await freeClient(current);
  } else if (stored) {
    await loadCore();
    await MudrixClient.logoutSession(stored.session).catch(() => {});
  }

  if (!userId) return;
  await deleteAccountData(userId);
  const next = await forgetAccount(userId);
  if (!isCurrent) return;
  if (usesSoftAccountTransition()) {
    resetSessionInPlace(next);
    return;
  }
  window.location.assign(publicUrl(''));
}

/** Another tab switched or ended the session: stop this tab's client without signing out */
export async function endSessionForOtherTab(): Promise<void> {
  const current = client;
  await endSession();
  if (current) await freeClient(current);
}
