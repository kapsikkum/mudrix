/**
 * How the room list is ordered. Shared with Android and iOS through the
 * `io.github.kapsikkum.mudrix.room_list` account data's `sort` field.
 *
 * - `recent`: latest activity first, Home as one list
 * - `newest` / `oldest`: by room creation, Home as one list
 * - `categorised`: sections and the order the user dragged rooms into
 */
export type RoomSortMode = 'recent' | 'newest' | 'oldest' | 'categorised';

export const ROOM_SORT_MODES: readonly RoomSortMode[] = [
  'recent',
  'newest',
  'oldest',
  'categorised',
];

/**
 * The sort mode in the room list account data. The web list has always used its sections and
 * custom order, so an account that never picked a mode keeps that.
 */
export function getRoomSortMode(content: Record<string, unknown> | null | undefined): RoomSortMode {
  const sort = content?.sort;
  return ROOM_SORT_MODES.includes(sort as RoomSortMode) ? (sort as RoomSortMode) : 'categorised';
}

/** The room list account data with a new sort mode, keeping the other platforms' fields */
export function withRoomSortMode(
  content: Record<string, unknown> | null | undefined,
  mode: RoomSortMode
): Record<string, unknown> {
  return { ...(content ?? {}), sort: mode };
}

/** Whether the mode orders rooms by a timestamp instead of sections and custom order */
export const isTimeSorted = (mode: RoomSortMode): boolean => mode !== 'categorised';

/**
 * Orders by a timestamp: newest first unless `ascending`. Rows without one go last, and equal
 * keys fall back to the name, so rooms that never had activity keep a stable order.
 */
function sortByTime<T>(
  items: T[],
  timeOf: (item: T) => number | null | undefined,
  nameOf: (item: T) => string,
  ascending: boolean
): T[] {
  return [...items].sort((a, b) => {
    const ta = timeOf(a) ?? null;
    const tb = timeOf(b) ?? null;
    if (ta !== null && tb === null) return -1;
    if (ta === null && tb !== null) return 1;
    const diff = ta === null || tb === null ? 0 : ascending ? ta - tb : tb - ta;
    return diff || nameOf(a).localeCompare(nameOf(b));
  });
}

export interface RoomSortKeys<T> {
  activityOf: (item: T) => number | null | undefined;
  createdOf: (item: T) => number | null | undefined;
  nameOf: (item: T) => string;
}

/** The items in a time-based mode's order; `categorised` leaves them as they are */
export function sortByMode<T>(items: T[], mode: RoomSortMode, keys: RoomSortKeys<T>): T[] {
  switch (mode) {
    case 'recent':
      return sortByTime(items, keys.activityOf, keys.nameOf, false);
    case 'newest':
      return sortByTime(items, keys.createdOf, keys.nameOf, false);
    case 'oldest':
      return sortByTime(items, keys.createdOf, keys.nameOf, true);
    case 'categorised':
      return items;
  }
}

/**
 * Sorts each run of consecutive items that share a run key (rooms at the same depth under one
 * header) and leaves items without one (headers) where they are.
 */
export function sortRunsByMode<T>(
  items: T[],
  mode: RoomSortMode,
  runKey: (item: T) => number | null,
  keys: RoomSortKeys<T>
): T[] {
  if (!isTimeSorted(mode)) return items;
  const out: T[] = [];
  let run: T[] = [];
  let key: number | null = null;
  const flush = () => {
    out.push(...sortByMode(run, mode, keys));
    run = [];
  };
  for (const item of items) {
    const k = runKey(item);
    if (k === null || k !== key) flush();
    key = k;
    if (k === null) out.push(item);
    else run.push(item);
  }
  flush();
  return out;
}
