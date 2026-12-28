import { useMemo } from 'react';
import type { RoomSummary, SpaceNode } from '@mudrix/core';
import { childrenOf, useAllRooms, useSpaceGraph } from '@/app/data';
import { isDmRoom } from '@/util/matrix';
import { NO_UNREAD, roomUnreadState, sumUnread, type UnreadState } from '@/util/mentions';
import { buildRoomEntry } from './useRooms';
import {
  buildHierarchyItems,
  type HierarchyItem,
  type HierarchyRoomItem,
} from './spaceHierarchyTree';
import {
  resolveSpaceChildren,
  useJoinedSpaceInfo,
  useSpaceHierarchyMap,
} from '@/app/features/space/spaceHierarchy';

export type { HierarchyItem, HierarchyRoomItem, HierarchySpaceItem } from './spaceHierarchyTree';

const EMPTY_FAVOURITES: ReadonlySet<string> = new Set<string>();

function spaceUnreadState(
  spaceId: string,
  graph: SpaceNode[],
  roomsById: Map<string, RoomSummary>,
  exclude: ReadonlySet<string>,
  visited = new Set<string>()
): UnreadState {
  if (visited.has(spaceId)) return NO_UNREAD;
  visited.add(spaceId);
  if (!graph.some((s) => s.spaceId === spaceId)) return NO_UNREAD;

  const states: UnreadState[] = [];
  for (const { roomId: childId } of childrenOf(graph, spaceId)) {
    // Descend into local sub-spaces too, so nested sections aggregate unread.
    if (graph.some((s) => s.spaceId === childId)) {
      states.push(spaceUnreadState(childId, graph, roomsById, exclude, visited));
      continue;
    }
    const child = roomsById.get(childId);
    if (!child || child.isInvite) continue;
    // Favourited rooms are rendered in their own section, so their unread
    // must not also light up the ancestor space header.
    if (exclude.has(childId)) continue;
    if (isDmRoom(child)) continue;
    if (child.isTombstoned) continue;
    states.push(roomUnreadState(child));
  }
  return sumUnread(states);
}

export function useSpaceHierarchy(
  spaceId: string | null,
  exclude: ReadonlySet<string> = EMPTY_FAVOURITES,
  /** Keep categories (sub-spaces) that hold no rooms yet, so they can be filled and managed */
  includeEmpty = false
): HierarchyItem[] {
  const allRooms = useAllRooms();
  const graph = useSpaceGraph();
  const { map: serverMap } = useSpaceHierarchyMap(spaceId);

  const joinedSpaceIds = useMemo(() => graph.map((s) => s.spaceId), [graph]);
  const spaceInfo = useJoinedSpaceInfo(joinedSpaceIds);

  return useMemo((): HierarchyItem[] => {
    if (!spaceId) return [];
    const roomsById = new Map(allRooms.map((r) => [r.id, r]));
    const joinedSpaces = new Set(joinedSpaceIds);

    const isSpace = (id: string): boolean => {
      const summ = serverMap.get(id);
      if (summ?.room_type === 'm.space') return true;
      return joinedSpaces.has(id) || roomsById.get(id)?.isSpace === true;
    };

    const childIds = (nodeId: string): string[] =>
      resolveSpaceChildren(nodeId, graph, nodeId === spaceId ? serverMap : undefined).map(
        (c) => c.roomId
      );

    const makeRoom = (
      room: RoomSummary,
      parentSpaceId: string,
      catKey: string,
      depth: number
    ): HierarchyRoomItem => ({
      kind: 'room',
      roomId: room.id,
      parentSpaceId,
      categoryKey: catKey,
      entry: buildRoomEntry(room),
      depth,
    });

    return buildHierarchyItems(spaceId, {
      childIds,
      isSpace,
      isJoinedSpace: (id) => joinedSpaces.has(id),
      includeEmpty,
      roomItem: (childId, parentSpaceId, categoryKey, depth) => {
        const local = roomsById.get(childId);
        if (!local) return null;
        if (local.isInvite) return null;
        if (local.isTombstoned) return null;
        if (isDmRoom(local)) return null;
        return makeRoom(local, parentSpaceId, categoryKey, depth);
      },
      spaceHeader: (id, categoryKey, depth, isRoot) => {
        const local = spaceInfo.get(id);
        const unread = spaceUnreadState(id, graph, roomsById, exclude);
        if (isRoot) {
          return {
            kind: 'space',
            roomId: id,
            categoryKey,
            name: local?.name ?? id,
            avatarMxc: local?.avatarUrl ?? null,
            unread,
            isRoot: true,
            depth,
          };
        }
        const summ = serverMap.get(id);
        return {
          kind: 'space',
          roomId: id,
          categoryKey,
          name: local?.name ?? summ?.name ?? id,
          avatarMxc: local?.avatarUrl ?? summ?.avatar_url ?? null,
          unread,
          isRoot: false,
          depth,
        };
      },
    });
  }, [allRooms, graph, joinedSpaceIds, spaceInfo, spaceId, exclude, serverMap, includeEmpty]);
}
