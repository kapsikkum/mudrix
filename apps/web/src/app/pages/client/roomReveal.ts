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

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The room a `/r/…` or `/dm/…` URL points at, or null on any other page */
export function roomIdFromRoomPath(pathname: string): string | null {
  const match = pathname.match(/^\/(?:r|dm)\/(.+)/);
  return match ? decodeSegment(match[1]) : null;
}

export type RevealSidebarView = 'home' | 'dms' | 'space';

export interface RevealSidebarContext {
  view: RevealSidebarView;
  spaceId: string | null;
}

export interface RevealSpaceNode {
  spaceId: string;
  children: readonly { roomId: string }[];
}

/**
 * The sidebar context the current URL is meant to show, mirroring
 * ClientLayout's URL sync: route state wins where it is present, a DM route
 * is the DMs view (Home when direct chats are merged into it), and a room
 * route without state stays in its current space when it is a child there,
 * else goes to its parent space, else Home. While the space graph is still
 * loading that derivation is only provisional Home (the room list arrives
 * before the graph, so space rooms briefly list in Home); the coordinator
 * re-arms the reveal when the route-resolved context then transitions to
 * the room's space. Fields a route leaves unspecified mean the committed
 * context itself.
 */
export function intendedSidebarContext(input: {
  pathname: string;
  stateSidebar?: RevealSidebarView;
  stateSpaceId?: string | null;
  committed: RevealSidebarContext;
  graph: readonly RevealSpaceNode[];
  mergeHomeAndDms: boolean;
}): RevealSidebarContext {
  const { pathname, stateSidebar, stateSpaceId, committed, graph, mergeHomeAndDms } = input;
  const withMerge = (context: RevealSidebarContext): RevealSidebarContext =>
    mergeHomeAndDms && context.view === 'dms' ? { ...context, view: 'home' } : context;

  if (/^\/dm\//.test(pathname)) {
    return withMerge({
      view: stateSidebar ?? 'dms',
      spaceId: stateSpaceId !== undefined ? stateSpaceId : null,
    });
  }

  const spaceMatch = pathname.match(/^\/space\/(.+)/);
  if (spaceMatch) {
    return withMerge({
      view: stateSidebar ?? 'space',
      spaceId: stateSpaceId !== undefined ? stateSpaceId : decodeSegment(spaceMatch[1]),
    });
  }

  const roomId = roomIdFromRoomPath(pathname);
  if (roomId) {
    if (stateSidebar !== undefined || stateSpaceId !== undefined) {
      return withMerge({
        view: stateSidebar ?? committed.view,
        spaceId: stateSpaceId !== undefined ? stateSpaceId : committed.spaceId,
      });
    }
    const keepSpaceId =
      committed.spaceId &&
      graph.some(
        (s) => s.spaceId === committed.spaceId && s.children.some((c) => c.roomId === roomId)
      )
        ? committed.spaceId
        : (graph.find((s) => s.children.some((c) => c.roomId === roomId))?.spaceId ?? null);
    return keepSpaceId ? { view: 'space', spaceId: keepSpaceId } : { view: 'home', spaceId: null };
  }

  if (pathname === '/' || pathname === '/friends') {
    return withMerge({
      view: stateSidebar ?? 'home',
      spaceId: stateSpaceId !== undefined ? stateSpaceId : null,
    });
  }

  return committed;
}

/** Whether a measured row lies entirely inside the actual viewport */
export function isRowFullyVisible(
  item: { start: number; end: number },
  scrollTop: number,
  viewportHeight: number
): boolean {
  return viewportHeight > 0 && item.start >= scrollTop && item.end <= scrollTop + viewportHeight;
}

/**
 * Whether a reveal is satisfied in the actual viewport: fully visible, or a
 * row taller than the viewport (a voice room with its participants block)
 * whose top — its header — is inside the viewport. A tall row can never be
 * fully visible, so requiring that would leave its reveal pending forever.
 */
