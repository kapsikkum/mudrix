import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { MudrixClient, RoomSummary } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import { Button } from '@/app/components/Button';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { getRoomDisplayName } from '@/util/matrix';
import { useInvites } from './useInvites';
import * as css from './InviteScreen.css';

/** A room the user is only invited to, opened from a link or a notification */
export function InviteScreen({ client, room }: { client: MudrixClient; room: RoomSummary }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const [busy, setBusy] = useState<'accept' | 'decline' | null>(null);
  const invite = useInvites().find((i) => i.roomId === room.id);
  const name = getRoomDisplayName(room) ?? room.id;

  const accept = async () => {
    setBusy('accept');
    try {
      await client.acceptInvite(room.id);
    } catch (err) {
      toast.error(t('common.joinFailed', { error: getErrorMessage(err) }));
    } finally {
      setBusy(null);
    }
  };

  const decline = async () => {
    setBusy('decline');
    try {
      await client.declineInvite(room.id);
      navigate('/', { replace: true });
    } catch (err) {
      toast.error(t('invite.declineFailed', { error: getErrorMessage(err) }));
      setBusy(null);
    }
  };

  return (
    <div className={css.screen}>
      <Avatar name={name} mxcUrl={room.avatarUrl} client={client} size="xl" />
      <div className={css.text}>
        <h1 className={css.name}>{name}</h1>
        {invite?.inviterDisplayName && (
          <p className={css.detail} title={invite.inviterUserId ?? undefined}>
            {t('inbox.invitedBy', { name: invite.inviterDisplayName })}
          </p>
        )}
        {room.topic && <p className={css.detail}>{room.topic}</p>}
      </div>
      <div className={css.actions}>
        <Button
          variant="secondary"
          onClick={() => void decline()}
          loading={busy === 'decline'}
          disabled={busy !== null}
        >
          {t('common.decline')}
        </Button>
        <Button onClick={() => void accept()} loading={busy === 'accept'} disabled={busy !== null}>
          {t('common.accept')}
        </Button>
      </div>
    </div>
  );
}
