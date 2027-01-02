import { useEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { currentRoomIdAtom, openRoomThreadAtom, userProfileAtom } from '@/app/store/atoms';
import {
  notificationSoundsWhenFocusedAtom,
  notificationBannersAtom,
} from '@/app/store/atoms/settings';
import { useSoundSettings } from '@/app/hooks/useSoundSettings';
import { useWebPush } from '@/app/hooks/useWebPush';
import {
  showBrowserNotification,
  notificationAvatar,
  playNotificationSound,
} from '@/app/hooks/useNotifications';
import type { MudrixClient, Notification as CoreNotification } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useFriendRequestsOpen, useFriendsState } from '@/app/features/inbox/useFriends';
import { useIgnoredUsers } from '@/app/hooks/useIgnoredUsers';
import {
  createFriendNotificationTracker,
  friendNotifications,
  type FriendNotification as FriendNotificationEvent,
  type FriendNotificationTracker,
} from './friendNotifications';
import { useAllRooms } from '@/app/data';
import { formatUserId } from '@/util/matrix';
import { roomNotificationTag } from '@/util/notificationTag';
import { useSyncReady } from '@/app/hooks/useSync';
import { stripBase } from '@/util/publicUrl';
import { isAppFocused, isAppVisible } from '@/bridge/windowActivity';

/** The client a friend-notification tracker belongs to; a different client starts a new tracker. */
type FriendTrackerSlot = { client: MudrixClient; tracker: FriendNotificationTracker };

/** The in-app routes a notification may open; nothing else is accepted from a message. */
const NOTIFICATION_ROUTE_PREFIXES = ['/r/', '/dm/', '/space/'] as const;

/** The router path a service-worker notification may navigate to, or null. */
function notificationRoute(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  const path = stripBase(url.pathname);
  const known =
    path === '/' ||
    NOTIFICATION_ROUTE_PREFIXES.some(
      (prefix) => path.startsWith(prefix) && path.length > prefix.length
    );
  if (!known) return null;
  return path + url.search + url.hash;
}

/** What a notification says: the message's text, or what was sent when it has none ("Sent an image"). */
function notificationBody(
  notification: CoreNotification,
  senderName: string,
  t: TFunction
): string {
  switch (notification.kind) {
    case 'invite':
      return t('common.inviteNotification', { name: senderName });
    case 'friendRequest':
      return t('common.friendRequestNotification', { name: senderName });
    case 'poll':
      return t('common.pollNotification', { question: notification.body });
    case 'image':
      return t('common.imageNotification');
    case 'video':
      return t('common.videoNotification');
    case 'audio':
      return t('common.audioNotification');
    case 'voice':
      return t('common.voiceNotification');
    case 'file':
      return t('common.fileNotification');
    case 'location':
      return t('common.locationNotification');
    case 'liveLocation':
      return t('common.liveLocationNotification');
    case 'sticker':
      return t('common.stickerNotification');
    case 'message':
      if (notification.spoiler) return t('common.spoilerNotification');
      return notification.body || t('common.newMessage');
  }
}

