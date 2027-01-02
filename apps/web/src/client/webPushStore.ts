import { STORAGE_KEY_WEB_PUSH } from '@/const/storageKeys';
import { publicUrl } from '@/util/publicUrl';

/** What push-sw.js may say about an account's pushes. It has no keys and asks no server. */
export interface PushAccount {
  userId: string;
  texts: { message: string; activity: string };
  silent: boolean;
  icon: string;
  rooms: Record<string, { name: string | null; direct: boolean }>;
}

/** The pusher an account has for this browser */
export interface PushRegistration {
  /** The homeserver's key the subscription was made with */
  key: string;
  pushkey: string;
  /** Which service worker registration holds the subscription */
  scope: string;
}

const DB_NAME = 'mudrix-push';
const STORE = 'accounts';
const WORKER_FILE = 'push-sw.js';

const listeners = new Set<() => void>();

// The `::<user>` ending has signing out remove it with the account's other data
const storageKey = (userId: string) => `${STORAGE_KEY_WEB_PUSH}::${userId}`;

export function pushRegistration(userId: string): PushRegistration | null {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    return raw ? (JSON.parse(raw) as PushRegistration) : null;
  } catch {
    return null;
  }
}

export function setPushRegistration(userId: string, registration: PushRegistration | null): void {
  if (registration) localStorage.setItem(storageKey(userId), JSON.stringify(registration));
  else localStorage.removeItem(storageKey(userId));
  listeners.forEach((listener) => listener());
}

export function onPushRegistrationChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The accounts that get pushes in this browser */
export function pushUsers(): string[] {
  const prefix = storageKey('');
  return Object.keys(localStorage)
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
}

/** Whether an account of this browser gets its pushes through this subscription */
function isScopeUsed(scope: string): boolean {
  return pushUsers().some((userId) => pushRegistration(userId)?.scope === scope);
}

/** Whether this browser can get pushes at all. The desktop app runs all the time and needs none. */
export function webPushPossible(): boolean {
  return (
    import.meta.env?.DESKTOP !== true &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

/**
 * A registration can hold one subscription and a subscription belongs to one server's key, so each
 * key has its own. No page lives under these addresses: the worker controls nothing.
 */
export function pushScope(key: string): string {
  return new URL(publicUrl(`push/${key.slice(0, 32)}/`), location.origin).href;
}

export function pushWorkerUrl(): string {
  return new URL(publicUrl(WORKER_FILE), location.origin).href;
}

async function registrationAt(scope: string): Promise<ServiceWorkerRegistration | null> {
  const found = await navigator.serviceWorker.getRegistration(scope);
  // Falls back to the worker of the whole app when there is none of its own
  return found?.scope === scope ? found : null;
}

/** The registration that shows an account's notifications, or null while its pushes are off */
export async function pushWorkerRegistration(
  userId: string
): Promise<ServiceWorkerRegistration | null> {
  const stored = webPushPossible() ? pushRegistration(userId) : null;
  return stored ? registrationAt(stored.scope).catch(() => null) : null;
}

function openStore(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE, { keyPath: 'userId' });
    open.onerror = () => reject(open.error ?? new Error('Could not open the push database'));
    open.onsuccess = () => {
      const db = open.result;
      const transaction = db.transaction(STORE, mode);
      run(transaction.objectStore(STORE));
      transaction.oncomplete = () => {
        db.close();
        resolve();
      };
      transaction.onabort = () => {
        db.close();
        reject(transaction.error ?? new Error('Could not use the push database'));
      };
    };
  });
}

export async function savePushAccount(account: PushAccount): Promise<void> {
  // Signed out or switched off meanwhile: its room names must not come back. Checked again when
  // the transaction starts, as `forgetWebPush` may have run while the database was opening.
  if (!pushRegistration(account.userId)) return;
  await openStore('readwrite', (store) =>
    pushRegistration(account.userId) ? store.put(account) : store.delete(account.userId)
  );
}

/** Drops a registration, and with it the browser's subscription, once no account needs it */
export async function releasePushScope(scope: string): Promise<void> {
  if (isScopeUsed(scope)) return;
  const registration = await registrationAt(scope);
  if (!registration) return;
  const subscription = await registration.pushManager.getSubscription().catch(() => null);
  await subscription?.unsubscribe().catch(() => {});
  await registration.unregister();
}

/**
 * Removes what this browser keeps for an account's pushes. The homeserver's pusher goes with the
 * sign-out, or before this when only the pushes are switched off.
 */
export async function forgetWebPush(userId: string): Promise<void> {
  const stored = pushRegistration(userId);
  if (!stored) return;
  const registration = await pushWorkerRegistration(userId);
  setPushRegistration(userId, null);
  const shown = (await registration?.getNotifications().catch(() => [])) ?? [];
  shown
    .filter(
      (notification) =>
        notification.data?.userId === userId || notification.tag.startsWith(`room:${userId}|`)
    )
    .forEach((notification) => notification.close());
  try {
    await openStore('readwrite', (store) => store.delete(userId));
  } finally {
    await releasePushScope(stored.scope);
  }
}
