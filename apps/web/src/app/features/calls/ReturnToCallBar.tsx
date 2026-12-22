import { useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { PhoneCallIcon } from '@phosphor-icons/react';
import { useRoom } from '@/app/data';
import { callDedicatedScreenAtom, callEffectiveViewAtom, callUiAtom } from '@/app/store/atoms/call';
import { getRoomDisplayName } from '@/util/matrix';
import { useReturnToCall } from './useReturnToCall';
import * as css from './ReturnToCallBar.css';

/**
 * Phones and touch tablets: a call left running behind another screen has no window of its own
 * there, so this says the microphone may be live and leads back.
 */
export function ReturnToCallBar() {
  const { t } = useTranslation();
  const { roomId } = useAtomValue(callUiAtom);
  const view = useAtomValue(callEffectiveViewAtom);
  const dedicatedScreen = useAtomValue(callDedicatedScreenAtom);
  const room = useRoom(roomId);
  const returnToCall = useReturnToCall();

  if (!roomId || !dedicatedScreen || view !== 'hidden') return null;
  return (
    <button type="button" className={css.bar} onClick={returnToCall}>
      <PhoneCallIcon size={18} weight="fill" className={css.icon} />
      <span className={css.room}>{getRoomDisplayName(room) ?? roomId}</span>
      <span className={css.action}>{t('call.returnToCall')}</span>
    </button>
  );
}
