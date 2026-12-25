import { useCallback, useEffect, useState } from 'react';

/** How long the line above the first unread message stays once those messages are read */
const STAYS_MS = 5000;
/** Matches the animation of `unreadDividerLeaving` */
const LEAVES_MS = 250;

interface Options {
  roomId: string;
  /** The first unread message, or null without a line */
  dividerId: string | null;
  /** Whether the line was on screen: until then it still shows where the unread messages start */
  seen: boolean;
  onGone: () => void;
}

/**
 * Takes the unread line away a moment after the room was read. Call `noteRead` when that happens;
 * `leaving` is true while the line fades out.
 */
export function useDividerLeaves({ roomId, dividerId, seen, onGone }: Options) {
  const [readRoom, setReadRoom] = useState<string | null>(null);
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const noteRead = useCallback(() => setReadRoom(roomId), [roomId]);
  useEffect(() => () => setReadRoom(null), [roomId]);

  const due = readRoom === roomId && seen && dividerId !== null;
  useEffect(() => {
    if (!due) return undefined;
    let gone: ReturnType<typeof setTimeout> | undefined;
    const stays = setTimeout(() => {
      setLeavingId(dividerId);
      gone = setTimeout(onGone, LEAVES_MS);
    }, STAYS_MS);
    return () => {
      clearTimeout(stays);
      clearTimeout(gone);
      setLeavingId(null);
    };
  }, [due, dividerId, onGone]);

  return { leaving: leavingId !== null && leavingId === dividerId, noteRead };
}
