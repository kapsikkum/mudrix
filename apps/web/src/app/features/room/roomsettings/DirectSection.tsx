import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useClient, useMembers, useRoomDetails, useUserId } from '@/app/data';
import { Button } from '@/app/components/Button';
import { Select } from '@/app/components/Select';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import * as css from '@/app/components/Settings/Settings.css';

/** A list of more people than this is no help in finding the one; the command still takes a name */
const MAX_PEOPLE = 20;

/** Moves the room between Rooms and Direct messages, for this user only. */
export function DirectSection({ roomId }: { roomId: string }) {
  const { t } = useTranslation();
  const client = useClient();
  const me = useUserId();
  const toast = useToast();
  const details = useRoomDetails(roomId);
  const { data: members } = useMembers(roomId);
  const [chosen, setChosen] = useState('');
  const [busy, setBusy] = useState(false);

  if (!details || !members) return null;
  const isDm = details.isDirect;
  const people = members.filter((m) => m.userId !== me);
  if (!isDm && (people.length === 0 || people.length > MAX_PEOPLE)) return null;
  const person = people.find((m) => m.userId === chosen) ?? people[0];

  const convert = async () => {
    setBusy(true);
    try {
      if (isDm) await client.convertToRoom(roomId);
      else await client.convertToDm(roomId, person.userId);
      toast.success(t(`timeline.commands.${isDm ? 'converttoroom' : 'converttodm'}.done`));
    } catch (err) {
      toast.error(t('room.dm.convert.failed', { error: getErrorMessage(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className={css.divider} />
      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('room.dm.directMessages')}</h3>
        <p className={css.settingNote}>
          {t(isDm ? 'room.dm.convert.toRoomNote' : 'room.dm.convert.toDmNote')}
        </p>
        {!isDm && people.length > 1 && (
          <div className={css.settingRow}>
            <div className={css.settingInfo}>
              <span className={css.settingLabel}>{t('room.dm.convert.person')}</span>
            </div>
            <Select
              aria-label={t('room.dm.convert.person')}
              value={person.userId}
              disabled={busy}
              options={people.map((m) => ({ value: m.userId, label: m.displayName ?? m.userId }))}
              onChange={setChosen}
            />
          </div>
        )}
        <div className={css.actions}>
          <Button variant="secondary" loading={busy} onClick={() => void convert()}>
            {t(isDm ? 'room.dm.convert.toRoom' : 'room.dm.convert.toDm')}
          </Button>
        </div>
      </div>
    </>
  );
}
