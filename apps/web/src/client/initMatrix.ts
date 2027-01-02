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
import { clearWebMediaStreams } from '@/bridge/webMediaStream';
import { queryClient } from '@/app/queryClient';
import { publicUrl } from '@/util/publicUrl';
import { toCredentials } from './accounts';
import { tabLockIfHeld } from './singleTab';
import { disableWebPush } from './webPush';
import { forgetWebPush } from './webPushStore';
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

/**
 * `freeClient` for the deferred switch disposal only: waits until the native side has
 * acknowledged removing the old client, not merely until the release was dispatched.
 * On the desktop transport an ordinary `free()` returns as soon as the release command
 * is sent, while the native client still holds the store. Every other path (restore,
 * takeover stop, logout, unload/GC) keeps the ordinary fire-and-forget `free()`.
 */
async function freeClientAndWait(target: MudrixClient): Promise<void> {
  const pending = pendingClientWork.get(target);
  if (pending) await pending;
  pendingClientWork.delete(target);
  await target.freeAndWait();
}

/**
 * Stores whose previous client is being freed in the background after a switch (see
 * `deferFreeClient`). Keyed by store location, not user id: a store must not be reopened
 * in this document while its old client is still draining, however the account record
 * spells it. An entry clears only when the free has completed, acknowledgment
 * included; a failed acknowledgment closes the store for this document's lifetime.
 */
const retiringStores = new Map<string, Promise<void>>();

/** The deferred disposal still running for a store, or null when the store may be reopened */
export function retiringDisposalForStore(storeLocation: string): Promise<void> | null {
  return retiringStores.get(storeLocation) ?? null;
}

function trackRetiringStore(key: string, disposal: Promise<void>): void {
  let tracked = disposal;
  const clear = () => {
    if (retiringStores.get(key) === tracked) retiringStores.delete(key);
  };
  // Only a completed disposal reopens the store. A rejected disposal (the native
  // release acknowledgment failed, so the old client's status is unknown) leaves the
  // entry in place for the rest of this document and the tracked promise never
  // settles, so nobody awaiting it — a takeover barrier above all — can slip past.
  tracked = disposal.then(clear, () => new Promise<void>(() => {}));
  retiringStores.set(key, tracked);
}

/**
 * Registers the background disposal of a switched-away client synchronously, before the
 * caller awaits `ending`: a takeover arriving during `endSession`'s bounded waits sees
 * the store as retiring. The free itself runs only after `ending`, and `freeClientAndWait`
 * still gates it on the tracked work settling, so it never runs under outstanding work;
 * the healthy path frees in the same tick or shortly after.
 *
 * This tab also still holds the store's Web Lock: the account's screen unmounts on the
 * in-place switch, but its guard is a page singleton that nothing else releases. Once
 * the old client is actually freed — including the native release acknowledgment —
 * the guard is released with it, so another tab can take the store on its own; until
 * then the lock (and the takeover barrier over it) stays exactly as held. A failed
 * acknowledgment leaves the store closed and the lock held until this document exits;
 * the status is unknown, so nothing may hand the store over.
 */
function deferFreeClient(previous: MudrixClient, storeKey: string, ending: Promise<void>): void {
  const freed = ending.then(() => freeClientAndWait(previous));
  trackRetiringStore(storeKey, freed);
  tabLockIfHeld(storeKey)?.releaseWhenCompleted(freed);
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
  clearWebMediaStreams();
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
  // A previous client on this store is still draining in this document (deferred disposal
  // after a switch): reopening it now would run two clients on one store. Decline until
  // it clears so the caller can retry; this also covers a logout falling back to the
  // retiring account. Other stores restore as before.
  if (retiringStores.has(credentials.store.location)) {
    throw new Error('This account is still closing in this tab. Try again in a moment.');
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
  if (switching || activeAccount()?.session.userId === userId) return;
  const target = storedAccount(userId);
  if (!target) return;
  // The target store still has a draining client in this document: decline until its
  // disposal clears rather than reopening the store under it. The current account (and
  // its client) stay untouched.
  if (retiringStores.has(target.store.location)) return;
  switching = true;
  try {
    const previous = client;
    const previousUserId = previous?.userId() ?? activeAccount()?.session.userId ?? null;
    const previousStoreKey =
      (previousUserId ? storedAccount(previousUserId)?.store.location : undefined) ??
      activeAccount()?.store.location ??
      previousUserId;
    const soft = usesSoftAccountTransition();
    const ending = endSession();
    // CEF only: register retirement synchronously, before awaiting the bounded ending,
    // so the store is closed throughout `endSession`'s waits (a competing takeover
    // waits on the disposal instead of re-ending this same client). Only the bounded
    // ending is awaited here; switching to a different store never re-waits the raw
    // pending work, and the old store stays closed until the free actually happens.
    if (soft && previous && previousStoreKey) deferFreeClient(previous, previousStoreKey, ending);
    await ending;
    if (soft) {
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
  await forgetWebPush(userId).catch(() => {});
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
  // Only the recorded store for the account being signed out may be released below;
  // without a record there is no location to name (and no other account's lock to touch).
  const storeLocation = stored?.store.location ?? null;

  if (isCurrent && current) {
    // The server drops the pusher with the device too, but only if the sign-out gets there
    const removing = disableWebPush(current).catch(() => {});
    trackClientWork(current, removing);
    await Promise.race([removing, sleep(SESSION_END_TIMEOUT_MS)]);
  }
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
    // Successful in-place sign-out: the client was freed above and the account is
    // forgotten, so this tab's hold on its store is stale in exactly the way a switch
    // leaves one. Release it here, synchronously, only once every step above succeeded;
    // this adds no wait of its own (a wedged free above still blocks as before). The
    // reload path is untouched: the page unload drops the lock there.
    if (storeLocation) tabLockIfHeld(storeLocation)?.dispose();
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