export function useClientNotifications() {
  const { t } = useTranslation();
  const client = getMatrixClientOrNull();
  const navigate = useNavigate();
  useSoundSettings();
  const [notificationBanners, setNotificationBanners] = useAtom(notificationBannersAtom);
  const syncReady = useSyncReady();
  const { friends: allFriends, loaded: friendsLoaded } = useFriendsState(client);
  const friendRequestsOpen = useFriendRequestsOpen(client);
  // People we ignore never raise friend notifications (ignoring also ends the friendship in
  // the core); the set is read through a ref so async completions re-check the latest list.
  const ignoredUsers = useIgnoredUsers();
  const ignoredUsersRef = useRef<ReadonlySet<string>>(new Set());
  const ignoredSet = useMemo(() => new Set(ignoredUsers), [ignoredUsers]);
  ignoredUsersRef.current = ignoredSet;

  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;

  useWebPush(client, (url) => {
    const path = notificationRoute(url);
    if (path) navigateRef.current(path);
    return path;
  });

  const currentRoomIdRef = useRef<string | null>(null);
  const [currentRoomId] = useAtom(currentRoomIdAtom);
  currentRoomIdRef.current = currentRoomId;

  const soundsWhenFocused = useAtomValue(notificationSoundsWhenFocusedAtom);
  const soundsWhenFocusedRef = useRef(soundsWhenFocused);
  soundsWhenFocusedRef.current = soundsWhenFocused;

  const notificationBannersRef = useRef(notificationBanners);
  notificationBannersRef.current = notificationBanners;

  const tRef = useRef(t);
  tRef.current = t;

  const syncReadyRef = useRef(syncReady);
  syncReadyRef.current = syncReady;

  const notifyForEvent = useRef((notification: CoreNotification) => {
    const mx = getMatrixClientOrNull();
    const myId = mx?.userId();
    if (notification.sender === myId) return;
    // A friend request is a person notification like the ones diffed from `watchFriends`
    // below: an ignored sender stays silent here too.
    if (notification.kind === 'friendRequest' && ignoredUsersRef.current.has(notification.sender)) {
      return;
    }

    // On desktop a window behind another app reads as hidden, so a message in another room (or
    // even in this one while the person is elsewhere) raises a notification like a background tab.
    const isWindowVisible = isAppVisible();
    const isCurrentRoom = notification.roomId === currentRoomIdRef.current;
    if (isWindowVisible && isCurrentRoom) return;

    const senderName = notification.senderName ?? notification.sender;
    const body = notificationBody(notification, senderName, tRef.current);

    if (!isWindowVisible && notificationBannersRef.current) {
      // A thread reply opens its thread over the room (see the `thread` parameter below). A
      // friend request never opens its hidden friendship room: the tap lands on Home with the
      // sender named, and the effect below opens their profile instead.
      const isFriendRequest = notification.kind === 'friendRequest';
      const roomUrl = isFriendRequest
        ? `/?friendRequest=${encodeURIComponent(notification.sender)}`
        : (notification.isDirect
            ? `/dm/${encodeURIComponent(notification.roomId)}`
            : `/r/${encodeURIComponent(notification.roomId)}`) +
          (notification.threadId ? `?thread=${encodeURIComponent(notification.threadId)}` : '');
      const title = isFriendRequest
        ? senderName
        : notification.isDirect
          ? (notification.roomName ?? senderName)
          : tRef.current('common.notificationTitle', {
              sender: senderName,
              room: notification.roomName ?? notification.roomId,
            });
      // The desktop toast shows the sender's avatar where the web banner shows the logo.
      const avatar =
        mx && window.desktopAPI?.showNotification
          ? notificationAvatar(mx, notification.roomId, notification.sender)
          : Promise.resolve(null);
      void avatar.then((png) => {
        // The account may have switched while the avatar loaded: a banner for the previous
        // account must not land in this one.
        if (mx && getMatrixClientOrNull() !== mx) return;
        // The avatar fetch is slow: by the time it lands the window may be frontmost (maybe on
        // this very room), so recheck instead of trusting the snapshot taken above.
        const visibleNow = isAppVisible();
        if (visibleNow && notification.roomId === currentRoomIdRef.current) return;
        if (visibleNow || !notificationBannersRef.current) return;
        showBrowserNotification(
          title,
          body,
          roomUrl,
          undefined,
          roomNotificationTag(notification.roomId, myId),
          png ?? undefined
        );
      });
    }
    // The window being looked at is quiet unless the person asked for sounds there too.
    const isWindowActive = isWindowVisible && isAppFocused();
    if (!isWindowActive || soundsWhenFocusedRef.current) {
      playNotificationSound(notification.isDirect || notification.highlight);
    }
  });

  // A friend event in the running app (a new incoming request, or our sent request being
  // accepted): same banner/sound gates as a message, and the tap lands on Home with the
  // person named (their profile opens from the flag below), never on the hidden friendship
  // room. Streamer mode masks the body inside `showBrowserNotification`, as for messages.
  const notifyFriendEvent = useRef((event: FriendNotificationEvent) => {
    const { friend } = event;
    const mx = getMatrixClientOrNull();
    const myId = mx?.userId();
    if (!myId || friend.userId === myId) return;
    if (ignoredUsersRef.current.has(friend.userId)) return;
    const senderName = friend.displayName ?? formatUserId(friend.userId);
    const body =
      event.kind === 'friendAccepted'
        ? tRef.current('common.friendAcceptedNotification', { name: senderName })
        : tRef.current('common.friendRequestNotification', { name: senderName });
    const roomUrl = `/?friendRequest=${encodeURIComponent(friend.userId)}`;
    if (!isAppVisible() && notificationBannersRef.current) {
      const avatar =
        mx && window.desktopAPI?.showNotification
          ? notificationAvatar(mx, friend.roomId, friend.userId)
          : Promise.resolve(null);
      void avatar.then((png) => {
        // Account-scoped completion: the account (or the ignore list, or the window's
        // focus/banner settings) may have changed while the avatar loaded; a banner for
        // the previous account or a since-ignored person must not land now.
        if (mx && getMatrixClientOrNull() !== mx) return;
        if (ignoredUsersRef.current.has(friend.userId)) return;
        if (isAppVisible() || !notificationBannersRef.current) return;
        showBrowserNotification(
          senderName,
          body,
          roomUrl,
          undefined,
          roomNotificationTag(friend.roomId, myId),
          png ?? undefined
        );
      });
    }
    // Same gate as a message: quiet while the window is being looked at, unless asked.
    const isWindowActive = isAppVisible() && isAppFocused();
    if (!isWindowActive || soundsWhenFocusedRef.current) {
      playNotificationSound(true);
    }
  });

  // A tapped thread reply's notification lands on its room with `?thread=<root>`: open that thread,
  // then drop the parameter so a reload or a back step doesn't open it again.
  const location = useLocation();
  const openRoomThread = useSetAtom(openRoomThreadAtom);
  const setUserProfile = useSetAtom(userProfileAtom);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const thread = params.get('thread');
    const friendRequest = params.get('friendRequest');
    if (!thread && !friendRequest) return;
    if (thread) {
      const roomId = /^\/(?:r|dm)\/([^/]+)/.exec(location.pathname)?.[1];
      if (roomId) {
        try {
          openRoomThread({ roomId: decodeURIComponent(roomId), rootEventId: thread });
        } catch {
          // A malformed address names no room
        }
      }
      params.delete('thread');
    }
    if (friendRequest) {
      // A tapped friend notification (request or accepted): open the person's profile over
      // Home (the small card anchors mid-viewport; on phones it is the full sheet anyway),
      // then drop the flag.
      if (friendRequest.startsWith('@') && friendRequest.includes(':')) {
        setUserProfile({
          userId: friendRequest,
          anchorRect: {
            top: window.innerHeight / 2,
            left: window.innerWidth / 2,
            width: 1,
            height: 1,
          },
        });
      }
      params.delete('friendRequest');
    }
    const search = params.toString();
    navigateRef.current(location.pathname + (search ? `?${search}` : '') + location.hash, {
      replace: true,
    });
  }, [location, openRoomThread, setUserProfile]);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const handler = (event: MessageEvent) => {
      // Only the service worker controlling this page may ask for a navigation: any window,
      // frame or extension can post the same message otherwise. With no controller there is
      // no trusted sender, and a null source (a MessagePort) must not match a missing one.
      const controller = navigator.serviceWorker.controller;
      if (!controller || event.source !== controller) return;
      if (event.data?.type !== 'navigateTo' || typeof event.data.url !== 'string') return;
      const path = notificationRoute(event.data.url);
      if (path) navigateRef.current(path);
    };
    navigator.serviceWorker.addEventListener('message', handler);
    return () => navigator.serviceWorker.removeEventListener('message', handler);
  }, []);

  useEffect(() => {
    const onOpenRoom = (url: string) => navigateRef.current(url);
    const stop = window.desktopAPI?.onOpenRoom?.(onOpenRoom);
    const atMount = getMatrixClientOrNull();
    window.desktopAPI
      ?.getPendingRoom?.()
      .then((url) => {
        if (atMount && getMatrixClientOrNull() !== atMount) return;
        if (url) navigateRef.current(url);
      })
      .catch(() => {});
    return stop;
  }, []);

  useEffect(() => {
    // The desktop shell raises its own notifications; the webview's permission is not theirs
    if (window.desktopAPI?.showNotification || !('permissions' in navigator)) return;
    let cancelled = false;
    let status: PermissionStatus | null = null;
    let handler: (() => void) | null = null;
    navigator.permissions.query({ name: 'notifications' }).then((queried) => {
      if (cancelled) return;
      status = queried;
      handler = () => {
        if (queried.state !== 'granted') {
          setNotificationBanners(false);
        }
      };
      queried.addEventListener('change', handler);
    });
    return () => {
      cancelled = true;
      if (status && handler) status.removeEventListener('change', handler);
    };
  }, [setNotificationBanners]);

  useEffect(() => {
    if (!client) return;
    const subscription = client.watchNotifications((notification) => {
      if (getMatrixClientOrNull() !== client) return;
      if (!syncReadyRef.current) return;
      notifyForEvent.current(notification);
    });
    return () => subscription.cancel();
  }, [client]);

  // The core's running-app notifications never carry friend requests (only the push fetch
  // path tags them), and friendship invites never reach the room-list diff below, so a
  // running web/desktop app diffs `watchFriends` here instead (see `friendNotifications`):
  // the first list per client is the baseline (no replay, like `knownInvitesRef`), new
  // incoming requests notify once per person, and our outgoing request being accepted
  // notifies too — the one friend event a join can never push. While the effective
  // requests-open state is still unknown (`null`), incoming arrivals are *not* consumed:
  // this effect re-runs when the state resolves (it is a dependency, not just a ref), and
  // the deferred arrival then notifies if open or is consumed silently if closed. Accepted
  // transitions notify regardless of that state. The tracker is keyed by client object, so
  // an account switch starts a fresh baseline even if a stale list is still on screen.
  const friendTrackerRef = useRef<FriendTrackerSlot | null>(null);
  useEffect(() => {
    if (!client || !friendsLoaded || !syncReady) return;
    if (friendTrackerRef.current?.client !== client) {
      friendTrackerRef.current = { client, tracker: createFriendNotificationTracker() };
    }
    const events = friendNotifications(
      friendTrackerRef.current.tracker,
      allFriends,
      friendRequestsOpen,
      ignoredUsersRef.current
    );
    for (const event of events) notifyFriendEvent.current(event);
  }, [client, friendsLoaded, allFriends, syncReady, friendRequestsOpen]);

  const rooms = useAllRooms();
  const roomsRef = useRef(rooms);
  roomsRef.current = rooms;
  const knownInvitesRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    const invites = new Set(rooms.filter((r) => r.isInvite).map((r) => r.id));
    const known = knownInvitesRef.current;
    if (!syncReady) return;
    knownInvitesRef.current = invites;
    if (!client || !known) return;
    for (const roomId of invites) {
      if (known.has(roomId)) continue;
      void client
        .inviteInfo(roomId)
        .catch(() => null)
        .then((info) => {
          // The account may have switched while the invite details loaded.
          if (getMatrixClientOrNull() !== client) return;
          // The invite may have been accepted or withdrawn while its details loaded.
          const invite = roomsRef.current.find((r) => r.id === roomId && r.isInvite);
          if (!invite) return;
          const inviterName =
            info?.inviterName ??
            (info?.inviterId ? formatUserId(info.inviterId) : null) ??
            t('invite.unknownInviter');

          const msg = t('invite.receivedInviteSimple', { user: inviterName });

          const isWindowVisible = isAppVisible();
          if (!isWindowVisible && notificationBannersRef.current) {
            // A tap opens the invite's preview, where it can be accepted or declined
            const inviteUrl = `${invite.isDirect ? '/dm/' : '/r/'}${encodeURIComponent(roomId)}`;
            showBrowserNotification(t('invite.newInvite'), msg, inviteUrl);
          }
          // Same gate as a message: quiet while the window is being looked at, unless asked.
          const isWindowActive = isWindowVisible && isAppFocused();
          if (!isWindowActive || soundsWhenFocusedRef.current) {
            playNotificationSound(true);
          }
        });
    }
  }, [client, rooms, syncReady, t]);
}
