import { useCallback, useEffect, useState } from 'react';
import {
  applySnapshot,
  type UpdateProgressState,
} from '@/app/components/UpdateButton/updateProgress';

export interface UpdateDownloadState extends UpdateProgressState {
  /**
   * Re-asks the shell for its snapshot and applies it if newer than anything already
   * applied, returning the fetched kind (null when there is no shell or the ask
   * failed, leaving the current state alone). Callers reconcile after a check outcome
   * or a settled install; events and fetches race, and the revision decides.
   */
  refreshPending: () => Promise<UpdatePendingKind | null>;
}

/**
 * The shell's update operation as one revisioned state. Both the toolbar button and
 * About show it, so the subscription lives here: the bridge registers the single
 * `update-state` listener first, then replays one snapshot through it, and every
 * transition arrives as a full snapshot — `applySnapshot` keeps only strictly newer
 * revisions, so mount/fetch/event ordering can never tear the fields apart. `ready`
 * means an installer is downloaded and verified, never merely 100% of the bytes or a
 * release link (`linkReady`); only it may turn About's button into "Update now".
 * `activity` carries checking and downloading (at any percent, including an unknown
 * size) independently.
 */
export function useUpdateProgress(): UpdateDownloadState {
  // Revision -1: the shell's first snapshot (revision 0, idle) still applies.
  const [state, setState] = useState<UpdateProgressState>({
    revision: -1,
    percent: null,
    ready: false,
    linkReady: false,
    activity: null,
  });

  const refreshPending = useCallback(async (): Promise<UpdatePendingKind | null> => {
    const snapshotOf = window.desktopAPI?.updateState;
    if (!snapshotOf) return null;
    try {
      const snapshot = await snapshotOf();
      setState((prev) => applySnapshot(prev, snapshot));
      return snapshot.pending;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    const stop = window.desktopAPI?.onUpdateState?.((snapshot) =>
      setState((prev) => applySnapshot(prev, snapshot))
    );
    return () => {
      stop?.();
    };
  }, []);

  return { ...state, refreshPending };
}
