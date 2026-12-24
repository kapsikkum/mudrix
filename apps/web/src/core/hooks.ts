import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  RoomTimeline,
  TimelineDisplay,
  TimelineEntry,
  TimelineKind,
  TypingUser,
  MudrixClient,
} from '@mudrix/core';
import { applyDiffs } from './listDiff';

const PAGE = 30;
const MAIN: TimelineKind = { type: 'main' };
const RETRY_BASE_MS = 400;
const RETRY_MAX_MS = 5000;

/**
 * The live timeline of a room (or one of its threads, or its pinned messages). With `display` the
 * core lays it out the way the app shows it (image groups, hidden events, `grouped`).
 */
export function useTimeline(
  client: MudrixClient,
  roomId: string,
  kind: TimelineKind = MAIN,
  enabled = true,
  display?: TimelineDisplay
) {
  const kindKey = JSON.stringify(kind);
  const displayKey = display ? JSON.stringify(display) : null;
  const displayRef = useRef(displayKey);
  displayRef.current = displayKey;
  const [entries, setEntries] = useState<TimelineEntry[]>([]);
  const [atStart, setAtStart] = useState(false);
  const [loading, setLoading] = useState(false);
  // An unread timeline shows the messages around the read marker until it goes live
  const [live, setLive] = useState(true);
  const [openAt, setOpenAt] = useState<string | null>(null);
  const timelineRef = useRef<RoomTimeline | null>(null);
  const [timeline, setTimeline] = useState<RoomTimeline | null>(null);
  // Page-fetch failures back off instead of reading as "start of room" or retrying at full tilt.
  const pageFailuresRef = useRef(0);
  const pageRetryAtRef = useRef(0);
  const nextPageBackoff = useCallback(() => {
    const delay = Math.min(RETRY_BASE_MS * 2 ** pageFailuresRef.current, RETRY_MAX_MS);
    pageFailuresRef.current++;
    return delay;
  }, []);

  useEffect(() => {
    let cancelled = false;
    let subscription: { cancel(): void } | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;

    setEntries([]);
    setAtStart(false);
    setLive(true);
    setOpenAt(null);
    pageFailuresRef.current = 0;
    pageRetryAtRef.current = 0;
    // Loading from the first frame on: opening the timeline can itself take a moment
    setLoading(enabled);
    if (!enabled) return;
    let retryDelay = RETRY_BASE_MS;

    const connect = async () => {
      try {
        const parsed = JSON.parse(kindKey) as TimelineKind;
        const t = await client.timelineOf(roomId, parsed);
        if (cancelled) return;
        // Before watching, so the first rows already come laid out
        if (displayRef.current) {
          await t
            .setDisplay(JSON.parse(displayRef.current) as TimelineDisplay)
            .catch(() => undefined);
          if (cancelled) return;
        }
        retryDelay = RETRY_BASE_MS;
        timelineRef.current = t;
        setTimeline(t);
        subscription =
          parsed.type === 'unread'
            ? t.watchShown((update) => {
                setLive(update.live);
                if (update.openAt) setOpenAt(update.openAt);
                setEntries((list) => applyDiffs(list, update.diffs));
              })
            : t.watch((diffs) => setEntries((list) => applyDiffs(list, diffs)));
        try {
          const atStartResult = await t.paginateBack(PAGE);
          if (cancelled) return;
          setAtStart(atStartResult);
          pageFailuresRef.current = 0;
          pageRetryAtRef.current = 0;
        } catch {
          // An error is not the start of the room: leave atStart alone and back off.
          if (cancelled) return;
          pageRetryAtRef.current = Date.now() + nextPageBackoff();
        }
        if (cancelled) return;
        setLoading(false);
      } catch {
        if (cancelled) return;
        const delay = retryDelay;
        retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
        retryTimer = setTimeout(connect, delay);
      }
    };

    void connect();

    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      subscription?.cancel();
      timelineRef.current = null;
      setTimeline(null);
    };
  }, [client, roomId, kindKey, enabled, nextPageBackoff]);

  // A changed setting lays the open timeline out again
  useEffect(() => {
    if (!timeline || !displayKey) return;
    void timeline.setDisplay(JSON.parse(displayKey) as TimelineDisplay).catch(() => undefined);
  }, [timeline, displayKey]);

  const loadOlder = useCallback(async () => {
    const timeline = timelineRef.current;
    if (!timeline || loading || atStart) return;
    if (Date.now() < pageRetryAtRef.current) return;
    setLoading(true);
    try {
      setAtStart(await timeline.paginateBack(PAGE));
      pageFailuresRef.current = 0;
      pageRetryAtRef.current = 0;
    } catch {
      // Not the end of the room: keep atStart false and wait out the backoff before retrying.
      pageRetryAtRef.current = Date.now() + nextPageBackoff();
    }
    setLoading(false);
  }, [loading, atStart, nextPageBackoff]);

  return { entries, atStart, loading, loadOlder, timeline, live, openAt };
}

/** Other users typing in the room, while the timeline is open */
export function useTypingUsers(timeline: RoomTimeline | null) {
  const [users, setUsers] = useState<TypingUser[]>([]);
  useEffect(() => {
    setUsers([]);
    if (!timeline) return;
    const subscription = timeline.watchTyping(setUsers);
    return () => subscription.cancel();
  }, [timeline]);
  return users;
}
