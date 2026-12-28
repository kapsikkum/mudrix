import { useEffect, useRef } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import {
  sessionVerificationAtom,
  settingsOpenAtom,
  settingsPageAtom,
  whatsNewSeenAtom,
} from '@/app/store/atoms';
import { latestWhatsNew } from '@/app/features/whatsNew/whatsNew';
import { isWhatsNewAutoOpen } from '@/app/features/whatsNew/whatsNewPanelState';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { takeFreshSignIn } from '@/core/client';

/**
 * A fresh sign-in on a device that isn't verified yet opens the verification place straight away,
 * instead of leaving the person to find the warning icon in the title bar: Settings → Sessions is
 * where "verify this session" lives, with the buttons that open the existing emoji and recovery-key
 * flows. It happens once per sign-in, and only when the session state is already known - a restored
 * session, a reload, or a session that is verified by then leaves it alone.
 */
export function useSignInVerificationPrompt() {
  const { i18n } = useTranslation();
  const { status } = useAtomValue(sessionVerificationAtom);
  const seenWhatsNew = useAtomValue(whatsNewSeenAtom);
  const settingsOpen = useAtomValue(settingsOpenAtom);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSettingsPage = useSetAtom(settingsPageAtom);
  const handled = useRef(false);
  const isNarrow = useMediaQuery('(max-width: 768px)');

  // At 768px and below an unseen version still auto-opens its dialog after sign-in, so wait for
  // it to be dismissed rather than stacking two dialogs. Above that the What's new panel shows
  // the unread dot instead of a dialog, so there is nothing to wait for. The handled ref still
  // makes this once per sign-in: crossing the breakpoint later neither duplicates the prompt
  // nor revives it, and crossing to wide while waiting lets it through on the next effect.
  const notes = latestWhatsNew(i18n.language);
  const whatsNewOpen = isWhatsNewAutoOpen({
    seen: seenWhatsNew,
    version: notes?.version ?? null,
    isNarrow,
  });

  useEffect(() => {
    if (handled.current || status === 'checking' || whatsNewOpen) return;
    handled.current = true;
    // Settings already open: the person is in the right place and picks the page themselves.
    if (!takeFreshSignIn() || status === 'verified' || settingsOpen) return;

    setSettingsPage('sessions');
    setSettingsOpen(true);
  }, [status, whatsNewOpen, settingsOpen, setSettingsOpen, setSettingsPage]);
}
