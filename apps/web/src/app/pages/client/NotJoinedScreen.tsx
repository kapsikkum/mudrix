import { RoomPreviewPage } from '@/app/features/roomPreview';

/** A room the user isn't in: left on another device, or opened from an old address */
export function NotJoinedScreen({ roomId }: { roomId: string }) {
  return <RoomPreviewPage key={roomId} roomId={roomId} showHome />;
}
