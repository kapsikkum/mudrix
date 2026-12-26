import { useCallback, useEffect, useRef, useState } from 'react';
import {
  applyActivity,
  applyPendingKind,
  applyProgress,
  applySnapshot,
  applySnapshotIfCurrent,
  type UpdateProgressState,
} from '@/app/components/UpdateButton/updateProgress';

export interface UpdateDownloadState extends UpdateProgressState {
  /**
   * Re-asks the shell for its snapshot (pending kind + activity) and applies it, returning
   * the kind (null when there is no shell or the ask failed, leaving the current state
   * alone). A snapshot that resolves after a newer event landed is dropped, never applied
   * over it. Callers reconcile after a check outcome or a settled install, and a reopened
   * About learns about a finished background download this way (via the subscription).
   */
  refreshPending: () => Promise<UpdatePendingKind | null>;
}

/**
 * How far the shell's update operation has come. Both the toolbar button and About show
 * it, so the subscription lives here; the bridge replays one full snapshot on subscribe
 * once every channel is live. `ready` means an installer is
 * downloaded and verified, never merely 100% of the bytes or a release link (`linkReady`);
 * only it may turn About's button into "Update now". `activity` carries checking and
 * downloading (at any percent, including an unknown size) independently.
 */
export function useUpdateProgress(): UpdateDownloadState {
  const [state, setState] = useState<UpdateProgressState>({
    percent: null,
    ready: false,
    linkReady: false,
    activity: null,
  });
  // Bumped on every shell event; a snapshot fetched before the bump is stale by the time
  // it resolves and must not overwrite the events that landed meanwhile.
  const seqRef = useRef(0);

  const refreshPending = useCallback(async (): Promise<UpdatePendingKind | null> => {
    const snapshotOf = window.desktopAPI?.updateState;
    if (!snapshotOf) return null;
    const seqAtStart = seqRef.current;
    try {
      const snapshot = await snapshotOf();
      setState((prev) => applySnapshotIfCurrent(prev, snapshot, seqAtStart, seqRef.current));
      return snapshot.pending;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    const bump = () => {
      seqRef.current += 1;
    };
    // One joint subscription: the bridge registers pending/activity/progress together
    // and replays one full snapshot (pending + activity + progress) once all are live,
    // unless an event raced ahead — so mounting mid-download (a release link already
    // waiting, bytes still coming) lands busy, never idle-clickable. The bridge only
    // ever delivers explicit kinds/activities; there is nothing to guess here.
    const stop = window.desktopAPI?.onUpdateState?.({
      snapshot: (snapshot) => {
        bump();
        setState((prev) => applySnapshot(prev, snapshot));
      },
      pending: (kind) => {
        bump();
        setState((prev) => applyPendingKind(prev, kind));
      },
      activity: (activity) => {
        bump();
        setState((prev) => applyActivity(prev, activity));
      },
      progress: (progress) => {
        bump();
        setState((prev) => applyProgress(prev, progress));
      },
    });
    return () => {
      stop?.();
    };
  }, []);

  return { ...state, refreshPending };
}
