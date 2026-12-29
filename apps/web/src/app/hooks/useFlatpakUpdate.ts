import { useCallback, useEffect, useRef, useState } from 'react';
import { getErrorMessage } from '@/util/error';
import {
  applyFlatpakSnapshot,
  canInstallFlatpak,
  reconciledFlatpakSnapshot,
} from '@/app/features/settings/about/flatpakUpdate';

/**
 * Where the Flatpak build's update stands, and a way to install it: the shell's one
 * revisioned snapshot. The bridge owns the subscription (listen first, then one replayed
 * snapshot through the same callback — see `desktopApi`), so a remount lands on the
 * shell's current state, installing included, and the revision guard orders the replay
 * against events. `null` until the shell has answered; a shell without the commands
 * counts as unavailable, which About shows as before. Only enabled for the Flatpak
 * update mode (`updateMode() === 'flatpak'`), never for a self-managed or manual build.
 */
export function useFlatpakUpdate(enabled: boolean): {
  state: FlatpakUpdateSnapshot | null;
  /** Asks the repository now; rejects when it can't be read */
  check: () => Promise<FlatpakUpdateState['status']>;
  install: () => Promise<void>;
} {
  const [state, setState] = useState<FlatpakUpdateSnapshot | null>(null);
  const stateRef = useRef<FlatpakUpdateSnapshot | null>(null);
  const busyRef = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    aliveRef.current = true;
    if (!enabled) return undefined;
    const api = window.desktopAPI;
    if (!api?.flatpakUpdateState && !api?.onFlatpakUpdate) return undefined;
    const apply = (next: FlatpakUpdateSnapshot) =>
      setState((prev) => applyFlatpakSnapshot(prev, next));
    // The bridge replays one snapshot through this same callback after registering;
    // the revision guard is what orders replay vs events, so no "heard" flag here.
    const stop = api.onFlatpakUpdate?.(apply);
    if (!stop) {
      // A shell with the command but no subscription: one fetch, revision-guarded
      // like everything else, and nothing installs unsolicited from it.
      api
        .flatpakUpdateState?.()
        .then(apply, () =>
          setState((prev) => prev ?? { revision: 0, update: { status: 'unavailable' } })
        );
      return () => {
        aliveRef.current = false;
      };
    }
    return () => {
      aliveRef.current = false;
      stop();
    };
  }, [enabled]);

  const check = useCallback(async () => {
    const run = window.desktopAPI?.checkFlatpakUpdate;
    if (!run) throw new Error('unsupported');
    const snapshot = await run();
    if (aliveRef.current) setState((prev) => applyFlatpakSnapshot(prev, snapshot));
    return snapshot.update.status;
  }, []);

  const install = useCallback(async () => {
    const api = window.desktopAPI;
    const run = api?.installFlatpakUpdate;
    // One flight, and only from a state that offers an install: a second click (or a
    // stale button after the shell moved on) never reaches the shell, let alone queues.
    if (!run || busyRef.current || !canInstallFlatpak(stateRef.current?.update ?? null)) return;
    busyRef.current = true;
    const start = stateRef.current;
    // Busy from this click until the shell's own Installing lands — reusing the current
    // revision, so no event or fetch can be blocked by the optimism, only told apart
    // from it by `reconciledFlatpakSnapshot` if the attempt settles into a rejection.
    if (start) {
      setState({ revision: start.revision, update: { status: 'installing', percent: null } });
    }
    try {
      await run();
      // Success is silent here: the shell's Installing (already emitted) and the
      // progress/`Done`/`Failed` events that follow are the state, revision-ordered.
    } catch (error) {
      // The shell refused (busy elsewhere, nothing to install, portal gone) or worse.
      // Never overwrite blind with `failed` — a finished install's `Installed` may
      // already be on screen. Reconcile with the authoritative snapshot instead; only
      // when even that is unreachable does this click's own failure stand, and only if
      // nothing newer arrived meanwhile.
      const snapshotOf = api.flatpakUpdateState;
      let reconciled = false;
      if (snapshotOf) {
        try {
          const snapshot = await snapshotOf();
          if (aliveRef.current) {
            setState((prev) => reconciledFlatpakSnapshot(prev, snapshot));
            reconciled = true;
          }
        } catch {
          // fall through to the local failure below
        }
      }
      if (!reconciled && aliveRef.current) {
        const message = getErrorMessage(error);
        setState((prev) =>
          prev && prev.revision === (start?.revision ?? -1)
            ? { revision: prev.revision, update: { status: 'failed', message, retryable: false } }
            : prev
        );
      }
    } finally {
      busyRef.current = false;
    }
  }, []);

  return { state, check, install };
}
