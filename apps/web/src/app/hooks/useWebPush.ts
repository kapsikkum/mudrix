import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import type { MudrixClient } from '@mudrix/core';
import { useAllRooms } from '@/app/data';
import { useSyncReady } from '@/app/hooks/useSync';
import { notificationBannersAtom, notificationSoundsAtom } from '@/app/store/atoms/settings';
import { openAfterReload } from '@/client/accounts';
import { getMatrixClientOrNull, switchAccount } from '@/client/initMatrix';
import { answerPushCheck, refreshWebPush } from '@/client/webPush';
import {
  onPushRegistrationChange,
  pushRegistration,
  pushWorkerRegistration,
  pushWorkerUrl,
  savePushAccount,
  webPushPossible,
  type PushAccount,
} from '@/client/webPushStore';
import { storedAccount } from '@/core/storage';
import { getThemeLogoAssets } from '@/theme/themeLogos';
import { isDmRoom } from '@/util/matrix';
import { getRoomUnreadCount } from '@/util/mentions';
import { roomNotificationTag } from '@/util/notificationTag';

const SAVE_DELAY_MS = 2000;
const CATCH_UP_MS = 10_000;

export function useWebPushOn(client: MudrixClient | null): boolean {
  const userId = client?.userId() ?? null;
  return useSyncExternalStore(
    onPushRegistrationChange,
    () => !!userId && webPushPossible() && pushRegistration(userId) !== null
  );
}

/**
 * The page's side of push-sw.js: answers its questions, keeps the account's pusher working, and
 * leaves it the texts and room names it can't fetch itself. `openPath` opens a route of the app.
 */
export function useWebPush(client: MudrixClient | null, openPath: (url: string) => string | null) {
  const { t } = useTranslation();
  const syncReady = useSyncReady();
  const banners = useAtomValue(notificationBannersAtom);
  const sounds = useAtomValue(notificationSoundsAtom);
  const rooms = useAllRooms();
  const on = useWebPushOn(client);

  const syncReadyRef = useRef(syncReady);
  syncReadyRef.current = syncReady;
  const bannersRef = useRef(banners);
  bannersRef.current = banners;
  const openPathRef = useRef(openPath);
  openPathRef.current = openPath;
  const roomsRef = useRef(rooms);
  roomsRef.current = rooms;

  useEffect(() => {
    if (!client || !webPushPossible()) return;
    const open = (url: unknown, userId: unknown): boolean => {
      if (typeof url !== 'string') return false;
      if (typeof userId !== 'string' || userId === client.userId()) {
        return openPathRef.current(url) !== null;
      }
      if (!storedAccount(userId)) return false;
      openAfterReload(url);
      void switchAccount(userId);
      return true;
    };
    const handler = (event: MessageEvent) => {
      if (getMatrixClientOrNull() !== client) return;
      // This worker controls no page, so it is known by its address instead
      const { source } = event;
      if (!(source instanceof ServiceWorker) || source.scriptURL !== pushWorkerUrl()) return;
      const data = event.data as Record<string, unknown>;
      switch (data.type) {
        case 'pushAck':
          void answerPushCheck(client, data.appId, data.ackToken);
          break;
        case 'pushChanged':
          void refreshWebPush(client, bannersRef.current);
          break;
        case 'pushLive':
          event.ports[0]?.postMessage(syncReadyRef.current && data.userId === client.userId());
          break;
        case 'pushOpen':
          event.ports[0]?.postMessage(open(data.url, data.userId));
          break;
      }
    };
    navigator.serviceWorker.addEventListener('message', handler);
    return () => navigator.serviceWorker.removeEventListener('message', handler);
  }, [client]);

  // Turning banners off, here or by taking the permission back, ends the pushes too
  useEffect(() => {
    if (!client || !syncReady || !webPushPossible()) return;
    void refreshWebPush(client, banners);
  }, [client, syncReady, banners]);

  const savedRef = useRef('');
  useEffect(() => {
    const userId = client?.userId();
    if (!userId || !on || !syncReady) {
      savedRef.current = '';
      return;
    }
    const save = () => {
      const account: PushAccount = {
        userId,
        texts: { message: t('common.newMessage'), activity: t('common.newActivity') },
        silent: !sounds,
        icon: new URL(getThemeLogoAssets().notification, location.href).href,
        rooms: Object.fromEntries(
          rooms
            .filter((room) => !room.isInvite)
            .map((room) => [room.id, { name: room.name, direct: isDmRoom(room) }])
        ),
      };
      const text = JSON.stringify(account);
      if (text === savedRef.current) return;
      savedRef.current = text;
      savePushAccount(account).catch((error: unknown) => {
        savedRef.current = '';
        console.warn('[webPush] could not store the room names', error);
      });
    };
    const timer = setTimeout(save, savedRef.current ? SAVE_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [client, on, syncReady, rooms, sounds, t]);

  // No push says that a room was read on another device, so its notification may still be up. The
  // counts of a fresh start are those of the last visit until the sync has caught up.
  useEffect(() => {
    const userId = client?.userId();
    if (!userId || !on || !syncReady) return;
    const closeRead = async () => {
      const registration = await pushWorkerRegistration(userId);
      const shown = (await registration?.getNotifications()) ?? [];
      const unread = new Set(
        roomsRef.current
          .filter((room) => room.isInvite || getRoomUnreadCount(room) > 0)
          .map((room) => roomNotificationTag(room.id, userId))
      );
      const own = roomNotificationTag('', userId);
      shown
        .filter((notification) => notification.tag.startsWith(own) && !unread.has(notification.tag))
        .forEach((notification) => notification.close());
    };
    const timer = setTimeout(() => void closeRead().catch(() => {}), CATCH_UP_MS);
    return () => clearTimeout(timer);
  }, [client, on, syncReady]);
}
