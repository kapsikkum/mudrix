import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { RoomTimeline, TimelineKind, MudrixClient } from '@mudrix/core';

export interface ComposerTimeline {
  roomId: string;
  threadId: string | null;
  getTimeline: () => Promise<RoomTimeline>;
}

export const ComposerTimelineContext = createContext<ComposerTimeline | null>(null);

/** How long a send waits for the timeline of the view before it opens one of its own */
const TIMELINE_WAIT_MS = 10_000;

interface TimelineWaiter {
  resolve: (timeline: RoomTimeline | Promise<RoomTimeline>) => void;
  timer: ReturnType<typeof setTimeout>;
}

function kindOf(threadId: string | null | undefined): TimelineKind {
  return threadId ? { type: 'thread', rootEventId: threadId } : { type: 'main' };
}

export function useSendTimeline(
  client: MudrixClient,
  roomId: string,
  threadId: string | null | undefined,
  provided?: RoomTimeline | null,
  eager = true
): { timeline: RoomTimeline | null; getTimeline: () => Promise<RoomTimeline> } {
  const key = `${roomId}|${threadId ?? ''}`;
  const external = provided !== undefined;
  const ownRef = useRef<{ key: string; promise: Promise<RoomTimeline> } | null>(null);
  const [own, setOwn] = useState<{ key: string; timeline: RoomTimeline } | null>(null);
  const waitersRef = useRef<TimelineWaiter[]>([]);

  const ensureOwn = useCallback(() => {
    if (ownRef.current?.key === key) return ownRef.current.promise;
    const promise = client.timelineOf(roomId, kindOf(threadId));
    const entry = { key, promise };
    ownRef.current = entry;
    promise.then(
      (timeline) => {
        if (ownRef.current === entry) setOwn({ key, timeline });
      },
      () => {
        if (ownRef.current === entry) ownRef.current = null;
      }
    );
    return promise;
  }, [client, key, roomId, threadId]);

  useEffect(() => {
    if (!external && eager) void ensureOwn().catch(() => {});
  }, [external, eager, ensureOwn]);

  // With the room it belongs to: an upload can outlive the switch to another room
  const providedRef = useRef({ key, timeline: provided });
  useLayoutEffect(() => {
    providedRef.current = { key, timeline: provided };
    if (!provided) return;
    const waiters = waitersRef.current.splice(0);
    for (const waiter of waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(provided);
    }
  }, [key, provided]);

  // What was sent while the room was still loading goes out even when the room is left
  useLayoutEffect(
    () => () => {
      providedRef.current = { key: '', timeline: undefined };
      const waiters = waitersRef.current.splice(0);
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.resolve(ensureOwn());
      }
    },
    [ensureOwn]
  );

  // Uploads keep calling this after the room has loaded or was left, so it can't depend on `provided`
  const getTimeline = useCallback((): Promise<RoomTimeline> => {
    const current = providedRef.current.key === key ? providedRef.current.timeline : undefined;
    if (current) return Promise.resolve(current);
    if (current === null) {
      return new Promise<RoomTimeline>((resolve) => {
        const waiter: TimelineWaiter = {
          resolve,
          timer: setTimeout(() => {
            const index = waitersRef.current.indexOf(waiter);
            if (index >= 0) waitersRef.current.splice(index, 1);
            resolve(ensureOwn());
          }, TIMELINE_WAIT_MS),
        };
        waitersRef.current.push(waiter);
      });
    }
    return ensureOwn();
  }, [key, ensureOwn]);

  const timeline = external ? (provided ?? null) : own?.key === key ? own.timeline : null;
  return { timeline, getTimeline };
}

export function useComposerTimeline(
  client: MudrixClient,
  roomId: string,
  threadId: string | null | undefined
): () => Promise<RoomTimeline> {
  const context = useContext(ComposerTimelineContext);
  const matches = context?.roomId === roomId && context.threadId === (threadId ?? null);
  const { getTimeline } = useSendTimeline(client, roomId, threadId, undefined, false);
  return matches ? context.getTimeline : getTimeline;
}
