/** The part of a sidebar list row needed to tell which room it shows */
export type RevealRow = {
  kind: string;
  /** Set on Home and Direct Messages rows */
  entry?: { roomId: string };
  /** Set on space rows; a sub-space header carries one too, for the space itself */
  item?: { roomId?: string };
};

export type RevealList = 'dms' | 'space' | 'home';

/**
 * The index of the row showing `roomId` in a sidebar list, or -1 when the list has no such row
 * (the room belongs to another list, sits in a collapsed category, or the list is still loading).
 * Headers and section rows are never a match, even when they carry the id of a space.
 */
export function roomRowIndex(
  list: RevealList,
  rows: readonly RevealRow[],
  roomId: string | null
): number {
  if (!roomId) return -1;
  return rows.findIndex((row) => {
    if (list === 'dms') return row.kind === 'dm' && row.entry?.roomId === roomId;
    if (list === 'space') return row.kind === 'room' && row.item?.roomId === roomId;
    return (row.kind === 'room' || row.kind === 'dm') && row.entry?.roomId === roomId;
  });
}
