import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useAllRooms, useAllJoinedSpaces, useSpaceGraph, parentSpacesOf } from '@/app/data';

export interface MutualRoom {
  roomId: string;
  name: string;
  avatarMxc: string | null;
}

export interface MutualRooms {
  rooms: MutualRoom[];
  spaces: MutualRoom[];
}

type MutualSource = 'server' | 'local';

interface MutualRoomIds {
  ids: string[];
  source: MutualSource;
}

export function useMutualRooms(
  client: MatrixClient | null | undefined,
  userId: string | null | undefined,
  enabled = true
) {
  const allRooms = useAllRooms();
  const allSpaces = useAllJoinedSpaces();
  const spaceGraph = useSpaceGraph();

  const { data, isLoading } = useQuery<MutualRoomIds>({
    queryKey: ['mutual-rooms', client?.userId(), userId],
    queryFn: async () => {
      if (!client || !userId) return { ids: [], source: 'local' };
      const ids = await client.mutualRooms(userId);
      return ids ? { ids, source: 'server' } : { ids: [], source: 'local' };
    },
    enabled: enabled && !!client && !!userId,
    staleTime: 5 * 60_000,
  });

  const result = useMemo<MutualRooms>(() => {
    const rooms: MutualRoom[] = [];
    const spaces: MutualRoom[] = [];
    if (!client || !data) return { rooms, spaces };

    const seen = new Set<string>();
    const roomsMap = new Map(allRooms.map((r) => [r.id, r]));
    const spacesMap = new Map(allSpaces.map((s) => [s.id, s]));

    for (const id of data.ids) {
      if (seen.has(id)) continue;
      seen.add(id);

      const space = spacesMap.get(id);
      if (space) {
        if (parentSpacesOf(spaceGraph, id).length === 0) {
          spaces.push({
            roomId: id,
            name: space.name || id,
            avatarMxc: space.avatarUrl ?? null,
          });
        }
        continue;
      }

      const room = roomsMap.get(id);
      if (room && !room.isDirect && !room.isTombstoned) {
        rooms.push({
          roomId: id,
          name: room.name || id,
          avatarMxc: room.avatarUrl ?? null,
        });
      }
    }

    const byName = (a: MutualRoom, b: MutualRoom) => a.name.localeCompare(b.name);
    return { rooms: rooms.sort(byName), spaces: spaces.sort(byName) };
  }, [client, data, allRooms, allSpaces, spaceGraph]);

  return { ...result, source: data?.source ?? null, loading: isLoading };
}
