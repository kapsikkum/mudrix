import { useAtomValue } from 'jotai';
import { useQuery } from '@tanstack/react-query';
import { useRoom, useRoomSettings } from '@/app/data';
import { mediaVisibilityAtom, type MediaVisibility } from '@/app/store/atoms';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { joinRuleToAccess } from '@/util/matrix';

export function useMediaCoveredByPreference(roomId: string | null | undefined): boolean {
  const globalVisibility = useAtomValue(mediaVisibilityAtom);
  const client = getMatrixClientOrNull();
  const { data: roomConfig } = useQuery({
    queryKey: ['room-media-preview-config', roomId],
    queryFn: () => client!.roomMediaPreviewConfig(roomId!),
    enabled: !!client && !!roomId,
    staleTime: 60_000,
  });
  const override = roomConfig?.mediaPreviews;
  const mediaVisibility: MediaVisibility =
    override === 'always' || override === 'private' || override === 'never'
      ? override
      : globalVisibility;
  const room = useRoom(roomId);
  const needsSettings = mediaVisibility === 'private' && !!room && !room.isDirect;
  const { data: settings } = useRoomSettings(needsSettings ? roomId : null);

  if (mediaVisibility === 'never') return true;
  if (mediaVisibility !== 'private') return false;
  if (!room) return true;
  if (room.isDirect) return false;
  if (!settings || settings.isSpace) return true;
  return joinRuleToAccess(settings.joinRule) === 'public';
}
