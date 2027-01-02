import type { MudrixClient } from '@mudrix/core';
import i18n from '@/i18n';
import { DEVICE_NAME } from '@/core/client';
import { MatrixErrorCode } from '@/util/error';
import {
  forgetWebPush,
  pushRegistration,
  pushScope,
  pushUsers,
  pushWorkerUrl,
  releasePushScope,
  setPushRegistration,
} from './webPushStore';

const APP_ID = 'chat.mudrix.web';
/** A browser's first subscription can take over a minute; a blocked push service never answers */
const SUBSCRIBE_TIMEOUT_MS = 150_000;
const REGISTER_TRIES = 4;
const REGISTER_WAIT_MS = 3000;
const ACTIVATION_TRIES = 20;
const ACTIVATION_WAIT_MS = 1000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** One at a time: a start, a click and a changed subscription may all want to register */
let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

/** Errors of the browser's push service can hold the subscription's address, which is a secret */
function warn(message: string, error: unknown): void {
  console.warn(`[webPush] ${message}: ${error instanceof Error ? error.name : 'unknown error'}`);
}

function decodeKey(key: string): Uint8Array<ArrayBuffer> {
  const binary = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function whenActive(registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.active) return Promise.resolve();
  const worker = registration.installing ?? registration.waiting;
  return new Promise((resolve, reject) => {
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'activated') resolve();
      else if (worker.state === 'redundant') reject(new Error('The push worker did not start'));
    });
  });
}

async function subscribe(key: string): Promise<PushSubscription> {
  const applicationServerKey = decodeKey(key);
  const registration = await navigator.serviceWorker.register(pushWorkerUrl(), {
    scope: pushScope(key),
  });
  await whenActive(registration);
  const existing = await registration.pushManager.getSubscription();
  if (existing) return existing;
  return Promise.race([
    registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    }),
    sleep(SUBSCRIBE_TIMEOUT_MS).then(() => {
      throw new Error('The push service did not answer');
    }),
  ]);
}

function pushkeyOf(subscription: PushSubscription): string | undefined {
  return subscription.toJSON().keys?.p256dh;
}

async function setPusher(client: MudrixClient, subscription: PushSubscription): Promise<void> {
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error('Incomplete push subscription');
  await client.setWebPusher({
    appId: APP_ID,
    pushkey: keys.p256dh,
    endpoint,
    auth: keys.auth,
    appName: 'Mudrix',
    deviceName: DEVICE_NAME,
    lang: i18n.language,
  });
}

/** Makes sure the account has a working pusher for this browser, and returns its push key */
async function register(client: MudrixClient, userId: string, key: string): Promise<string> {
  const previous = pushRegistration(userId);
  let subscription = await subscribe(key);
  // The server removes a pusher whose subscription the push service no longer knows
  const working =
    previous !== null &&
    previous.pushkey === pushkeyOf(subscription) &&
    (await client.webPusherState(APP_ID, previous.pushkey)) === 'active';
  for (let attempt = 1; !working; attempt++) {
    try {
      await setPusher(client, subscription);
      break;
    } catch (error) {
      const refused = (error as { errcode?: string }).errcode === MatrixErrorCode.INVALID_PARAM;
      if (!refused || attempt === REGISTER_TRIES) throw error;
      // The push service doesn't know a new subscription for its first seconds. One that is still
      // refused after that was dropped there, while the browser kept it.
      if (attempt === 2) {
        await subscription.unsubscribe();
        subscription = await subscribe(key);
      }
      await sleep(REGISTER_WAIT_MS);
    }
  }
  const pushkey = pushkeyOf(subscription)!;
  const scope = pushScope(key);
  if (previous?.pushkey !== pushkey || previous.scope !== scope) {
    setPushRegistration(userId, { key, pushkey, scope });
  }
  // The browser made a new subscription, or the homeserver has a new key
  if (previous && previous.pushkey !== pushkey) {
    await client.removePusher(APP_ID, previous.pushkey).catch(() => {});
  }
  if (previous && previous.scope !== scope) await releasePushScope(previous.scope);
  return pushkey;
}

async function unregister(client: MudrixClient, userId: string): Promise<void> {
  const stored = pushRegistration(userId);
  if (!stored) return;
  await client.removePusher(APP_ID, stored.pushkey);
  await forgetWebPush(userId);
}

/** Needs the notification permission. Fails when a push from the server doesn't get here. */
export function enableWebPush(client: MudrixClient): Promise<void> {
  return inTurn(async () => {
    const userId = client.userId();
    const key = userId && (await client.webPushKey());
    if (!userId || !key) throw new Error('The homeserver has no web push');
    try {
      const pushkey = await register(client, userId, key);
      // The server sends a check through the push service, which `answerPushCheck` answers
      for (let i = 0; i < ACTIVATION_TRIES; i++) {
        if ((await client.webPusherState(APP_ID, pushkey)) === 'active') return;
        await sleep(ACTIVATION_WAIT_MS);
      }
      throw new Error('The push service delivered nothing');
    } catch (error) {
      warn('could not turn on', error);
      await unregister(client, userId).catch(() => {});
      await releasePushScope(pushScope(key)).catch(() => {});
      throw error;
    }
  });
}

/** Keeps the account's pusher when the homeserver can't be reached, so turning it off can be retried */
export function disableWebPush(client: MudrixClient): Promise<void> {
  return inTurn(async () => {
    const userId = client.userId();
    if (userId) await unregister(client, userId);
  });
}

/** At every start: brings back what the browser or the homeserver dropped, or ends what isn't allowed */
export function refreshWebPush(client: MudrixClient, allowed: boolean): Promise<void> {
  return inTurn(async () => {
    const userId = client.userId();
    if (!userId) return;
    if (!allowed || Notification.permission !== 'granted') {
      // Banners and the permission are the browser's, so this goes for every account. Only this one
      // can reach its homeserver; the others' pushers end with the subscription they used.
      for (const other of pushUsers()) {
        if (other !== userId) await forgetWebPush(other).catch(() => {});
      }
      await unregister(client, userId);
      return;
    }
    if (!pushRegistration(userId)) return;
    const key = await client.webPushKey();
    if (key) await register(client, userId, key);
  }).catch((error: unknown) => warn('could not refresh', error));
}

/** The push doesn't say whose pusher it checks: the server ignores a token of another account */
export async function answerPushCheck(
  client: MudrixClient,
  appId: unknown,
  ackToken: unknown
): Promise<void> {
  if (appId !== APP_ID || typeof ackToken !== 'string') return;
  try {
    await client.ackWebPusher(APP_ID, ackToken);
  } catch (error) {
    warn('could not answer the check', error);
  }
}
