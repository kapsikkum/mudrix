import { useCallback, useEffect, useRef, useState } from 'react';

/** How long the closing phase lasts: with reduced motion there is no slide-out to watch, so the
 *  panel (and its scrim) must go at once instead of intercepting taps for the full duration. */
export function closingDelayMs(ms: number, reduced: boolean): number {
  return reduced ? 0 : ms;
}

/** Whether reduced motion applies right now: the app's own class, or the OS setting. */
export function reducedMotionNow(doc: Document = document): boolean {
  if (doc.documentElement?.classList?.contains('reduce-motion')) return true;
  return doc.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ?? false;
}

/**
 * Closing phase for a side panel that slides away as a bottom sheet.
 *
 * `requestClose` closes the panel at once and, where `query` matches (or always, without one),
 * keeps `closing` true for `ms` so the caller can keep the panel mounted without its open class
 * while it slides out. Opening the panel again ends the phase. With reduced motion the phase is
 * skipped entirely: the open state drops and the panel unmounts in the same commit.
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
    const delay = closingDelayMs(ms, reducedMotionNow());
    if (open && delay > 0 && (!query || window.matchMedia(query).matches)) {
      setClosing(true);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        setClosing(false);
      }, delay);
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
