import type { UnreadState } from '@/util/mentions';
import type { RoomEntry } from './useRooms';

export interface HierarchySpaceItem {
  kind: 'space';
  roomId: string;
  categoryKey: string;
  name: string;
  avatarMxc: string | null;
  unread: UnreadState;
  isRoot: boolean;
  depth: number;
}

export interface HierarchyRoomItem {
  kind: 'room';
  roomId: string;
  parentSpaceId: string;
  categoryKey: string;
  entry: RoomEntry;
  depth: number;
}

export type HierarchyItem = HierarchySpaceItem | HierarchyRoomItem;

export interface HierarchyBuildDeps {
  childIds: (nodeId: string) => string[];
  isSpace: (id: string) => boolean;
  isJoinedSpace: (id: string) => boolean;
  /** Room to list under a space, or null when the room itself is filtered out. */
  roomItem: (
    roomId: string,
    parentSpaceId: string,
    categoryKey: string,
    depth: number
  ) => HierarchyRoomItem | null;
  spaceHeader: (
    spaceId: string,
    categoryKey: string,
    depth: number,
    isRoot: boolean
  ) => HierarchySpaceItem;
  /** Keep categories (sub-spaces) that hold no rooms yet, so they can be filled and managed */
  includeEmpty?: boolean;
}

interface SubspaceNode {
  header: HierarchySpaceItem;
  rooms: HierarchyRoomItem[];
  spaces: SubspaceNode[];
}

interface BuiltSubtree {
  rooms: HierarchyRoomItem[];
  spaces: SubspaceNode[];
  activeChain: boolean;
}

/**
 * Flattens the space tree under `rootSpaceId` depth-first: a space's own rooms
 * first, then its sub-spaces. `deps` supplies the graph lookups and the
 * host-specific room/header rendering.
 *
 * Child spaces are expanded along the current ancestor path only. A child
 * space already on that path (an indirect cycle, a back-edge to the root, or
 * a self-child) is dropped instead of recursed into, so a joined-space cycle
 * cannot loop forever or repeat the cyclic space. The guard is per path, not
 * global, so a space reached through two different parents (a diamond) is
 * still visited under each parent; its rooms are claimed once, on first visit.
 *
 * A space that was already expanded under a joined chain is not expanded
 * again: all its rooms are claimed by then, so a second pass could only add
 * empty headers, and re-walking shared branches grows exponentially with
 * layers of shared spaces. The repeat keeps its own header (with
 * `includeEmpty`) but not a copy of its sub-spaces.
 */
export function buildHierarchyItems(
  rootSpaceId: string,
  deps: HierarchyBuildDeps
): HierarchyItem[] {
  const includeEmpty = deps.includeEmpty ?? false;
  const claimed = new Set<string>();
  const expanded = new Set<string>();

  const buildTree = (
    nodeId: string,
    depth: number,
    catPrefix: string,
    ancestorsJoined: boolean,
    ancestors: ReadonlySet<string>
  ): BuiltSubtree => {
    if (expanded.has(nodeId)) return { rooms: [], spaces: [], activeChain: true };
    const path = new Set(ancestors);
    path.add(nodeId);
    const children = deps.childIds(nodeId);
    const activeChain = ancestorsJoined && deps.isJoinedSpace(nodeId);

    const childSubtrees: Array<{ id: string; catKey: string; sub: BuiltSubtree }> = [];
    for (const childId of children) {
      if (!deps.isSpace(childId)) continue;
      // Cycle guard: never expand a space already on this path.
      if (path.has(childId)) continue;
      const sub = buildTree(childId, depth + 1, `${catPrefix}::${childId}`, activeChain, path);
      childSubtrees.push({ id: childId, catKey: `${catPrefix}::${childId}`, sub });
    }

    const spaces: SubspaceNode[] = [];
    for (const { id, catKey, sub } of childSubtrees) {
      const hasContent = sub.rooms.length > 0 || sub.spaces.length > 0;
      if (!(sub.activeChain && (hasContent || includeEmpty))) continue;
      spaces.push({
        header: deps.spaceHeader(id, catKey, depth + 1, false),
        rooms: sub.activeChain ? sub.rooms : [],
        spaces: sub.spaces,
      });
    }

    const rooms: HierarchyRoomItem[] = [];
    for (const childId of children) {
      if (deps.isSpace(childId)) continue;
      if (claimed.has(childId)) continue;
      if (!activeChain) continue;
      const item = deps.roomItem(childId, nodeId, catPrefix, depth + 1);
      if (!item) continue;
      claimed.add(childId);
      rooms.push(item);
    }

    if (activeChain) expanded.add(nodeId);
    return { rooms, spaces, activeChain };
  };

  const rootCategoryKey = `${rootSpaceId}::${rootSpaceId}`;
  const tree = buildTree(rootSpaceId, 0, rootCategoryKey, true, new Set<string>());

  const result: HierarchyItem[] = [];

  const emitSpaces = (sections: SubspaceNode[]) => {
    for (const section of sections) {
      result.push(section.header);
      for (const room of section.rooms) result.push(room);
      emitSpaces(section.spaces);
    }
  };

  if (tree.rooms.length > 0 || includeEmpty) {
    result.push(deps.spaceHeader(rootSpaceId, rootCategoryKey, 0, true));
    for (const room of tree.rooms) result.push(room);
  }

  emitSpaces(tree.spaces);

  return result;
}
