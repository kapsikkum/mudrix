import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useAccountData } from '@/app/data';
import { legacyMudrixKey, mudrixKey } from '@/util/namespace';
import { createDebouncedSaver, type DebouncedSaver } from '@/util/debouncedSaver';

/**
 * Private per-user notes, Discord-style: text only you can see, kept in account data (not a room
 * event) so it follows your account across devices and is never sent to the person it is about.
 */
const USER_NOTES_ACCOUNT_DATA = mudrixKey('user_notes');
const LEGACY_USER_NOTES_ACCOUNT_DATA = legacyMudrixKey('user_notes');
const MAX_NOTE_LENGTH = 1000;
const SAVE_DEBOUNCE_MS = 600;

function parseNotes(content: unknown): Record<string, string> {
  if (!content || typeof content !== 'object') return {};
  const notes = (content as Record<string, unknown>).notes;
  if (!notes || typeof notes !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [userId, value] of Object.entries(notes as Record<string, unknown>)) {
    if (typeof value === 'string' && value) out[userId] = value.slice(0, MAX_NOTE_LENGTH);
  }
  return out;
}

export function useUserNotes(client: MatrixClient | null | undefined): {
  getNote: (userId: string) => string;
  /** Debounced save; the promise resolves only after the write actually succeeds. */
  saveNote: (userId: string, note: string) => Promise<void>;
  /** Writes a pending debounced save now (blur / close / unmount) instead of dropping it. */
  flushPending: () => Promise<void>;
} {
  const current = useAccountData(USER_NOTES_ACCOUNT_DATA);
  const legacy = useAccountData(LEGACY_USER_NOTES_ACCOUNT_DATA);
  // The current name wins when both exist; an older device may still write the legacy one.
  const remote = useMemo(() => parseNotes(current ?? legacy), [current, legacy]);
  const [notes, setNotes] = useState<Record<string, string>>(remote);
  const latestRef = useRef<Record<string, string>>(remote);
  const clientRef = useRef(client);
  clientRef.current = client;

  const saverRef = useRef<DebouncedSaver | null>(null);
  if (!saverRef.current) {
    saverRef.current = createDebouncedSaver({
      delayMs: SAVE_DEBOUNCE_MS,
      write: async () => {
        const activeClient = clientRef.current;
        if (!activeClient) return;
        await activeClient.setAccountData(USER_NOTES_ACCOUNT_DATA, {
          notes: { ...latestRef.current },
        });
      },
    });
  }
  const saver = saverRef.current;

  useEffect(() => {
    latestRef.current = remote;
    setNotes(remote);
  }, [remote]);

  // Unmounting (popup closed) must flush a pending save, not cancel its timer and lose it.
  useEffect(
    () => () => {
      void saver.flush().catch(() => {});
    },
    [saver]
  );

  const getNote = useCallback((userId: string) => notes[userId] ?? '', [notes]);

  const saveNote = useCallback(
    (userId: string, note: string) => {
      if (!clientRef.current) return Promise.resolve();
      const trimmed = note.slice(0, MAX_NOTE_LENGTH);
      const next = { ...latestRef.current };
      if (trimmed) next[userId] = trimmed;
      else delete next[userId];
      latestRef.current = next;
      setNotes(next);
      return saver.schedule();
    },
    [saver]
  );

  const flushPending = useCallback(() => saver.flush(), [saver]);

  return { getNote, saveNote, flushPending };
}