export function isRowRevealVisible(
  item: { start: number; end: number },
  scrollTop: number,
  viewportHeight: number
): boolean {
  if (isRowFullyVisible(item, scrollTop, viewportHeight)) return true;
  return (
    viewportHeight > 0 &&
    item.end - item.start > viewportHeight &&
    item.start >= scrollTop &&
    item.start < scrollTop + viewportHeight
  );
}

/** How to scroll a row into view: tall rows align their top, the rest `auto` */
export function revealAlignFor(
  item: { start: number; end: number },
  viewportHeight: number
): 'start' | 'auto' {
  return viewportHeight > 0 && item.end - item.start > viewportHeight ? 'start' : 'auto';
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

/** A pending reveal and the navigation and sidebar context that created it */
export interface PendingReveal {
  roomId: string;
  navigationKey: string;
  contextKey: string;
  index: number;
}

export class RoomRevealCoordinator {
  private syncedRoomId: string | null | undefined;
  private syncedNavigationKey = '';
  private syncedContextKey = '';
  private pending: string | null = null;
  /** Contexts already revealed for the current navigation */
  private consumedContexts = new Set<string>();

  get pendingRoomId(): string | null {
    return this.pending;
  }

  /**
   * Record the current room navigation in its committed sidebar context. A
   * new room, or a new navigation to the same room (its history entry
   * changed), replaces any pending reveal. A context change under the same
   * navigation is a route resolution — the space graph or a listing setting
   * arriving after the room list, remapping a provisional context to the
   * intended one — and re-arms the reveal once for the new context, unless
   * that context was already revealed under this navigation. (Manual
   * sidebar switches navigate, so they arrive as a new navigation key, not
   * here.) The same triple again never recreates a consumed reveal, and
   * leaving room pages clears it.
   */
  syncNavigation(roomId: string | null, navigationKey: string, contextKey = ''): void {
    if (
      this.syncedRoomId === roomId &&
      this.syncedNavigationKey === navigationKey &&
      this.syncedContextKey === contextKey &&
      this.syncedRoomId !== undefined
    ) {
      return;
    }
    const sameNavigation =
      this.syncedRoomId === roomId &&
      this.syncedNavigationKey === navigationKey &&
      this.syncedRoomId !== undefined;
    this.syncedRoomId = roomId;
    this.syncedNavigationKey = navigationKey;
    this.syncedContextKey = contextKey;
    if (!sameNavigation) this.consumedContexts.clear();
    this.pending = roomId && !this.consumedContexts.has(contextKey) ? roomId : null;
  }

  /**
   * The pending reveal as it stands in these rows, without consuming it, or
   * null while it is not yet possible (the sidebar is a closed drawer), the
   * list is still loading, or the room is unavailable in the active view.
   * Callers scroll first and only `commitReveal` once the scroll is seen to
   * have survived the render that asked for it, so a restore or replay that
   * resets the scroll leaves the reveal pending to be rescheduled instead
   * of lost.
   */
  peekReveal(rows: readonly RevealRow[], revealPossible: boolean): PendingReveal | null {
    if (!this.pending || !revealPossible) return null;
    const index = findRevealIndex(rows, this.pending);
    return index >= 0
      ? {
          roomId: this.pending,
          navigationKey: this.syncedNavigationKey,
          contextKey: this.syncedContextKey,
          index,
        }
      : null;
  }

  /** Consume a peeked reveal, unless a newer navigation or context superseded it */
  commitReveal(reveal: PendingReveal): boolean {
    if (
      this.pending === reveal.roomId &&
      this.syncedNavigationKey === reveal.navigationKey &&
      this.syncedContextKey === reveal.contextKey
    ) {
      this.pending = null;
      this.consumedContexts.add(reveal.contextKey);
      return true;
    }
    return false;
  }

  /**
   * The index to reveal, consuming the pending reveal, or -1 to keep waiting.
   * The caller scrolls with `align: 'auto'`, which leaves an already visible
   * row where it is.
   */
  attemptReveal(rows: readonly RevealRow[], revealPossible: boolean): number {
    const reveal = this.peekReveal(rows, revealPossible);
    if (!reveal) return -1;
    this.commitReveal(reveal);
    return reveal.index;
  }
}
