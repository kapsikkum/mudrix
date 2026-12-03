import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { refreshRoomSettings, useClient, useRoomSettings } from '@/app/data';
import { useCanSendState } from '@/app/hooks/useCanSendState';

/**
 * The addresses of a room or space: the main one, the others (published ones and the ones on the
 * server's directory, without the main one), whether the room is in the server's directory, and
 * the changes that keep the alias directory and the room's `m.room.canonical_alias` in step.
 * Failures are thrown for the caller to show.
 */
export function useRoomAliases(roomId: string) {
  const client = useClient();
  const queryClient = useQueryClient();
  const { data: settings } = useRoomSettings(roomId);
  const canEdit = useCanSendState(roomId)('m.room.canonical_alias');

  const canonicalAlias: string | null = settings?.canonicalAlias || null;
  const altAliases = settings?.altAliases;
  const localAliases = settings?.localAliases;
  const aliases = useMemo(
    () =>
      [...new Set([...(altAliases ?? []), ...(localAliases ?? [])])].filter(
        (a) => a !== canonicalAlias
      ),
    [altAliases, localAliases, canonicalAlias]
  );

  const published = settings?.published ?? false;
  // The directory only takes public rooms; a listed one can always be taken off the list.
  const canPublish = published || settings?.joinRule === 'public';

  const refresh = useCallback(
    () => refreshRoomSettings(queryClient, roomId),
    [queryClient, roomId]
  );

  const onAdd = useCallback(
    async (alias: string) => {
      await client.addAddress(roomId, alias);
      void refresh();
    },
    [client, roomId, refresh]
  );

  const onRemove = useCallback(
    async (alias: string) => {
      await client.removeAddress(roomId, alias);
      void refresh();
    },
    [client, roomId, refresh]
  );

  const onSetCanonical = useCallback(
    async (alias: string) => {
      await client.setMainAddress(roomId, alias);
      void refresh();
    },
    [client, roomId, refresh]
  );

  const onPublish = useCallback(
    async (value: boolean) => {
      await client.setPublished(roomId, value);
      void refresh();
    },
    [client, roomId, refresh]
  );

  return {
    canonicalAlias,
    aliases,
    canEdit,
    published,
    canPublish,
    onAdd,
    onRemove,
    onSetCanonical,
    onPublish,
  };
}

export type RoomAliases = ReturnType<typeof useRoomAliases>;
