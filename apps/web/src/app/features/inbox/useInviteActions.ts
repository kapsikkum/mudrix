import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MudrixClient } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import type { Invite } from './useInvites';

export interface UseInviteActionsOptions {
  /** Defaults to the signed-in client, resolved on each render as in the Inbox. */
  client?: MudrixClient | null;
  /**
   * Where an accepted invite goes next, decided by the caller: the Inbox closes itself first,
   * Home just navigates. Omit it to stay put after accepting. A future friend request accepts
   * through the same room invite and stays on Home, so its caller passes no navigation (or one
   * that opens the profile) here; the row click likewise stays with the caller.
   */
  onAccepted?: (invite: Invite) => void;
}

/**
 * Accept and Decline for a room, space or DM invite, shared by the Inbox and Home so both do
 * exactly the same thing. One action at a time across both: the busy ref is set synchronously,
 * before any await, so a second click in the same tick — on this row or another — cannot start
 * a parallel accept/decline, and callers disable every invite button while `busyId` is non-null.
 * "Decline and block" stays in the Inbox, which is why the busy setter is handed back: it drives
 * the same ref and state, so it cannot run alongside these either. After unmount an in-flight
 * accept does not navigate or touch state; its error toast still shows (a global atom).
 */
export function useInviteActions(options: UseInviteActionsOptions = {}) {
  const { t } = useTranslation();
  const toast = useToast();
  const client = options.client !== undefined ? options.client : getMatrixClientOrNull();
  const onAccepted = options.onAccepted;
  const [busyId, setBusyState] = useState<string | null>(null);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const setBusyId = (id: string | null) => {
    busyRef.current = id;
    if (mountedRef.current) setBusyState(id);
  };

  const clearBusy = (roomId: string) => {
    if (busyRef.current !== roomId) return;
    busyRef.current = null;
    if (!mountedRef.current) return;
    setBusyState(null);
    setAcceptingId(null);
  };

  const accept = async (invite: Invite) => {
    if (!client || busyRef.current) return;
    setBusyId(invite.roomId);
    if (mountedRef.current) setAcceptingId(invite.roomId);
    try {
      await client.acceptInvite(invite.roomId);
      if (mountedRef.current) onAccepted?.(invite);
    } catch (err) {
      toast.error(t('common.joinFailed', { error: getErrorMessage(err) }));
    } finally {
      clearBusy(invite.roomId);
    }
  };

  const decline = async (invite: Invite) => {
    if (!client || busyRef.current) return;
    setBusyId(invite.roomId);
    try {
      await client.declineInvite(invite.roomId);
    } catch (err) {
      toast.error(t('invite.declineFailed', { error: getErrorMessage(err) }));
    } finally {
      clearBusy(invite.roomId);
    }
  };

  return { busyId, acceptingId, setBusyId, accept, decline };
}
