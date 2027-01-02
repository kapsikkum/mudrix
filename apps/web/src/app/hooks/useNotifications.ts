import { playNotificationSoundFor } from '@/util/notificationSounds';
import { getThemeLogoAssets } from '@/theme/themeLogos';
import i18n from '@/i18n';
import { publicUrl } from '@/util/publicUrl';
import { getActiveAccountId } from '@/client/accounts';
import { pushWorkerRegistration } from '@/client/webPushStore';
import { isStreamerModeActive } from '@/util/streamerMode';
import { fetchMediaBlobUrl } from '@/app/components/Avatar';
import { createNotificationVersions, roomNotificationTag } from '@/util/notificationTag';
import type { MudrixClient } from '@mudrix/core';

export type NotifLevel = 'default' | 'all' | 'mentions' | 'mute';

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  // The desktop shell raises its own notifications, so the webview's permission has no say (and
  // WebKitGTK on Linux never grants it)
  if (window.desktopAPI?.showNotification) return 'granted';
  if (!('Notification' in window)) return 'denied';
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return 'denied';
  }
}

/** Plays the chosen message sound, or the mention one for a mention, DM or invite (`priority`). */
export function playNotificationSound(priority = false): void {
  playNotificationSoundFor(priority);
}

let swRegistrationPromise: Promise<ServiceWorkerRegistration | null> | null = null;

export function registerNotificationServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (swRegistrationPromise) return swRegistrationPromise;
  if (!('serviceWorker' in navigator)) {
    return Promise.resolve(null);
  }
  swRegistrationPromise = (async () => {
    try {
      const reg = await navigator.serviceWorker.register(publicUrl('sw.js'));
      await navigator.serviceWorker.ready;

      await reg.update();

      if (reg.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }

      reg.addEventListener('updatefound', () => {
        const newWorker = reg.installing;
        if (!newWorker) return;
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            newWorker.postMessage({ type: 'SKIP_WAITING' });
          }
        });
      });

      return reg;
    } catch (err) {
      console.warn('[useNotifications] service worker registration failed', err);
      // A transient failure must not be remembered forever: the next show retries.
      swRegistrationPromise = null;
      return null;
    }
  })();
  return swRegistrationPromise;
}

/** While pushes are on, their worker shows the account's notifications: see push-sw.js */
async function pushWorkerForActiveAccount(): Promise<{
  userId: string;
  registration: ServiceWorkerRegistration;
} | null> {
  const userId = getActiveAccountId();
  const registration = userId ? await pushWorkerRegistration(userId) : null;
  return userId && registration ? { userId, registration } : null;
}

const taggedNotifications = new Map<string, Notification>();

/**
 * The show in flight for a tag, if any. Closing a tag cancels its token, so a show still waiting
 * on the service worker does not resurrect a notification that was just withdrawn; a newer show
 * replaces the token, and only the cancelled show closes what it managed to display.
 */
interface TaggedShow {
  cancelled: boolean;
}
const currentTaggedShows = new Map<string, TaggedShow>();
const notificationVersions = createNotificationVersions();

function beginTaggedShow(tag?: string): TaggedShow | null {
  if (!tag) return null;
  notificationVersions.begin(tag);
  const token: TaggedShow = { cancelled: false };
  currentTaggedShows.set(tag, token);
  return token;
}

function isTaggedShowCurrent(tag: string | undefined, token: TaggedShow | null): boolean {
  return !tag || (!!token && currentTaggedShows.get(tag) === token && !token.cancelled);
}

const NOTIFICATION_AVATAR_PX = 96;

/**
 * The sender's avatar as PNG bytes: the desktop toast shows it in place of the app icon, and can
 * only take a local image. Null when they have no avatar or it doesn't load in time.
 */
export async function notificationAvatar(
  client: MudrixClient,
  roomId: string,
  senderId: string
): Promise<Uint8Array | null> {
  try {
    const px = NOTIFICATION_AVATAR_PX;
    const member = (await client.members(roomId)).find((m) => m.userId === senderId);
    const src = await fetchMediaBlobUrl(member?.avatarUrl ?? '', client, 0, px, px, 'crop');
    if (!src) return null;
    const img = new Image();
    img.src = src;
    await Promise.race([
      img.decode(),
      new Promise((_, reject) => {
        window.setTimeout(() => reject(new Error('timeout')), 3000);
      }),
    ]);
    const canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    // Cover-crop to a square, the way avatars are shown.
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    ctx.drawImage(
      img,
      (img.naturalWidth - side) / 2,
      (img.naturalHeight - side) / 2,
      side,
      side,
      0,
      0,
      px,
      px
    );
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  } catch {
    return null;
  }
}

