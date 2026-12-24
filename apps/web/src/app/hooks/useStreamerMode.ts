import { useEffect } from 'react';
import { useAtomValue } from 'jotai';
import { callUiAtom, streamerModeAtom } from '@/app/store/atoms';
import { setStreamerModeActive } from '@/util/streamerMode';

/** Whether streamer mode is on: always when chosen, or "auto" while this device shares its screen. */
export function useStreamerModeActive(): boolean {
  const mode = useAtomValue(streamerModeAtom);
  const sharing = useAtomValue(callUiAtom).isScreenSharing;
  return mode === 'on' || (mode === 'auto' && sharing);
}

/**
 * Like `useStreamerModeActive`, and also keeps the blur styles and the notification code in step.
 * Mount once near the root; elsewhere read the state with `useStreamerModeActive`.
 */
export function useStreamerMode(): boolean {
  const active = useStreamerModeActive();

  useEffect(() => {
    setStreamerModeActive(active);
  }, [active]);
  useEffect(() => () => setStreamerModeActive(false), []);

  return active;
}
