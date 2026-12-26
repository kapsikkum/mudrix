import { useCallback, useEffect, useRef } from 'react';
import { useAtomValue } from 'jotai';
import type { MudrixClient, RoomTimeline } from '@mudrix/core';
import { sendReadReceiptsAtom } from '@/app/store/atoms/settings';
import { isAppFocused, isAppVisible, onAppActivityChange } from '@/bridge/windowActivity';
import { closeRoomNotifications, roomNotificationVersion } from '@/app/hooks/useNotifications';
import { scheduleNotificationCountsRefresh } from '@/app/pages/client/markAsRead';
import { distanceFromBottom } from '@/util/dom';
import { decideReadReceipt, isServerEventId } from './readReceipt';

/** Anything on screen at the bottom of an open room gets read within a couple of seconds. */
const SAFETY_NET_MS = 2_000;
/** How close to the bottom counts as "at the bottom"; matches the timeline's stick-to-bottom. */
const AT_BOTTOM_PX = 4;

interface Options {
  client: MudrixClient;
  roomId: string;
  /** The live room timeline, or null when the view is parked on older history. */
  timeline: RoomTimeline | null;
  /** Newest event in the view the server knows about; null when the view has none. */
  latestEventId: string | null;
  /** The room still counts as unread on the server. */
  roomUnread: boolean;
  /** The scroll container, read at attempt time so a stale render can never mark read. */
  getScrollElement: () => HTMLElement | null;
  /** Whether the view reaches the live end (nothing newer is below it). */
  isAtLiveEnd: () => boolean;
  /** The newest message was on screen, so everything above it is read */
  onRead?: () => void;
}

interface LastSent {
  roomId: string;
  eventId: string;
  at: number;
}

/**
 * Sends the read receipt for the open room: when a new event arrives, on regaining focus, and as
 * a safety net while the room sits at the bottom. It never marks read while scrolled up, while the
 * tab is hidden or unfocused, or when the view is not at the live end.
 *
 * The returned callback is safe to call from any effect; it decides for itself whether a receipt
 * is due.
 */
export function useTimelineReadReceipts(options: Options): () => void {
  const sendReadReceipts = useAtomValue(sendReadReceiptsAtom);
  const lastSentRef = useRef<LastSent | null>(null);
  const latestRef = useRef(options.latestEventId);
  latestRef.current = options.latestEventId;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const send = useCallback(
    (eventId: string) => {
      const { client, roomId, timeline, onRead } = optionsRef.current;
      onRead?.();
      lastSentRef.current = { roomId, eventId, at: Date.now() };
      // Capture before the request: a banner shown while the receipt is in flight belongs to a
      // newer message, so its arrival must stop the read from withdrawing it when the request
      // resolves (Linux closes the popup synchronously through the notification server).
      const notificationVersion = roomNotificationVersion(client, roomId);
      const sent = timeline
        ? timeline.markAsRead(!sendReadReceipts)
        : client.markRoomAsRead(roomId, !sendReadReceipts);
      void sent.then(
        () => {
          // Read in the open room: its banners are seen, and it drops out of the mention and
          // inbox counts. The refresh is shared and throttled, so reading along does not refetch
          // the counts for every message.
          closeRoomNotifications(client, roomId, notificationVersion);
          scheduleNotificationCountsRefresh();
        },
        () => {
          // Let the next attempt (the safety net) try the same event again: a receipt that failed
          // must not be remembered as sent, or the room stays unread until it is reopened.
          if (lastSentRef.current?.roomId === roomId && lastSentRef.current.eventId === eventId) {
            lastSentRef.current = null;
          }
        }
      );
    },
    [sendReadReceipts]
  );

  const attempt = useCallback(() => {
    const current = optionsRef.current;
    const latest = latestRef.current;
    const last = lastSentRef.current?.roomId === current.roomId ? lastSentRef.current : null;
    const scrollEl = current.getScrollElement();
    // Read the geometry instead of trusting a render-time flag: after opening a room scrolled to
    // an unread divider the flag can still say "bottom" for a frame.
    const atBottom = scrollEl ? distanceFromBottom(scrollEl) <= AT_BOTTOM_PX : true;
    const decision = decideReadReceipt({
      // On desktop these come from the shell: a Tauri window does not report focus or visibility
      // the way a browser tab does (see bridge/windowActivity).
      focused: isAppFocused(),
      visible: isAppVisible(),
      atBottom,
      atLiveEnd: current.isAtLiveEnd(),
      latestEventId: latest,
      lastSentEventId: last?.eventId ?? null,
      lastSentAt: last?.at ?? null,
      roomUnread: current.roomUnread,
      now: Date.now(),
    });
    if (!decision.send || !isServerEventId(latest)) return;
    send(latest);
  }, [send]);

  // Safety net: an event that arrived mid-render, a receipt that failed, or a late echo all get
  // another try without waiting for the next timeline update.
  useEffect(() => {
    const timer = window.setInterval(attempt, SAFETY_NET_MS);
    return () => window.clearInterval(timer);
  }, [attempt]);

  // Catch up on what arrived while the app was in the background, including a desktop window
  // restored from the tray or brought back with Alt+Tab.
  useEffect(() => {
    const onWake = () => {
      if (isAppVisible()) attempt();
    };
    return onAppActivityChange(onWake);
  }, [attempt]);

  return attempt;
}
