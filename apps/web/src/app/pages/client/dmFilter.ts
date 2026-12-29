/**
 * Filtering for the direct-message list, standalone and merged into Home alike. Only DM
 * entries are ever passed through here, so Home rooms are untouched by a DM filter; the
 * entries keep the order they arrived in (the sort is the caller's, as before).
 */
export type DmFilterMode = 'all' | 'unread' | 'friends' | 'favourites';

export const DM_FILTER_MODES: readonly DmFilterMode[] = ['all', 'unread', 'friends', 'favourites'];

/** The DM fields a filter reads; `DmEntry` satisfies this structurally. */
export interface DmFilterable {
  roomId: string;
  partnerId: string;
  partnerName: string;
  unread: { unread: boolean };
}

export interface DmFilterContext {
  /** Rooms starred as favourites (`favouriteRoomsAtom`). */
  favouriteRoomIds: ReadonlySet<string>;
  /** User IDs with an accepted (mutual) friendship only — never pending requests. */
  acceptedFriendIds: ReadonlySet<string>;
}

/**
 * Whether one DM passes the mode. Unread reads `entry.unread.unread`, which comes from
 * `roomUnreadState` and so already includes a manual mark-as-unread.
 */
export function dmMatchesFilter(
  entry: DmFilterable,
  mode: DmFilterMode,
  context: DmFilterContext
): boolean {
  switch (mode) {
    case 'all':
      return true;
    case 'unread':
      return entry.unread.unread;
    case 'friends':
      return entry.partnerId !== '' && context.acceptedFriendIds.has(entry.partnerId);
    case 'favourites':
      return context.favouriteRoomIds.has(entry.roomId);
  }
}

/** Whether the partner's name or Matrix ID matches the query (case-insensitive). */
export function dmMatchesQuery(entry: DmFilterable, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === '') return true;
  return entry.partnerName.toLowerCase().includes(q) || entry.partnerId.toLowerCase().includes(q);
}

/** The DMs matching both the mode and the query, in their original order. */
export function filterDms<T extends DmFilterable>(
  entries: readonly T[],
  mode: DmFilterMode,
  query: string,
  context: DmFilterContext
): T[] {
  return entries.filter(
    (entry) => dmMatchesFilter(entry, mode, context) && dmMatchesQuery(entry, query)
  );
}

/** True when the filter narrows the list at all — the state the clear/reset affordance answers. */
export function isDmFilterActive(mode: DmFilterMode, query: string): boolean {
  return mode !== 'all' || query.trim() !== '';
}
