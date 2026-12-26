/**
 * One-shot reveal of the selected room row in the virtualised room list.
 *
 * A room navigation (including a cold deep link whose list has not loaded yet)
 * creates a pending reveal. The reveal is consumed the first time the row is
 * present in the active view's rows and the sidebar can actually be seen, so
 * later activity reordering the same room, or the user scrolling the sidebar
 * to browse, never scrolls it back into view.
 */

export interface RevealRow {
  roomId: string | null;
  /** A row kept visible inside a collapsed section, shown at compact height */
  compact?: boolean;
}

/** The room a `/r/…` or `/dm/…` URL points at, or null on any other page */
export function roomIdFromRoomPath(pathname: string): string | null {
  const match = pathname.match(/^\/(?:r|dm)\/(.+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Index of the room's row, or -1 when the room has no row in this list (still
 * loading, in a closed Archived section, or not part of the active view).
 * With duplicate rows a full row wins over a compact one in a collapsed
 * section; otherwise the first row wins.
 */
export function findRevealIndex(rows: readonly RevealRow[], roomId: string): number {
  let firstCompact = -1;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row.roomId !== roomId) continue;
    if (!row.compact) return index;
    if (firstCompact === -1) firstCompact = index;
  }
  return firstCompact;
}

export class RoomRevealCoordinator {
  private syncedRoomId: string | null | undefined;
  private syncedNavigationKey = '';
  private pendingRoomId: string | null = null;

  get pendingRoomId(): string | null {
    return this.pendingRoomId;
  }

  /**
   * Record the current room navigation. A new room, or a new navigation to
   * the same room (its history entry changed), replaces any pending reveal;
   * the same pair again never recreates a consumed one. Leaving room pages
   * clears the pending reveal.
   */
  syncNavigation(roomId: string | null, navigationKey: string): void {
    if (
      this.syncedRoomId === roomId &&
      this.syncedNavigationKey === navigationKey &&
      this.syncedRoomId !== undefined
    ) {
      return;
    }
    this.syncedRoomId = roomId;
    this.syncedNavigationKey = navigationKey;
    this.pendingRoomId = roomId;
  }

  /**
   * The index to reveal, consuming the pending reveal, or -1 to keep waiting.
   * The reveal stays pending while it is not yet possible (the sidebar is a
   * closed drawer), while the list is still loading, and while the room is
   * unavailable in the active view, so a view switch or a section opening
   * later can still reveal it exactly once. The caller scrolls with
   * `align: 'auto'`, which leaves an already visible row where it is.
   */
  attemptReveal(rows: readonly RevealRow[], revealPossible: boolean): number {
    if (!this.pendingRoomId || !revealPossible) return -1;
    const index = findRevealIndex(rows, this.pendingRoomId);
    if (index === -1) return -1;
    this.pendingRoomId = null;
    return index;
  }
}
