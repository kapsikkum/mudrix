import type { ReceiptUser } from '@/app/hooks/useRoomReceipts';

/** What placing a receipt needs to know about a rendered timeline row */
export interface ReceiptRow {
  eventId: string;
  senderId: string;
  isSystemMessage: boolean;
  /** Other events shown inside this row (a gallery, a call), which a receipt can point at too */
  coveredEventIds?: string[];
}

/**
 * Where each reader's avatar goes: the row their read receipt points at. Sending a message is no
 * proof that someone read what came before it, so it never moves their marker. A reader's marker
 * does not sit on their own messages, so it moves back to the last message from someone else.
 */
export function placeReceipts(
  rows: ReceiptRow[],
  receipts: Map<string, ReceiptUser[]>
): Map<string, ReceiptUser[]> {
  const indexOfEvent = new Map<string, number>();
  rows.forEach((row, i) => {
    if (row.eventId) indexOfEvent.set(row.eventId, i);
    row.coveredEventIds?.forEach((id) => indexOfEvent.set(id, i));
  });

  const readers = new Map<string, { user: ReceiptUser; pos: number }>();
  for (const [eventId, users] of receipts) {
    const pos = indexOfEvent.get(eventId);
    if (pos === undefined) continue;
    for (const user of users) {
      const known = readers.get(user.userId);
      if (!known || pos > known.pos) readers.set(user.userId, { user, pos });
    }
  }

  const out = new Map<string, ReceiptUser[]>();
  for (const { user, pos } of readers.values()) {
    let i = pos;
    while (i >= 0 && rows[i].senderId === user.userId) i -= 1;
    const targetId = i >= 0 ? rows[i].eventId : null;
    if (!targetId) continue;
    const list = out.get(targetId) ?? [];
    list.push(user);
    out.set(targetId, list);
  }
  return out;
}
