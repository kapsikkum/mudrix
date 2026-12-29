import type { MudrixClient } from '@mudrix/core';

type Content = Record<string, unknown>;
export type StateEntry = [type: string, stateKey: string, content: Content];
type StateReader = Pick<MudrixClient, 'stateEventsOfTypes'>;

interface CachedRead {
  roomId: string;
  types: readonly string[];
  at: number;
  events: Promise<StateEntry[]>;
  /** What the room had when it was last read, used when a newer read fails */
  known?: StateEntry[];
}

const STATE_TTL_MS = 5 * 60_000;
const reads = new WeakMap<StateReader, Map<string, CachedRead>>();

function readsOf(client: StateReader): Map<string, CachedRead> {
  let byKey = reads.get(client);
  if (!byKey) {
    byKey = new Map();
    reads.set(client, byKey);
  }
  return byKey;
}

const readKey = (roomId: string, types: readonly string[]) => `${roomId}\n${types.join('\n')}`;

/** Every read downloads the room's whole state, so it is shared and kept for a while */
export function cachedStateEvents(
  client: StateReader,
  roomId: string,
  types: readonly string[]
): Promise<StateEntry[]> {
  const byKey = readsOf(client);
  const key = readKey(roomId, types);
  const previous = byKey.get(key);
  if (previous && Date.now() - previous.at < STATE_TTL_MS) return previous.events;

  const read: CachedRead = {
    roomId,
    types,
    at: Date.now(),
    known: previous?.known,
    events: (client.stateEventsOfTypes(roomId, [...types]) as Promise<StateEntry[]>).then(
      (events) => {
        read.known = events;
        return events;
      },
      (error) => {
        read.at = 0;
        if (read.known) return read.known;
        throw error;
      }
    ),
  };
  byKey.set(key, read);
  return read.events;
}

/** Makes the next read of these rooms go to the server; returns whether anything was dropped */
export function expireStateEvents(
  client: StateReader,
  { roomId, olderThanMs = 0 }: { roomId?: string; olderThanMs?: number } = {}
): boolean {
  let expired = false;
  for (const read of readsOf(client).values()) {
    if (roomId && read.roomId !== roomId) continue;
    if (Date.now() - read.at < olderThanMs) continue;
    read.at = 0;
    expired = true;
  }
  return expired;
}

/** What the room had when it was last read, however long ago */
export function knownStateEvents(
  client: StateReader,
  roomId: string,
  types: readonly string[]
): StateEntry[] | undefined {
  return readsOf(client).get(readKey(roomId, types))?.known;
}

/**
 * Puts state that was just saved into what is already known, without waiting for the server. A
 * read still under way may have started before the save, so its answer is not used.
 */
export function applySavedState(
  client: StateReader,
  roomId: string,
  stateKey: string,
  content: Content,
  types: readonly string[]
): void {
  const byKey = readsOf(client);
  for (const [key, read] of byKey) {
    const saved = read.types.filter((type) => types.includes(type));
    if (read.roomId !== roomId || saved.length === 0) continue;
    if (!read.known) {
      byKey.delete(key);
      continue;
    }
    const known = [
      ...read.known.filter(([type, k]) => k !== stateKey || !saved.includes(type)),
      ...saved.map((type): StateEntry => [type, stateKey, content]),
    ];
    byKey.set(key, { ...read, at: Date.now(), known, events: Promise.resolve(known) });
  }
}
