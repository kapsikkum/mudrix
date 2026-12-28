import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MudrixClient } from '@mudrix/core';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { createActionGuard, type ActionGuard } from './actionGuard';

/**
 * Friend actions (send, accept, decline, cancel, remove, block) shared by Home, the Inbox
 * and the profile, with the same discipline as `useInviteActions`: the busy guard is claimed
 * synchronously, before any await, so a second click in the same tick — on this row or
 * another — cannot start a parallel action, and callers disable every friend button while
 * `busyId` is non-null. `begin`/`end` are handed back for actions that confirm first
 * (remove, decline-and-block), so the busy claim covers the confirm dialog too. After
 * unmount an in-flight action does not touch state; its error toast still shows.
 */
export function useFriendActions(client?: MudrixClient | null) {
  const { t } = useTranslation();
  const toast = useToast();
  const mx = client !== undefined ? client : getMatrixClientOrNull();
  const [busyId, setBusyIdState] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const guardRef = useRef<ActionGuard | null>(null);
  if (guardRef.current === null) guardRef.current = createActionGuard();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const begin = (userId: string, action: string, accepting = false): boolean => {
    if (!mx || !guardRef.current!.begin(userId)) return false;
    if (mountedRef.current) {
      setBusyIdState(userId);
      setBusyAction(action);
      if (accepting) setAcceptingId(userId);
    }
    return true;
  };

  const end = (userId: string) => {
    guardRef.current!.end(userId);
    if (!mountedRef.current) return;
    setBusyIdState(null);
    setBusyAction(null);
    setAcceptingId(null);
  };

  /**
   * Runs one friend action to completion. Resolves false without calling `run` when another
   * friend action is already in flight; failures toast `friends.actionFailed`, matching the
   * hand-rolled runners this replaces.
   */
  const run = async (
    userId: string,
    action: string,
    fn: (userId: string) => Promise<unknown>,
    accepting = false
  ): Promise<boolean> => {
    if (!begin(userId, action, accepting)) return false;
    try {
      await fn(userId);
      return true;
    } catch (err) {
      toast.error(t('friends.actionFailed', { error: getErrorMessage(err) }));
      return true;
    } finally {
      end(userId);
    }
  };

  return { busyId, busyAction, acceptingId, begin, end, run };
}
