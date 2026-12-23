import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { MudrixClient } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import { Button } from '@/app/components/Button';
import * as css from '@/app/features/inbox/InviteScreen.css';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';

/** A room the user isn't in: left on another device, or opened from an old address */
export function NotJoinedScreen({ client, roomId }: { client: MudrixClient; roomId: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const toast = useToast();
  const [joining, setJoining] = useState(false);
  const { data: preview, isPending } = useQuery({
    queryKey: ['roomPreview', roomId],
    queryFn: () => client.roomPreview(roomId, null),
    retry: false,
  });

  if (isPending) return null;
  const name = preview?.name ?? preview?.alias ?? roomId;

  const join = async () => {
    setJoining(true);
    try {
      await client.join(roomId, null);
    } catch (err) {
      toast.error(t('common.joinFailed', { error: getErrorMessage(err) }));
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className={css.screen}>
      {preview && <Avatar name={name} mxcUrl={preview.avatarUrl} client={client} size="xl" />}
      <div className={css.text}>
        <h1 className={css.name}>{preview ? name : t('space.notJoined')}</h1>
        <p className={css.detail}>{preview ? t('space.notJoined') : roomId}</p>
      </div>
      <div className={css.actions}>
        <Button variant="secondary" onClick={() => navigate('/', { replace: true })}>
          {t('nav.home')}
        </Button>
        {preview && (
          <Button onClick={() => void join()} loading={joining}>
            {t('common.join')}
          </Button>
        )}
      </div>
    </div>
  );
}
