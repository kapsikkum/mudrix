import { useRoom, useSyncReady } from '@/app/data';
import { useDelayedFlag } from '@/app/hooks/useDelayedFlag';

/** Long enough for a room that was just joined or created to reach the room list */
const NOT_JOINED_AFTER_MS = 4000;

/** Whether `roomId` is a room the user isn't in, once that is certain */
export function useNotJoined(roomId: string | null): boolean {
  const room = useRoom(roomId);
  const syncReady = useSyncReady();
  return useDelayedFlag(syncReady && !!roomId && !room, NOT_JOINED_AFTER_MS);
}
