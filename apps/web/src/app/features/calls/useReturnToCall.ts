import { useCallback } from 'react';
import { useAtom, useAtomValue } from 'jotai';
import { useNavigate } from 'react-router-dom';
import { callActionsAtom, callSessionAtom, callUiAtom } from '@/app/store/atoms/call';
import { currentRoomIdAtom, currentSpaceIdAtom } from '@/app/store/atoms/rooms';
import { sidebarViewAtom } from '@/app/store/atoms/ui';
import { roomsByIdAtom } from '@/app/data';
import { isDmRoom } from '@/util/matrix';

/** Opens a call's room, which shows the call with it */
export function useOpenCallRoom(): (roomId: string) => void {
  const currentRoomId = useAtomValue(currentRoomIdAtom);
  const [currentSpaceId] = useAtom(currentSpaceIdAtom);
  const [sidebarView] = useAtom(sidebarViewAtom);
  const navigate = useNavigate();
  const roomsById = useAtomValue(roomsByIdAtom);

  return useCallback(
    (roomId) => {
      if (currentRoomId === roomId) return;
      const path = isDmRoom(roomsById.get(roomId))
        ? `/dm/${encodeURIComponent(roomId)}`
        : `/r/${encodeURIComponent(roomId)}`;
      navigate(path, { state: { sidebarView, currentSpaceId } });
    },
    [currentRoomId, roomsById, navigate, sidebarView, currentSpaceId]
  );
}

export function useReturnToCall(): () => void {
  const { roomId } = useAtomValue(callUiAtom);
  const actions = useAtomValue(callActionsAtom);
  const session = useAtomValue(callSessionAtom);
  const openCallRoom = useOpenCallRoom();

  return useCallback(() => {
    if (!roomId) return;
    // A call in the browser is in its window there
    if (session?.inBrowser) {
      session.showWindow?.();
      return;
    }
    openCallRoom(roomId);
    actions?.setPresentation('room');
  }, [roomId, session, openCallRoom, actions]);
}
