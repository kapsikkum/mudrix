import { RoomPreviewPage } from '@/app/features/roomPreview';

/** A room the user is only invited to, opened from a link or a notification */
export function InviteScreen({ roomId }: { roomId: string }) {
  return <RoomPreviewPage key={roomId} roomId={roomId} />;
}
