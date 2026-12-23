import { useEffect, useState } from 'react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useTranslation } from 'react-i18next';
import { Modal } from '@/app/components/Modal/Modal';
import { Button } from '@/app/components/Button/Button';
import { Calendar } from '@/app/components/Calendar';
import { useToast } from '@/app/hooks/useToast';
import * as dialogCss from '@/app/components/Dialog/Dialog.css';
import { eventNearDate, jumpToDateErrorKey } from './jumpToDate';

interface Props {
  open: boolean;
  onClose: () => void;
  client: MatrixClient;
  roomId: string;
  onJump: (eventId: string) => void;
}

const startOfToday = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
};

export function JumpToDateModal({ open, onClose, client, roomId, onJump }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const [date, setDate] = useState(startOfToday);
  const [openedAt, setOpenedAt] = useState(0);
  const [busy, setBusy] = useState(false);

  // Start from today every time the dialog opens, with the calendar on the current month.
  useEffect(() => {
    if (!open) return;
    setDate(startOfToday());
    setOpenedAt(Date.now());
  }, [open]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const eventId = await eventNearDate(
        (at, direction) => client.timestampToEvent(roomId, at, direction),
        date.getTime()
      );
      if (!eventId) {
        toast.info(t('room.jumpToDate.notFound'));
        return;
      }
      onClose();
      onJump(eventId);
    } catch (err) {
      toast.error(t(jumpToDateErrorKey(err)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('room.jumpToDate.title')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" size="md" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" size="md" onClick={() => void submit()} disabled={busy}>
            {t('room.jumpToDate.jump')}
          </Button>
        </>
      }
    >
      <p className={dialogCss.dialogMessage}>{t('room.jumpToDate.description')}</p>
      <Calendar
        key={openedAt}
        value={date}
        max={new Date()}
        autoFocus
        onChange={setDate}
        onSubmit={() => void submit()}
      />
    </Modal>
  );
}
