import type {
  HierarchyItem,
  HierarchyRoomItem,
  HierarchySpaceItem,
} from '@/app/features/room/useSpaceHierarchy';

/** A sub-space heading or a room of the space list. `indent` counts the steps it is set in. */
export type SpaceTreeItem =
  | { kind: 'header'; item: HierarchySpaceItem; indent?: number }
  | { kind: 'room'; item: HierarchyRoomItem; compact?: boolean; indent?: number };

export interface CollectSpaceItemsOptions {
  isCollapsed(key: string): boolean;
  /** Whether a room stays listed under a folded heading (unread, open, in a call...) */
  keepRoom(item: HierarchyRoomItem): boolean;
  hideRootHeader: boolean;
  modernList: boolean;
}

/** Deepest step a row is set in, so a long chain of sub-spaces keeps room for the names */
export const MAX_SPACE_INDENT = 4;

const indentOf = (levels: number): number | undefined => {
  const indent = Math.min(MAX_SPACE_INDENT, Math.max(0, levels));
  return indent > 0 ? indent : undefined;
};

/**
 * Turns the flat, depth-first space hierarchy into the rows of the space list.
 *
 * An open heading is followed by its rooms and sub-spaces. A folded one hides everything inside
 * it, sub-spaces included, except the rooms `keepRoom` keeps, which are listed compact right
 * under it. The root heading only folds the space's own rooms. First-level sub-spaces and their rooms are not set in; each deeper level steps in once.
 */
export function collectSpaceItems(
  list: readonly HierarchyItem[],
  opts: CollectSpaceItemsOptions
): SpaceTreeItem[] {
  const out: SpaceTreeItem[] = [];
  const remaining = [...list];
  while (remaining.length > 0) {
    const head = remaining.shift()!;
    if (head.kind === 'room') {
      out.push({ kind: 'room', item: head, indent: indentOf(head.depth - 2) });
      continue;
    }
    const depth = head.depth;
    const chunk: HierarchyItem[] = [];
    // The root heading ("Rooms") stands for the space's own rooms only: the sub-spaces after
    // them are listed beside it, so folding it must leave them alone
    while (
      remaining.length > 0 &&
      remaining[0].depth > depth &&
      !(head.isRoot && remaining[0].kind === 'space')
    ) {
      chunk.push(remaining.shift()!);
    }
    // Without a heading the root can't be reopened, so Modern never collapses it
    const closed = !(opts.hideRootHeader && head.isRoot) && opts.isCollapsed(head.categoryKey);
    const fullyOpen = !closed;
    // A category stays listed while empty in Modern: it is how channels get put there
    if (fullyOpen || head.isRoot || chunk.length > 0 || opts.modernList) {
      out.push({ kind: 'header', item: head, indent: indentOf(depth - 1) });
      if (fullyOpen) {
        out.push(...collectSpaceItems(chunk, opts));
      } else {
        // The headings inside are hidden, so what is kept lines up as the folded heading's own
        const indent = indentOf(depth - 1);
        for (const sub of chunk) {
          if (sub.kind !== 'room' || !opts.keepRoom(sub)) continue;
          out.push({ kind: 'room', item: sub, compact: true, indent });
        }
      }
    }
  }
  return out;
}
