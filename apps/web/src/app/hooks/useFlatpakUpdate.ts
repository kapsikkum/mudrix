import { useCallback, useEffect, useState } from 'react';
import { getErrorMessage } from '@/util/error';

/**
 * Where the Flatpak build's update stands, and a way to install it. `null` until the shell has
 * answered; a shell without the commands counts as unavailable, which About shows as before.
 */
export function useFlatpakUpdate(enabled: boolean): {
  state: FlatpakUpdateState | null;
  install: () => void;
} {
  const [state, setState] = useState<FlatpakUpdateState | null>(null);

  useEffect(() => {
    if (!enabled) return undefined;
    const api = window.desktopAPI;
    if (!api?.flatpakUpdateState) return undefined;
    // Listen before asking, so a change between the two is not lost; once an event has come, the
    // answer to the question is the older of the two and is dropped.
    let live = true;
    let heard = false;
    const stop = api.onFlatpakUpdate?.((next) => {
      heard = true;
      setState(next);
    });
    api.flatpakUpdateState().then(
      (current) => {
        if (live && !heard) setState(current);
      },
      () => {
        if (live && !heard) setState({ status: 'unavailable' });
      }
    );
    return () => {
      live = false;
      stop?.();
    };
  }, [enabled]);

  const install = useCallback(() => {
    const run = window.desktopAPI?.installFlatpakUpdate;
    if (!run) return;
    // The shell reports progress as it goes; until its first report the button is already busy.
    setState({ status: 'installing', percent: null });
    run().catch((error: unknown) =>
      setState({ status: 'failed', message: getErrorMessage(error) })
    );
  }, []);

  return { state, install };
}
