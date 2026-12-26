import { useCallback, useEffect, useState } from 'react';
import {
  applyPendingKind,
  type UpdateProgressState,
} from '@/app/components/UpdateButton/updateProgress';

export interface UpdateDownloadState extends UpdateProgressState {
  /**
   * Re-asks the shell what is pending and applies it, returning the kind (null when there is
   * no shell or the ask failed, leaving the current state alone). Callers reconcile with this
   * after a check outcome or a settled install: outcomes, events and progress race each other,
   * and a reopened About only learns about a finished background download this way.
   */
  refreshPending: () => Promise<UpdatePendingKind | null>;
}

/**
 * How far the shell's update download has come. Both the toolbar button and About show it, so the
 * subscription lives here; the shell re-sends `update-downloaded` on mount when one is waiting.
 * `ready` means an installer is downloaded and verified, never merely 100% of the bytes or a
 * release link (`linkReady`); only it may turn About's button into "Update now".
 */
export function useUpdateProgress(): UpdateDownloadState {
  const [state, setState] = useState<UpdateProgressState>({
    percent: null,
    ready: false,
    linkReady: false,
  });

  const refreshPending = useCallback(async (): Promise<UpdatePendingKind | null> => {
    const pending = window.desktopAPI?.updatePending;
    if (!pending) return null;
    try {
      const kind = await pending();
      setState((prev) => applyPendingKind(prev, kind));
      return kind;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    const stopProgress = window.desktopAPI?.onUpdateProgress?.(({ percent }) =>
      setState((prev) => (prev.percent === percent ? prev : { ...prev, percent }))
    );
    const stopDownloaded = window.desktopAPI?.onUpdateDownloaded?.((kind) =>
      // A payload-less callback (an older bridge) meant "an installer waits"
      setState((prev) =>
        applyPendingKind(prev, kind === 'download' || kind === 'none' ? kind : 'install')
      )
    );
    return () => {
      stopProgress?.();
      stopDownloaded?.();
    };
  }, []);

  return { ...state, refreshPending };
}
