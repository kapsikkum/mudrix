import { useEffect } from 'react';
import { useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import type { MudrixClient, SyncState } from '@mudrix/core';
import { applyDiffs } from '@/core/listDiff';
import { invalidateImagePacks } from '@/app/hooks/useUserPacks';
import {
  roomSectionOrderAtom,
  roomSectionsAtom,
  roomsAtom,
  roomTagNamesAtom,
  spaceGraphAtom,
  spacesAtom,
  syncReadyAtom,
  syncStateAtom,
} from './atoms';

const STALE_DELAY_MS = 200;
const SYNC_RESTART_DELAY_MS = 3000;
const STOPPED_STATES = new Set<SyncState>(['error', 'offline']);
/** People coming, going and calling; none of it is a room setting */
const NOT_A_SETTING = /^m\.room\.member$|\bcall\.member$|\brtc\.member$/;

/** Which cached queries a state event type makes stale */
function staleQueries(roomId: string, eventType: string): unknown[][] {
  // Reading the settings again fetches the room's whole state, so not for every join or call
  const keys: unknown[][] = NOT_A_SETTING.test(eventType) ? [] : [['roomSettings', roomId]];
  if (eventType === 'm.room.member') {
    keys.push(['members', roomId], ['membersIn', roomId], ['roleHoldersOutside', roomId]);
  }
  if (eventType === 'm.room.power_levels') {
    keys.push(['members', roomId], ['roomRoleTags', roomId], ['roleHoldersOutside', roomId]);
  }
  if (eventType === 'in.cinny.room.power_level_tags') keys.push(['roomRoleTags', roomId]);
  if (eventType === 'm.widget' || eventType === 'im.vector.modular.widgets')
    keys.push(['widgets', roomId]);
  if (eventType === 'm.space.child') keys.push(['spaceChildren', roomId]);
  return keys;
}

/** Mirrors the core's live room list, spaces, sections and sync state into atoms */
export function DataSync({ client }: { client: MudrixClient }) {
  const setRooms = useSetAtom(roomsAtom);
  const setSpaces = useSetAtom(spacesAtom);
  const setGraph = useSetAtom(spaceGraphAtom);
  const setSyncState = useSetAtom(syncStateAtom);
  const setReady = useSetAtom(syncReadyAtom);
  const setSections = useSetAtom(roomSectionsAtom);
  const setSectionOrder = useSetAtom(roomSectionOrderAtom);
  const setTagNames = useSetAtom(roomTagNamesAtom);
  const queryClient = useQueryClient();

  useEffect(() => {
    let graphTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshGraphNow = () => {
      clearTimeout(graphTimer);
      void client
        .spaceGraph()
        .then(setGraph)
        .catch(() => {});
    };
    // The space graph comes from local state; refresh it shortly after rooms or spaces change
    const refreshGraph = () => {
      clearTimeout(graphTimer);
      graphTimer = setTimeout(refreshGraphNow, 150);
    };
    refreshGraphNow();
    // Changes come in bursts (a join, a new room); each query is read again once per burst
    let staleTimer: ReturnType<typeof setTimeout> | undefined;
    const stale = new Map<string, unknown[]>();
    const markStale = (queryKey: unknown[]) => {
      stale.set(JSON.stringify(queryKey), queryKey);
      staleTimer ??= setTimeout(() => {
        staleTimer = undefined;
        for (const key of stale.values()) void queryClient.invalidateQueries({ queryKey: key });
        stale.clear();
      }, STALE_DELAY_MS);
    };
    // A saved pack arrives as two events, and reading packs again fetches the room's whole state
    let packTimer: ReturnType<typeof setTimeout> | undefined;
    const packRooms = new Set<string>();
    const refreshPacks = (roomId: string) => {
      packRooms.add(roomId);
      clearTimeout(packTimer);
      packTimer = setTimeout(() => {
        packRooms.forEach((id) => invalidateImagePacks(client, id));
        packRooms.clear();
      }, STALE_DELAY_MS);
    };
    let syncState: SyncState | null = null;
    let restartTimer: ReturnType<typeof setTimeout> | undefined;
    const restartSync = () => {
      if (syncState && STOPPED_STATES.has(syncState)) void client.startSync().catch(() => {});
    };
    const onSyncState = (state: SyncState) => {
      syncState = state;
      setSyncState(state);
      clearTimeout(restartTimer);
      if (STOPPED_STATES.has(state)) restartTimer = setTimeout(restartSync, SYNC_RESTART_DELAY_MS);
    };
    window.addEventListener('online', restartSync);
    // The list counts as loaded once the cached state is in and the first rooms have arrived
    let loaded = false;
    let roomsReceived = false;
    const subscriptions = [
      client.watchSyncState(onSyncState),
      client.watchLoadState((state) => {
        if (state === 'loading') return;
        loaded = true;
        if (roomsReceived) setReady(true);
      }),
      client.watchSpaces((diffs) => {
        setSpaces((spaces) => applyDiffs(spaces, diffs));
        refreshGraphNow();
      }),
      client.watchRooms(5000, (diffs) => {
        setRooms((rooms) => applyDiffs(rooms, diffs));
        roomsReceived = true;
        if (loaded) setReady(true);
        refreshGraph();
      }),
      client.watchRoomSections(setSections),
      client.watchRoomSectionOrder(setSectionOrder),
      client.watchRoomAccountData('m.tag', (pairs) =>
        setTagNames(
          new Map(
            pairs.map(([roomId, content]) => [
              roomId,
              Object.keys((content as { tags?: Record<string, unknown> } | null)?.tags ?? {}),
            ])
          )
        )
      ),
      client.watchStateChanges(({ roomId, eventType }) => {
        staleQueries(roomId, eventType).forEach(markStale);
        if (eventType === 'm.space.child' || eventType === 'm.space.parent') refreshGraph();
        if (/^(im\.ponies\.room_emotes|m\.room\.image_pack|m\.space\.parent)$/.test(eventType))
          refreshPacks(roomId);
        window.dispatchEvent(new CustomEvent('mudrix:state', { detail: { roomId, eventType } }));
      }),
    ];
    return () => {
      clearTimeout(graphTimer);
      clearTimeout(staleTimer);
      clearTimeout(packTimer);
      clearTimeout(restartTimer);
      window.removeEventListener('online', restartSync);
      subscriptions.forEach((s) => s.cancel());
    };
  }, [
    client,
    setRooms,
    setSpaces,
    setGraph,
    setSyncState,
    setReady,
    setSections,
    setSectionOrder,
    setTagNames,
    queryClient,
  ]);

  return null;
}
