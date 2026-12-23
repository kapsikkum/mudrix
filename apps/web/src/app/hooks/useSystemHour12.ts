import { useEffect, useState } from 'react';
import { isDesktop, systemUses12Hour } from '@/bridge/desktop';

/**
 * Whether the operating system shows a 12-hour clock, as the desktop app reads it (macOS and
 * Windows let people choose it apart from their region, which the webview can't see). Read again
 * when the window regains focus; null outside the desktop app or where the system doesn't say.
 */
export function useSystemHour12(): boolean | null {
  const [hour12, setHour12] = useState<boolean | null>(null);

  useEffect(() => {
    if (!isDesktop) return undefined;
    const refresh = () => {
      systemUses12Hour().then(setHour12, () => {});
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);

  return hour12;
}
