import { useEffect } from 'react';
import { useSetAtom } from 'jotai';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { sessionKeysBrokenAtom } from '@/app/store/atoms';

const FIRST_CHECK_MS = 15_000;
const CONFIRM_MS = 60_000;
const RETRY_MS = 5 * 60_000;

/**
 * Finds out once per start whether the server publishes other keys for this session than it uses.
 * Such a session can't be verified and only signing in again helps, so one answer isn't enough to
 * say it: a second check has to agree.
 */
export function useSessionKeysCheck(client: MatrixClient | null, syncReady: boolean) {
  const setBroken = useSetAtom(sessionKeysBrokenAtom);

  useEffect(() => {
    if (!client || !syncReady) return undefined;
    let cancelled = false;
    let seen = false;
    let timer = setTimeout(check, FIRST_CHECK_MS);

    async function check() {
      let next: number | null = null;
      try {
        const mismatch = await client!.sessionKeysMismatch();
        if (cancelled) return;
        if (mismatch && seen) setBroken(true);
        else if (mismatch) next = CONFIRM_MS;
        seen = mismatch;
      } catch {
        next = RETRY_MS;
      }
      if (!cancelled && next !== null) timer = setTimeout(check, next);
    }

    return () => {
      cancelled = true;
      clearTimeout(timer);
      setBroken(false);
    };
  }, [client, syncReady, setBroken]);
}