export async function showBrowserNotification(
  title: string,
  body: string,
  roomUrl?: string,
  icon = getThemeLogoAssets().notification,
  tag?: string,
  /** The sender's avatar as PNG bytes, for the desktop toast's own icon. */
  avatar?: Uint8Array
): Promise<void> {
  const taggedShow = beginTaggedShow(tag);
  // Streamer mode: the banner says who, not what.
  if (isStreamerModeActive()) body = i18n.t('settings.privacy.streamer.notificationBody');
  if (window.desktopAPI?.showNotification) {
    try {
      const shown = await window.desktopAPI.showNotification({
        title,
        body,
        icon,
        avatar,
        silent: true,
        roomUrl,
        tag,
      });
      if (shown !== false) {
        // Withdrawn while the shell was still showing it, before it knew the tag: close it now.
        // Not when a newer show has taken the tag over, as that would close the newer one.
        if (tag && taggedShow?.cancelled && currentTaggedShows.get(tag) === taggedShow) {
          window.desktopAPI.closeNotifications?.(tag).catch(() => {});
        }
        return;
      }
      // Withdrawn while the desktop shell was deciding: do not fall back to another banner.
      if (!isTaggedShowCurrent(tag, taggedShow)) return;
    } catch (err) {
      console.warn('[useNotifications] desktop showNotification failed, falling back', err);
    }
  }

  if (!('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;

  const pushWorker = await pushWorkerForActiveAccount();
  const data = roomUrl ? { url: publicUrl(roomUrl), userId: pushWorker?.userId } : undefined;

  const reg = pushWorker?.registration ?? (await registerNotificationServiceWorker());
  if (!isTaggedShowCurrent(tag, taggedShow)) return;
  if (reg) {
    try {
      await reg.showNotification(title, { body, icon, silent: true, data, tag });
      if (tag) {
        // The service-worker notification replaces any fallback one shown under this tag.
        taggedNotifications.get(tag)?.close();
        taggedNotifications.delete(tag);
        if (taggedShow?.cancelled) {
          // Withdrawn while showing: take down what this call just put up. A show superseded
          // by a newer one must not do this, or it would kill the newer notification.
          const shownNow = await reg.getNotifications({ tag }).catch(() => []);
          for (const notification of shownNow ?? []) notification.close();
        }
      }
      return;
    } catch (err) {
      console.warn('[useNotifications] SW showNotification failed, falling back', err);
      if (!isTaggedShowCurrent(tag, taggedShow)) return;
    }
  }

  try {
    const n = new Notification(title, { body, icon, silent: true, data, tag });
    const forgetTagged = () => {
      if (tag && taggedNotifications.get(tag) === n) taggedNotifications.delete(tag);
    };
    if (tag) {
      // Reusing a tag replaces the notification shown under it before.
      taggedNotifications.get(tag)?.close();
      taggedNotifications.set(tag, n);
    }
    n.onclick = roomUrl
      ? () => {
          forgetTagged();
          window.focus();
          window.location.href = publicUrl(roomUrl);
        }
      : null;
    n.onclose = forgetTagged;
    n.onerror = forgetTagged;
  } catch {
    // ignore
  }
}

/** The notification version for the tag a room's messages are shown under, for a read in flight. */
export function roomNotificationVersion(client: MudrixClient, roomId: string): number {
  return notificationVersions.current(roomNotificationTag(roomId, client.userId()));
}

/**
 * Takes down a room's message notifications once it has been read. When a read captures the
 * room's notification version first, a banner shown after the read started is left alone: it is
 * for a message newer than the receipt, so withdrawing it would hide an unread notification.
 */
export function closeRoomNotifications(
  client: MudrixClient,
  roomId: string,
  expectedVersion?: number
): void {
  const tag = roomNotificationTag(roomId, client.userId());
  if (expectedVersion !== undefined && !notificationVersions.unchanged(tag, expectedVersion)) {
    return;
  }
  void closeBrowserNotification(tag);
}

/**
 * Closes the notifications shown with `tag`. The desktop shell withdraws its own where the
 * platform lets it (Linux); elsewhere they stay until dismissed.
 */
export async function closeBrowserNotification(tag: string): Promise<void> {
  const token = currentTaggedShows.get(tag);
  // Cancel a show still in flight so it cannot put this notification back up when it lands.
  if (token) token.cancelled = true;
  window.desktopAPI?.closeNotifications?.(tag).catch((err) => {
    console.warn('[useNotifications] desktop closeNotifications failed', err);
  });
  taggedNotifications.get(tag)?.close();
  taggedNotifications.delete(tag);
  if (!('serviceWorker' in navigator) || !swRegistrationPromise) return;
  const regs = [await swRegistrationPromise, (await pushWorkerForActiveAccount())?.registration];
  // A newer show has taken over the tag meanwhile: its notification is not this one's to close.
  if (currentTaggedShows.get(tag) !== token) return;
  for (const reg of regs) {
    const shown = await reg?.getNotifications({ tag }).catch(() => []);
    for (const notification of shown ?? []) notification.close();
  }
}
