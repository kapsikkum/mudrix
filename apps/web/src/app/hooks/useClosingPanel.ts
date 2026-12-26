import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Closing phase for a side panel that slides away as a bottom sheet.
 *
 * `requestClose` closes the panel at once and, where `query` matches (or always, without one),
 * keeps `closing` true for `ms` so the caller can keep the panel mounted without its open class
 * while it slides out. Opening the panel again ends the phase.
 */
export function useClosingPanel(open: boolean, close: () => void, query?: string, ms = 220) {
  const [closing, setClosing] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancel = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setClosing(false);
  }, []);

  const requestClose = useCallback(() => {
    if (open && (!query || window.matchMedia(query).matches)) {
      setClosing(true);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        setClosing(false);
      }, ms);
    }
    close();
  }, [open, close, query, ms]);

  useEffect(() => () => cancel(), [cancel]);

  // A fresh open request cancels an in-flight closing animation
  useEffect(() => {
    if (open) cancel();
  }, [open, cancel]);

  return { closing, requestClose, cancel };
}
